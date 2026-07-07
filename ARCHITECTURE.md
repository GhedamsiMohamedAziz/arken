# Production Integration Architecture — OAuth → MCP → Docker → OpenCode

How this repo wires **OAuth → Integration Storage → MCP Activation → Workspace
Docker → OpenCode Execution → Agent Tools**, and where each piece lives.

> Terminology note: in this codebase an "integration" **is** an `MCPServer` row
> plus its `MCPConnection` (the encrypted token record). One remote MCP server
> per provider per workspace — that is the integration.

---

## A. System architecture (text diagram)

```
┌─────────── BROWSER (dashboard, JWT) ───────────┐
│  /dashboard/mcp  → "Connect GitHub/Slack/Google"│
└───────────────┬─────────────────────────────────┘
                │ 1. POST /api/mcp-servers/:id/connect
                ▼
┌──────────────────────── BACKEND (Express, :3001) ───────────────────────┐
│  OAuth controller       src/mcp/routes.ts                                │
│    · start:   startConnect()  → state+PKCE, returns authorizeUrl         │
│    · callback: /api/oauth/:provider/callback  (ONE pattern, all providers)│
│  Integration service    src/mcp/mcp.service.ts                           │
│    · exchange code → encrypt tokens (AES-256-GCM) → status CONNECTED      │
│    · single-flight refresh, revoke on disconnect                         │
│  MCP manager            src/mcp/proxy.ts   (mounted on the gateway :4001) │
│    · POST /internal/tools/v1/call  → verify workspace+enabled+tool        │
│      → inject OAuth token → call provider → emit TOOL_CALL                │
│  Workspace orchestrator src/lib/docker.ts + services/workspace.service.ts │
│    · create/start/stop container, egress lockdown network, exec run-task  │
│  LLM gateway            src/llm/gateway.ts (:4001) — every model call     │
└───────┬──────────────────────────┬───────────────────────┬──────────────┘
        │ tokens (encrypted)        │ dockerode              │ provider APIs
        ▼                           ▼                        ▼  (host-side only)
   PostgreSQL                Docker Engine            GitHub / Slack / Google
   MCPServer                 ┌───────────────────────────────────────────┐
   MCPConnection(enc)        │ agents-internal  (Internal=true, NO egress)│
   Workspace / Run / …       │  ┌──────────────┐        ┌──────────────┐  │
                             │  │ ws-<t>-<w>   │──only──▶│ acme-egress  │──▶ host :4001
                             │  │ OpenCode     │  :4001  │ socat bridge │  │  (gateway+MCP)
                             │  │ /workspace   │         └──────────────┘  │
                             │  └──────────────┘                          │
                             └───────────────────────────────────────────┘
   The workspace container can reach ONLY acme-egress:4001. No route to the
   internet. Every external action → MCP proxy → host executes it with the token.
```

Data path of one external action (agent wants a GitHub repo list):
`OpenCode → http://acme-egress:4001/internal/tools/v1/call {server:"github",tool:"list_repos"}`
`→ (socat) host gateway → MCP proxy verifies + injects token → GitHub API → result back`.
The token is injected in `src/mcp/tools.ts` **only** and never crosses into the container.

---

## B. Database schema (PostgreSQL / Prisma)

The integration store (already migrated). Every table carries `tenantId`; every
remote integration is bound to a single `workspaceId`.

```prisma
enum MCPServerType       { FILESYSTEM GITHUB SLACK GOOGLE HTTP BROWSER }
enum MCPConnectionStatus { DISCONNECTED PENDING_AUTH CONNECTED ERROR REVOKED }

model MCPServer {              // the "integration"
  id          String        @id @default(cuid())
  tenantId    String
  workspaceId String                              // workspace binding
  name        String                              // referenced by agents as `server`
  type        MCPServerType
  enabled     Boolean       @default(true)        // MCP activation flag
  config      Json                                // NON-secret: allowedTools[], baseUrl
  createdAt   DateTime      @default(now())
  workspace   Workspace     @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  connection  MCPConnection?
  @@unique([tenantId, workspaceId, name])
  @@index([tenantId])
}

model MCPConnection {          // encrypted credential store, 1:1 with a server
  id              String              @id @default(cuid())
  tenantId        String
  mcpServerId     String              @unique
  status          MCPConnectionStatus @default(DISCONNECTED)   // active / failed / disconnected
  accessTokenEnc  String?             // AES-256-GCM (MCP_TOKEN_ENC_KEY)
  refreshTokenEnc String?             // AES-256-GCM
  scopes          String[]
  expiresAt       DateTime?
  oauthState      String?             // single-use, 10-min TTL, tenant-bound
  codeVerifierEnc String?             // PKCE verifier, encrypted, only during PENDING_AUTH
  lastError       String?
  updatedAt       DateTime            @updatedAt
  createdAt       DateTime            @default(now())
  server          MCPServer           @relation(fields: [mcpServerId], references: [id], onDelete: Cascade)
  @@index([tenantId])
}
```

