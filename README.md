# Arken — Multi-Tenant AI Agent Platform

Full-stack TypeScript SaaS where each tenant executes AI agents inside isolated
Docker containers ("workspaces") with full LLM cost tracking and strict tenant
isolation.

- **Frontend**: Next.js 16 + shadcn/ui (auth pages, dashboard, Workspaces / Runs / Costs)
- **Backend**: Express 5 + Prisma + PostgreSQL, dockerode orchestration, internal LLM gateway
- **Runtime**: hardened `opencode-runtime` image — one container + one named volume per workspace

Architecture assumptions and plan: see [PLATFORM.md](PLATFORM.md).

## Prerequisites

- Node.js 20+, npm
- Docker (daemon running) + Docker Compose
- An LLM provider key — **set `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`) in `backend/.env`**

## Setup

```bash
# 1. Postgres
docker compose -f docker-compose.dev.yml up -d postgres

# 2. Backend deps, DB schema, seed (demo login: demo@acme.dev / demo-password-123 — "acme" is a legacy infra name)
cd backend
npm install
cp .env.example .env            # then set ANTHROPIC_API_KEY=...
npx prisma migrate dev
npx prisma db seed

# 3. Agent runtime image
docker build -t opencode-runtime:latest ../docker/opencode-runtime

# 4. Run it (two terminals)
npm run dev                      # backend :3001 + LLM gateway :4001
cd ../frontend && npm install && npm run dev   # app on :3000
```

End-to-end check: `bash scripts/e2e.sh` · Tenant isolation test: `cd backend && npm run test:isolation`

## How it works

```
Next.js (3000) ──proxy──▶ Express API (3001) ──dockerode──▶ ws-<tenant>-<workspace> containers
                              │       ▲                          │  docker exec run-task
                              ▼       │ CostLog + Run totals     ▼
                         PostgreSQL   └────── LLM gateway (4001) ◀── run-token auth
                                                    │
                                          Anthropic / OpenAI APIs
```

- **Workspace** = one hardened container (non-root uid 1000, cap-drop ALL,
  no-new-privileges, read-only rootfs, 1 GiB RAM / 1 CPU / 256 pids, isolated
  `agents-net` bridge with ICC disabled) + one named volume mounted at `/workspace`.
- **Run** = `docker exec run-task` with a JSON task on stdin; stderr streams live
  logs (SSE), the last stdout line `@@RESULT@@{...}` carries the structured result.
- **LLM gateway** — containers never hold provider keys. They call
  `http://host.docker.internal:4001` with a short-lived run token (hashed on the
  Run row, revoked at run end). Every provider response writes a `CostLog` row
  and accumulates tokens/cost onto the Run.
- **Queue** — in-process, global cap `GLOBAL_MAX_RUNS` (10), per-tenant cap
  `TENANT_MAX_RUNS` (2). Idle workspaces are stopped after `IDLE_TIMEOUT_MIN`
  (30). On boot, Docker↔DB state is reconciled and interrupted runs are failed.
- **Tenant isolation** — `tenantId` comes only from the verified JWT; every query
  filters by it in the service layer; cross-tenant lookups return **404**.

## API (all JWT-protected, prefix `/api`)

| Method | Path | Purpose |
|---|---|---|
| POST | `/workspaces` | Create (provisions volume + container) → 201 |
| GET | `/workspaces` · `/workspaces/:id` | List / detail (live container state merged) |
| POST | `/workspaces/:id/start` · `/stop` | Lifecycle (409 on invalid transitions) |
| DELETE | `/workspaces/:id?purge=true` | Remove container (volume kept unless purge) |
| GET/POST | `/workspaces/:id/agents` | List / create agents |
| POST | `/workspaces/:id/runs` | Create run → 202 `{runId, status}` (supports `Idempotency-Key`) |
| GET | `/runs` | Cursor-paginated, filters `workspaceId`, `status` |
| GET | `/runs/:id` · `/runs/:id/stream` | Detail · SSE logs + terminal status |
| POST | `/runs/:id/cancel` | Cancel queued/running run |
| GET | `/costs/summary?from=&to=&groupBy=workspace\|agent\|model` | Totals + breakdown |

