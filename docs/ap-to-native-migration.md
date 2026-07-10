# Activepieces → Native migration plan

**Status:** Design (grounded in the 2026-07-10 spike `b997957`)
**Author:** eng
**Problem:** the per-tenant Activepieces container model doesn't scale for multi-tenant Arken.

---

## 1. Why

Each tenant gets a dedicated Activepieces container (`arken-ap-<tenantId>`):

- **~788 MB RAM each** (measured, `docker stats`), **~1 min cold boot** ("Booting the automation engine…").
- Linear growth: 29 tenants ≈ **~23 GB RAM idle**, plus a boot wait every time a workspace wakes.
- Each container runs its own PGLite DB + worker. This is the wall.

We evaluated replacing AP with an external engine (Windmill, n8n, Temporal, Node-RED, Kestra, Hatchet). Conclusion: **no permissively-licensed external engine gives multi-tenancy + a connector library together** — the license-clean multi-tenant engines (Trigger.dev Apache-2.0, Temporal/Hatchet MIT) are code-execution backends with no connectors; the connector platforms (Node-RED, n8n) either lack multi-tenancy or restrict SaaS use. So the answer is **not a new vendor** — it's leaning on what Arken already owns.

## 2. The key insight (from the spike)

Most of the "connection layer" **already exists and is Activepieces-free**:

| Capability | Where | AP-free? |
|---|---|---|
| OAuth (authorize / exchange / refresh / revoke) | `mcp/oauth/github.ts` (+ slack, google) | ✅ already |
| Per-workspace encrypted token store | `MCPConnection.accessTokenEnc` + `getAccessToken()` (decrypt + single-flight refresh) | ✅ already |
| Native app tool execution | `mcp/tools.ts` `executeRemoteTool` (github/slack/google) | ✅ already |
| Native flow engine (runs imported flows) | `marketplace/flow-engine.ts` | ✅ already (AP-independent) |
| **Native flow-engine app auth** | `http` piece `connection:` → injects the stored token | ✅ **closed by `b997957`** |

The spike closed the one load-bearing gap: a flow's `http` step can now authenticate from the same credential store the MCP tools use, with zero AP. So the earlier "~2,000 LOC / hard" estimate was pessimistic — the infrastructure is in place.

## 3. Architecture: current → target

```
CURRENT (per-tenant AP container)
┌────────── Arken backend ──────────┐        ┌── arken-ap-<t1> (788MB) ──┐
│ agent ─ ap_run_action (MCP) ──────┼───────▶│  AP engine + worker + DB   │
│ native flow engine ─ AP piece ────┼───────▶│  (one per tenant)          │
└───────────────────────────────────┘        └────────────────────────────┘
                                              ┌── arken-ap-<t2> (788MB) ──┐  … ×N
                                              └────────────────────────────┘

TARGET (shared, native — no per-tenant containers)
┌────────────────────── Arken backend ──────────────────────┐
│ native flow engine ─ http piece ─ connection:"github" ─┐  │
│ MCPConnection store (getAccessToken: decrypt+refresh) ◀─┘  │──▶ api.github.com
│ native OAuth (GitHubOAuthProvider …)                       │──▶ slack.com, google…
│ native tools (executeRemoteTool)                           │
└────────────────────────────────────────────────────────────┘
   Trigger.dev (already in-stack, Apache-2.0) = durable execution backend for scheduled/long runs
```

## 4. Data flow — a native flow authenticating GitHub

```
trigger ─▶ runFlowNow(tenant, flow)
             │  builds deps incl. resolveConnectionToken(ref)
             ▼
        flow-engine http step { url, connection:"github" }
             │  resolveWorkspaceConnectionToken(tenant, ws, "github")
             │     └─ MCPServer(type=GITHUB) ─▶ getAccessToken() [decrypt + refresh]
             ▼
        safeFetch(url, { Authorization: Bearer <token> })  ── SSRF-guarded ──▶ api.github.com
             ▼
        { status, body }  (real repo list, no Activepieces)
```

## 5. What remains (the honest, narrower scope)

The connection *infrastructure* is done. The real remaining work:

| # | Item | Difficulty | Notes |
|---|---|---|---|
| R1 | Native piece handlers for the top-N app actions (or a generic "call this app's REST API with `connection:`") | **moderate** | The `http` piece already covers "any REST API with a token." Named pieces (e.g. `github.create_issue`) are ergonomics on top. |
| R2 | Migrate AP-imported flow definitions to use `connection:` + native pieces instead of `@activepieces/piece-*` slugs | **moderate** | `marketplace/import.ts` maps AP nodes → native pieces; extend it so authed pieces emit `connection:`. |
| R3 | Native "connect an app" UI (replace the AP connect deep-link) | **moderate** | OAuth flow exists; wire the connect button to `mcp/oauth/*` instead of the AP instance. |
| R4 | Data migration: existing AP connections → native connections | **hard** | Tokens live in each AP instance's DB (AP-encrypted). Cleanest path: **re-OAuth** (users reconnect once) rather than extract/re-encrypt AP tokens. |
| R5 | Decommission per-tenant AP provisioning | **moderate** | Retire `instance.ts` / `bootstrap.ts` container lifecycle once a tenant's flows are native. |
| — | Native OAuth, token store, tools, flow-engine auth | **DONE** | already AP-free (§2) |

**The long tail:** AP advertises 700+ pieces; Arken's native path covers what you build + "any REST API via `http`+`connection`". Budget the connector backlog honestly — this trades breadth for a scalable, license-clean, in-house layer.

## 6. Phasing (strangler fig — no big bang)

```
Phase 0  Spike (DONE)         native http auth proven end-to-end
Phase 1  New connections native  connect-app UI → native OAuth; new GitHub/Slack/Google
                                  connections stored in MCPConnection (not AP)
Phase 2  Importer emits connection:  AP-imported flows for covered apps run natively;
                                     uncovered pieces still fall back to AP (bridge)
Phase 3  Backfill + re-OAuth    prompt tenants to reconnect covered apps natively
Phase 4  Per-tenant decommission  once a tenant's active flows are native, stop + remove
                                  its arken-ap container; free ~788MB
Phase 5  Retire AP provisioning  delete instance.ts/bootstrap once no tenant needs a container
```

Reversibility: each phase leaves AP working for un-migrated pieces (the agent bridge + AP fallback stay until Phase 5). No tenant loses capability mid-migration.

## 7. Decommission safety

- Never remove a tenant's AP container while it has an enabled flow referencing a `@activepieces/piece-*` slug with no native equivalent. Gate teardown on "0 AP-only pieces in enabled flows."
- The AP port-alignment fix (`6d75694`) keeps AP working throughout — there's no fire.
- Volumes persist connections; teardown is `stop` first (recoverable), `rm` only after the native path is verified for that tenant.

## 8. Resource / cost impact

- **RAM:** ~788 MB × N tenants → **one shared backend** + Trigger.dev workers. Savings scale with tenant count.
- **Cold-start:** the ~1 min "Booting the automation engine" screen disappears for native pieces (no container to boot).
- **Cost governance:** pairs with the model-routing change (`63519bd`) — native flows on the cheap `http` path avoid agent-loop token spend entirely for deterministic pieces.

## 9. Risks

1. **Connector breadth** — you only cover apps you build native handlers for (+ generic REST). Mitigation: keep the AP fallback (bridge) for the long tail until coverage is sufficient; prioritise the top ~10 apps by tenant usage.
2. **OAuth maintenance** — token refresh, scope changes, provider policy churn. Mitigation: it's already in `mcp/oauth/*` + `getAccessToken` (single-flight refresh) — a known, tested surface, not new.
3. **Re-OAuth friction** (R4) — users reconnect once. Mitigation: phase it per-app; only prompt when the native path is ready for that app.

## 10. Acceptance criteria

- A GitHub flow (`list repos` / `create issue`) runs natively via `connection:` with **no** `arken-ap` container running for that tenant.
- Connecting a new GitHub/Slack/Google account uses native OAuth (`mcp/oauth/*`), stored in `MCPConnection`.
- At least one tenant fully migrated: its `arken-ap` container stopped, RAM reclaimed, all its enabled flows green.
- No enabled flow references an AP-only piece without a native fallback.

## 11. File-level work map

From the AP surface inventory (~2,090 LOC across 12 backend files + UI). Ordered by phase:

- **Phase 1:** `mcp/oauth/*` (exists), `integrations/connectors/routes.ts` (point connect at native OAuth), `frontend .../integrations/page.tsx` (connect button).
- **Phase 2:** `marketplace/import.ts` (emit `connection:` for authed pieces), `marketplace/flow-engine.ts` (add named app pieces as needed — `http`+`connection` already covers generic).
- **Phase 4–5:** `integrations/activepieces/instance.ts`, `bootstrap.ts`, `apClient.ts`, `refresh.ts`, `connections.ts`, `config.ts` (AP block), `schema.prisma` (`TenantActivepieces`) — retire once no tenant needs a container.

---

_Grounded in: spike `b997957` (native flow-engine auth), AP port fix `6d75694`, and the AP-surface inventory + permissive-engine research (2026-07-10)._