Status mapping to the requested `active|failed|disconnected`:
`CONNECTED = active`, `ERROR = failed`, `DISCONNECTED|REVOKED = disconnected`,
`PENDING_AUTH` = mid-OAuth. **No plaintext token is ever stored, logged, or put
in an event payload** — tokens exist decrypted only in memory during a host-side
tool call.

---

## C. Backend TypeScript structure

```
src/mcp/
  routes.ts          OAuth controller  — connect / enable / disable / DELETE +
                     public /api/oauth/:provider/callback (rate-limited, state-validated)
  mcp.service.ts     Integration service — registry CRUD, startConnect(),
                     handleOAuthCallback(), getAccessToken() (single-flight refresh),
                     disconnectServer(), config validation (rejects PAT/API-key → 422)
  crypto.ts          AES-256-GCM encrypt/decrypt (key = MCP_TOKEN_ENC_KEY, 32B hex)
  proxy.ts           MCP manager — /internal/tools/v1/call: authz + token injection + TOOL_CALL
  tools.ts           Per-provider executors (GitHub, Slack, Google, HTTP, browser) — the
                     ONLY place a decrypted token is used
  oauth/
    provider.ts      interface MCPOAuthProvider { authorizeUrl, exchangeCode, refresh, revoke }
    github.ts  slack.ts  google.ts     concrete providers + providerFor(type)
src/lib/docker.ts    Workspace orchestrator — createWorkspaceContainer(),
                     ensureEgressLockdown() (internal net + socat proxy), gatewayUrlFor()
src/services/workspace.service.ts   lifecycle (create→RUNNING⇄STOPPED), reconciliation
src/queue/runner.ts  run pipeline — mints per-run token, execTask() in the container
```

Signatures (all `tenantId`-scoped, cross-tenant → 404):
```ts
// Integration service
startConnect(tenantId, serverId): Promise<{ authorizeUrl }>
handleOAuthCallback(code, state): Promise<string /* frontend redirect */>
getAccessToken(server): Promise<string>          // refreshes if within 60s of expiry
disconnectServer(tenantId, serverId): Promise<void>

// MCP manager (proxy.ts) — reachable only with a valid short-lived run token
POST /internal/tools/v1/call { server, tool, args } → { result }

// Workspace orchestrator
createWorkspaceContainer({ tenantId, workspaceId, userId }): Promise<{ containerId, volumeName }>
ensureEgressLockdown(): Promise<void>            // idempotent; creates net + proxy once
gatewayUrlFor(containerId): Promise<string>      // acme-egress:4001 under lockdown
```

---

## D. MCP activation lifecycle

```
create server (DISCONNECTED)                     POST /api/workspaces/:id/mcp-servers
      │  (config validated; PAT/API-key → 422; OAuth-only for remote)
      ▼
connect  →  PENDING_AUTH                          POST /api/mcp-servers/:id/connect
      │     state (single-use, 10m) + PKCE verifier (encrypted) stored
      │     returns authorizeUrl → browser opens provider consent
      ▼
callback →  exchange code (PKCE) → encrypt tokens → CONNECTED
      │                                            GET /api/oauth/:provider/callback
      ▼
ACTIVE:  enabled=true + status=CONNECTED
      │  → tool calls from runs in this workspace succeed
      │  → getAccessToken() auto-refreshes on expiry (single-flight per connection)
      │  → refresh failure → status=ERROR + Notification row
      ▼
disable (proxy rejects calls)  /  enable          POST …/disable  •  …/enable
      ▼
disconnect → REVOKED                              DELETE /api/mcp-servers/:id
             provider revoke (best-effort) + tokens deleted
```