Plus the app routes: `/api/auth/*` (register creates the tenant; login, profile,
password, avatar/cover upload) and `/api/notifications`.

Error envelope: `{ "error": { "code": string, "message": string } }` (422 adds `fields`).

## Environment

Every variable is documented in [backend/.env.example](backend/.env.example).
The two you must care about: `DATABASE_URL` and **`ANTHROPIC_API_KEY`**.

## Phase 2 — Events, Workflows, MCP, Tracing

- **Events**: every run produces an immutable, gapless (`seq`) event stream
  (`RUN_STARTED`, `RUN_PROGRESS`, `LLM_CALL`, `TOOL_CALL`, `FILE_WRITE`,
  `AGENT_SWITCH`, `RUN_COMPLETED`, `RUN_FAILED`). Single write path
  (`EventService.emit`), payload redaction, 16 KB cap, 10k/run cap.
  Read: `GET /api/runs/:id/events?afterSeq=&limit=` · Live:
  `GET /api/runs/:id/events/stream` (SSE, `id` = seq, honors `Last-Event-ID`).
- **Workflows**: sequential steps with `{{input}}` / `{{previous.output}}`
  templating (plain substitution, no eval). Every new workspace is seeded with
  the **"Ship Feature"** template (planner → developer → qa → reviewer).
  `POST /api/workspaces/:id/workflows` · `POST /api/workflows/:id/executions` →
  202 · `GET /api/workflow-executions/:id` (per-step summaries) · `/cancel`.
  One tenant queue slot per execution; fail-fast on step failure.
- **Delegation [P1]**: agents can call `server: "platform", tool: "delegate_to_agent"`
  — child run in the same container, `MAX_DELEGATION_DEPTH=2`, ≤ 5 children,
  parent's remaining timeout, cost rollup, `AGENT_SWITCH` event.
- **MCP layer**: local `filesystem` tools run in-container behind a realpath
  jail (`run-task --self-test-jail` proves it). Remote servers (GitHub P0;
  HTTP/browser P1) execute host-side through the MCP proxy
  (`POST /internal/tools/v1/call`, run-token auth) — **OAuth 2.1 + PKCE only**,
  tokens AES-256-GCM at rest, auto-refresh, revocation on disconnect. API-key/PAT
  configs are rejected with 422. **Setup required:** create a GitHub OAuth App
  (callback `<PUBLIC_BASE_URL>/api/oauth/github/callback`) and set
  `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` in `backend/.env`.
- **Trace**: `GET /api/runs/:id/trace` — run tree (depth ≤ 3) + events + cost
  rollup + tool aggregates, assembled without N+1. Same for
  `GET /api/workflow-executions/:id/trace`.
- **UI**: run detail page (live event timeline with reconnect, output, trace
  tree), Workflows page (step builder + live stepper), MCP page (OAuth connect).
- Phase 2 E2E: `bash scripts/e2e-phase2.sh` (workflow → events → trace).

## Phase 3 — Trigger.dev orchestration + admin observability

- **Trigger.dev is a delivery layer only** (`backend/trigger/dispatch.ts`): its
  tasks POST dispatch orders to `POST /internal/orchestrator/v1/dispatch`
  (shared-secret auth) and retry on delivery failure. Tenant resolution,
  container selection, OpenCode execution, MCP and cost tracking all stay in
  the backend. Without `TRIGGER_SECRET_KEY`, an in-process fallback runs the
  same dispatch path (no cross-restart durability).