**No container restart is needed to activate an integration.** Tool availability
is resolved per call: the proxy checks `enabled && CONNECTED && tool ∈ allowedTools`
at request time. So "connect GitHub → OpenCode immediately gains GitHub tools"
happens the instant the callback flips the row to CONNECTED — the next
`tool_call` the agent makes just starts succeeding. (A restart is only involved
when the workspace was STOPPED; the run pipeline auto-starts it.)

---

## E. Docker workspace architecture

One workspace = one hardened container + one named volume, on an **internal**
network with a single egress path.

- **Image** `opencode-runtime:latest`; entrypoint `run-task` reads a JSON task on
  stdin, streams `@@EVENT@@` / logs on stderr, returns `@@RESULT@@{…}` on stdout.
- **Hardening**: non-root uid 1000, `CapDrop:[ALL]`, `no-new-privileges`,
  read-only rootfs + tmpfs `/tmp`, `Memory/MemorySwap` 1 GiB, `NanoCpus` 1,
  `PidsLimit` 256, `RestartPolicy:no`.
- **Network (lockdown)**: attached to `agents-internal` (`Internal=true` → no
  route off-host). The only reachable peer is `acme-egress`, a tiny `socat`
  side-container that forwards `:4001` to the host gateway. Result: the container
  can reach the LLM gateway + MCP proxy and **nothing else** — verified:
  `curl https://api.github.com` from inside fails, `curl http://acme-egress:4001/healthz` succeeds.
- **Filesystem MCP** runs in-container, jailed to `/workspace` with a realpath +
  symlink check (`run-task --self-test-jail` proves 7/7 escape attempts blocked).
- **Scale**: containers are stateless beyond their volume; the orchestrator
  reconciles Docker↔DB on boot, reaps idle workspaces, and one shared egress
  proxy serves every workspace on the node. Per-tenant / global run-concurrency
  caps bound resource use; nothing is per-container besides the volume.

---

## F. End-to-end GitHub flow

```
1. User clicks "Connect with OAuth" on /dashboard/mcp (GitHub server, enabled)
2. POST /api/mcp-servers/:id/connect
     → MCPConnection: PENDING_AUTH, oauthState=<rand>, codeVerifierEnc=<enc(PKCE)>
     → returns authorizeUrl (github.com/login/oauth/authorize?…S256…)
3. Browser → GitHub consent → redirect to
     GET /api/oauth/github/callback?code&state         (the ONE callback pattern)
4. handleOAuthCallback: validate+consume state → exchange code with PKCE verifier
     → encrypt access/refresh tokens (AES-256-GCM) → status CONNECTED
     → redirect to /dashboard/mcp?connected=github
5. Integration is now ACTIVE for THIS workspace only. No restart.
6. An agent run executes in ws-<tenant>-<workspace>:
     OpenCode emits tool_call {server:"github", tool:"list_repos"}
     → http://acme-egress:4001/internal/tools/v1/call  (only reachable endpoint)
     → MCP proxy: server belongs to run's workspace? enabled? tool allowed? ✓
     → getAccessToken() (refresh if needed) → GitHub API (host-side)
     → result returned to the container; TOOL_CALL event emitted (token never included)
7. Observability: /dashboard/runs/:id timeline shows the TOOL_CALL; the trace
     aggregates github/list_repos calls; costs roll up per tenant.
```

Slack and Google are identical, swapping `:provider` and the scope set. Slack
uses OAuth v2 (bot token, no PKCE); Google uses PKCE + `access_type=offline`.

---

## G. Security model

- **Token encryption at rest**: AES-256-GCM (`iv|authTag|ciphertext`, base64),
  key from `MCP_TOKEN_ENC_KEY` (32-byte hex). Access **and** refresh tokens and
  the PKCE verifier are all encrypted. Rotating the key invalidates stored tokens
  (users reconnect) — no plaintext fallback exists.