- **Self-hosted Trigger.dev** (official v4 `hosting/docker` stack — webapp
  :8030, supervisor, registry :5000, MinIO :9000):
  1. `bash scripts/trigger-selfhost.sh up` — boots the stack (first run clones
     the official repo into `.trigger-selfhost/`).
  2. `bash scripts/trigger-selfhost.sh logs` — open the magic-link login URL
     printed by the webapp; create your org + project at http://localhost:8030.
  3. If the worker needs a token: `bash scripts/trigger-selfhost.sh token`.
  4. In `backend/.env`: set `TRIGGER_API_URL=http://localhost:8030`,
     `TRIGGER_SECRET_KEY` (project → API keys) and `TRIGGER_PROJECT_REF`.
  5. In the Trigger.dev dashboard → project → Environment Variables, set
     `BACKEND_INTERNAL_URL=http://host.docker.internal:4001` and
     `ORCHESTRATOR_DISPATCH_SECRET=<same value as backend/.env>` — tasks run
     inside the worker containers and reach the backend through the host gateway.
  6. Deploy the tasks: `cd backend && npx trigger.dev@latest login -a http://localhost:8030`
     then `npx trigger.dev@latest deploy --self-hosted` (or `dev` while developing).
- **Triggers**: per-workspace webhook hooks (`POST /api/workspaces/:id/hooks`
  → public ingress `POST /api/hooks/:token`, rate-limited) and cron schedules
  (`POST /api/workspaces/:id/schedules`, standard 5-field cron; registered as
  Trigger.dev schedules when configured, otherwise fired by the local scheduler).
- **Every dispatch writes a `TriggerRun` row** (tenant, workspace, type,
  status, retries, redacted payload, links to platform runs → cost).
- **Admin observability** (reads only our DB, never the Trigger.dev API):
  - `GET /api/admin/triggerdev/runs` — filters: `status`, `tenantId`,
    `workspaceId`, `triggerType`, `from`/`to`; cursor pagination; each row
    carries duration, retries, tokens and aggregated cost.
  - `GET /api/admin/triggerdev/runs/:id` — execution timeline, per-run event
    logs, MCP calls, full OpenCode trace, errors, redacted payload.
  - Guard: `PLATFORM_ADMIN_EMAILS` (cross-tenant by design — operator view).
  - UI: **Trigger runs** page under the Admin sidebar section.
- Full lifecycle example (Gmail → Trigger.dev → agent → Slack): see
  [PLATFORM.md](PLATFORM.md) Phase 3.

## Security & ops notes

- The backend talks to `/var/run/docker.sock`, which is **root-equivalent on the
  host**. Run it on a dedicated host/VM; optionally front the socket with
  docker-socket-proxy restricted to the container/volume/network/exec endpoints.
- Provider keys live only in backend env. Secrets and `Authorization` headers are
  redacted from logs (pino).
- Agent output is untrusted and always rendered as escaped text in the UI.
- `GET /healthz` checks DB + Docker daemon. Graceful shutdown waits ≤ 30 s for
  active runs.
- `opencode` is installed in the runtime image; `run-task` drives it when
  `USE_OPENCODE=1`, otherwise it uses the built-in executor (same stdio
  contract, LLM via the gateway, file/shell tools scoped to `/workspace`).

## Activepieces integration (dynamic MCP client)

Arken can attach **any** MCP server that speaks the Streamable-HTTP transport,
discover its tools at runtime, and expose them to agents — no code change per
provider. Activepieces is the reference integration.

**How it works.** An MCP server is a normal `HTTP`-type `MCPServer` with
`config.mcp = true` and `config.baseUrl` pointing at the transport endpoint
(e.g. `http://localhost:8091/mcp`). A bearer token is stored **encrypted** in
`config.tokenEnc` (AES-256-GCM, `mcp/crypto.ts`) and never leaves the host.
Discovery (`POST /api/mcp-servers/:id/discover`, ADMIN) runs JSON-RPC
`initialize → notifications/initialized → tools/list` (cursor-paginated, SSE or
JSON responses both parsed) and stores the result in the existing JSON columns:
`allowedTools` = discovered tool **names** (enforcement + agent prompt),
`config.discoveredTools` = `{name, description, inputSchema}` for the UI and the
agent's live-capabilities section. At run time the proxy routes a `tool_call`
whose tool is in `allowedTools` through the generic MCP client (`mcp/client.ts`)
via `tools/call`; everything else is unchanged. The client is dependency-free
(plain fetch + JSON-RPC), honours `Mcp-Session-Id`, and times out at 15 s/call.

**1. Run Activepieces locally** (official image, PGLITE, no external DB):

```bash
docker run -d --name activepieces -p 8091:80 \
  -e AP_FRONTEND_URL=http://localhost:8091 \
  -e AP_DB_TYPE=PGLITE -e AP_REDIS_TYPE=MEMORY \
  -v ~/.activepieces:/root/.activepieces \
  activepieces/activepieces:latest
```

Open <http://localhost:8091>, create the first (owner) account, and note the
project you land in. (The REST API is under the `/api` prefix, e.g.
`http://localhost:8091/api/v1/...`; the MCP transport is at `/mcp`.)

**2. Generate an MCP token.** Sign in to get a user JWT, find your `projectId`
(`GET /api/v1/users/me` or `GET /api/v1/projects`), then:

```bash
curl -s -X POST \
  http://localhost:8091/api/v1/projects/<PROJECT_ID>/mcp-server/token \
  -H "Authorization: Bearer <YOUR_AP_USER_JWT>" | jq -r .mcpToken
```

The response is `{ mcpServerUrl, mcpToken }`. Tokens expire — on a `401` during
discovery or a tool call, Arken surfaces a clear error telling you to regenerate
it via the same `POST /v1/projects/:projectId/mcp-server/token` call.

> Note: on a fresh instance sign-up is open, but once the first user exists the
> platform becomes **invitation-only** (`INVITATION_ONLY_SIGN_UP`). Create the
> owner through the UI, not the API, then mint the token as above.

**3. Connect it.** Either:

- **UI** — Dashboard → MCP → **Add Activepieces**. Base URL is prefilled
  (`http://localhost:8091`); paste the token (and optionally the project id and a
  tool filter). Arken upserts the workspace's `activepieces` server and runs
  discovery. Existing `HTTP` MCP cards also get a **Discover tools** button and
  show discovered tools as chips with description tooltips.
- **Endpoint** — `POST /api/workspaces/:id/integrations/activepieces` (ADMIN)
  with `{ baseUrl?, token, projectId?, toolFilter?, discover? }`. Omitted fields
  fall back to the `ACTIVEPIECES_*` env vars.

**4. Configure via env** (all optional — see `backend/.env.example`):

| Var | Purpose |
| --- | --- |
| `ACTIVEPIECES_BASE_URL` | Base URL; the MCP endpoint is `<base>/mcp`. |
| `ACTIVEPIECES_MCP_TOKEN` | Bearer JWT; enables the live test suite and one-click connect defaults. |
| `ACTIVEPIECES_PROJECT_ID` | Reference project id (for regeneration hints). |
| `ACTIVEPIECES_TOOL_FILTER` | Discovery filter: comma-separated names and/or `/regex/` (e.g. `/^ap_research/, read`). |

**Filtering tools.** `config.toolFilter` (or `ACTIVEPIECES_TOOL_FILTER`) is
applied during discovery: a bare word matches a tool name case-insensitively,
and `/pattern/flags` entries are regular expressions. Only matching tools land
in `allowedTools`, so you can expose, say, read-only `ap_research_*` tools while
hiding writes.

**Extending to other MCP servers.** Nothing here is Activepieces-specific: create
any `HTTP` server with `config.mcp = true` and a `baseUrl` ending in the
transport path, click **Discover tools**, and the same client/proxy path serves
it. For a bearer-authenticated server, store the token host-side (encrypted) —
the Activepieces module (`integrations/activepieces/`) is the template.

**Tests.** `backend/src/mcp/client.test.ts` and
`backend/src/integrations/activepieces/service.test.ts` run against an in-process
fixture MCP server (list across cursor pages, SSE framing, session id, bearer
auth, `echo` execution, and the tool filter). The live blocks are
`describe.skipIf(!process.env.ACTIVEPIECES_MCP_TOKEN)` — set
`ACTIVEPIECES_MCP_TOKEN` (and optionally `ACTIVEPIECES_BASE_URL`) in
`backend/.env` to exercise the real `:8091` endpoint.