- **OAuth hardening**: authorization-code + PKCE (S256) where the provider
  supports it; `state` is random, single-use, 10-minute TTL, tenant-bound and
  consumed **before** the code exchange; callback route is rate-limited; remote
  configs containing a PAT/API-key/basic-auth are rejected at creation with 422
  (OAuth-only).
- **Tenant & workspace isolation**: `tenantId` is read only from the verified
  JWT; every query filters by it in the service layer; cross-tenant access → 404.
  Integrations are bound to `workspaceId` and the proxy re-checks
  `server.workspaceId === run.workspaceId` on every call — **no token is shared
  across workspaces**, even within a tenant.
- **Containers hold no secrets**: no provider keys, no OAuth tokens, no LLM keys
  in the container env or filesystem. They authenticate to the gateway/MCP proxy
  with a short-lived **per-run token** (hashed on the Run row, TTL = run timeout,
  revoked at run end).
- **No direct external calls from agents**: egress lockdown makes the internet
  physically unreachable from the workspace network; the only path out is the MCP
  proxy, which executes actions host-side with the right token and records a
  `TOOL_CALL`. This is enforced by the network, not by convention.
- **Secrets never logged**: pino redacts `authorization`/`token`/`secret`/…;
  event payloads run through the same redaction before persistence.
```

## H. docker.sock mitigation (least-privilege Docker API)

**Threat**: the backend orchestrates workspace containers via the Docker
Engine API. Direct access to `/var/run/docker.sock` is root-equivalent on the
host — a compromised backend could mount host paths, run privileged
containers, or read secrets from any container.

**Mitigation**: an optional [tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy)
(HAProxy in front of the socket) that only forwards the API sections the
backend actually uses and denies everything else:

| Allowed (`=1`) | Why |
| --- | --- |
| `CONTAINERS`, `POST` | create / inspect / list / remove workspace containers |
| `ALLOW_START`, `ALLOW_STOP`, `ALLOW_RESTARTS` | container start/stop lifecycle |
| `EXEC` | `run-task` execution inside containers |
| `VOLUMES` | per-workspace volumes |
| `NETWORKS` | `agents-net` / `agents-internal` |
| `IMAGES` | image pulls (`alpine/socat`, runtime image) |

Everything else (`BUILD`, `COMMIT`, `SWARM`, `SYSTEM`, `SECRETS`, `PLUGINS`,
`SERVICES`, `NODES`, …) stays at the proxy's deny-by-default. Notably, the
proxy blocks nothing the platform relies on: container `HostConfig` hardening
(read-only rootfs, `CapDrop: ALL`, `no-new-privileges`, memory/pids limits)
is applied by the backend itself in `backend/src/lib/docker.ts`.

**How it's wired**:

- `docker-compose.dev.yml` declares the proxy under the `hardened` profile —
  it is **not** started by default; local dev keeps talking to the socket
  directly and nothing changes.
- `backend/src/lib/docker.ts` builds the dockerode client from
  `config.DOCKER_HOST`: unset → local socket (default); `tcp://host:port` →
  the proxy; `unix:///path` → alternate socket.

```bash
# Opt-in locally / in staging:
docker compose -f docker-compose.dev.yml --profile hardened up -d
echo "DOCKER_HOST=tcp://localhost:2375" >> backend/.env   # then restart backend
```

**Recommended production deployment**:

1. Run the socket proxy on the Docker host, mounting the socket **read-only**
   (`/var/run/docker.sock:/var/run/docker.sock:ro`) with the allow-list above.
2. Never publish port 2375 beyond loopback or a private Docker network. If
   the backend runs in a container, put backend + proxy on a dedicated
   internal network and set `DOCKER_HOST=tcp://docker-socket-proxy:2375`
   instead of mounting the socket into the backend container at all.
3. Keep the proxy image pinned (e.g. `tecnativa/docker-socket-proxy:0.3`) and
   `restart: unless-stopped`.
4. Treat the proxy as defense-in-depth, not a sandbox: `CONTAINERS+POST+EXEC`
   still allows creating containers with arbitrary bind mounts, so the
   backend host should additionally be a dedicated, minimal VM. For stronger
   isolation, consider rootless Docker or a user-namespaced daemon.
