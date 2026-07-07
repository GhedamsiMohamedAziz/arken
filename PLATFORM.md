# OpenCode Workspace Runtime Layer — Assumptions & Plan

## PHASE 3 — Trigger.dev orchestration + admin observability

### Architecture (rules enforced)
```
Gmail/Slack/GitHub webhooks ─▶ POST /api/hooks/:token ─┐
Cron (Trigger.dev schedules │ local scheduler) ────────┤
Internal events ───────────────────────────────────────┤
                                                       ▼
                        enqueueTrigger()  ── records TriggerRun (PENDING)
                                                       │
                    ┌──────── TRIGGER_SECRET_KEY set? ─┴───────────┐
                    ▼ yes                                          ▼ no (dev fallback)
        Trigger.dev task `dispatch-agent-event`             in-process queue
        (queue/concurrencyKey=tenant, retries)                     │
                    │  POST /internal/orchestrator/v1/dispatch     │
                    └───────────────► BACKEND ◄────────────────────┘
                                  (x-orchestrator-secret)
        tenant/workspace resolution → agent → platform Run (existing queue,
        container exec, LLM gateway, MCP proxy, cost) → TriggerRun mirrors the
        run's terminal status. Admin routes read ONLY our database.
```
- **Trigger.dev never executes business logic** — its tasks are ≤20-line delivery
  shims that POST the dispatch order to the backend and retry on delivery failure.
  Cron = `schedules.task` registered per `TriggerSchedule` row (externalId = row id).
- **Trigger.dev is SELF-HOSTED** (official v4 `hosting/docker` stack, webapp :8030):
  `scripts/trigger-selfhost.sh` boots it; the SDK/CLI point at it via
  `TRIGGER_API_URL`. Tasks run inside the self-hosted worker containers and reach
  the backend at `http://host.docker.internal:4001` (set in the project's env vars
  in the Trigger.dev dashboard, together with `ORCHESTRATOR_DISPATCH_SECRET`).
- Without `TRIGGER_SECRET_KEY` the same dispatch path runs through an in-process
  fallback (real execution, no durability) — set the key to upgrade, nothing else changes.
- Every dispatch is idempotent on `dispatchKey`; Trigger.dev attempt number → `retryCount`.
- **Admin observability**: `GET /api/admin/triggerdev/runs` (+`/:id`) query the
  `TriggerRun` table (never the Trigger.dev API), guarded by `PLATFORM_ADMIN_EMAILS`.
  Cross-tenant on purpose: this is the platform-operator view; tenant users keep
  their tenant-scoped views. Cost = sum of linked platform runs' `costUsd`.

### Full lifecycle example (Gmail → Slack)
1. Gmail push notification hits `POST /api/hooks/wht_9f2…` (token → TriggerHook row:
   tenant T, workspace W, agent Developer, source GMAIL).
2. `enqueueTrigger` writes TriggerRun `tr_123` (PENDING, payloadSummary redacted) and
   triggers `dispatch-agent-event` (concurrencyKey = T).
3. The task POSTs `/internal/orchestrator/v1/dispatch {triggerRunId: tr_123, attempt: 1}`.
4. Backend resolves W's container, renders the hook's inputTemplate with the payload,
   creates platform Run `run_456` (linked `triggerRunId`) → existing pipeline executes
   OpenCode in W's container; the agent reads the email content, then calls
   `tool_call {server:"slack", tool:"post_message"}` → MCP proxy executes it host-side
   with the workspace's OAuth token → `TOOL_CALL` event.
5. Run SUCCEEDED → TriggerRun `tr_123` → SUCCESS (duration, cost aggregated).
6. Admin opens `/dashboard/admin/triggers`, filters `triggerType=GMAIL status=SUCCESS`,
   opens `tr_123` → timeline (RUN_STARTED → LLM_CALL ×n → TOOL_CALL slack → RUN_COMPLETED),
   OpenCode trace, retries, cost.

## PHASE 2 — Events, Workflows, MCP, Tracing

### Assumptions
1. Agents are per-workspace rows: `WorkflowStep.agentType` resolves to that workspace's agent of the same type at execution time. `PLANNER`/`REVIEWER` join the code templates — new workspaces get 5 agents; existing workspaces lazily create the missing ones on first workflow use.
2. Workflows are workspace-scoped (`@@unique([tenantId, workspaceId, name])`), so the seeded **"Ship Feature"** template is auto-created with every new workspace (like agent templates), not globally.
3. The MCP Proxy (`POST /internal/tools/v1/call`) is mounted on the existing internal gateway listener (:4001) — same trust model, run-token auth. The delegation tool [P1] is served by the same endpoint (`server: "platform"`).
4. `LLM_CALL` events are emitted by the gateway right after the CostLog write; container `@@EVENT@@` stderr lines are parsed host-side in the runner's onLog with a strict type allowlist and server-forced context.
5. OAuth callback flows through the Next proxy: `PUBLIC_BASE_URL=http://localhost:3000` in dev (redirect URI `<base>/api/mcp/oauth/callback`). **You must create a GitHub OAuth App and set `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET`** — no keys, no PATs. `MCP_TOKEN_ENC_KEY` is generated locally (32-byte hex).
6. Run detail moves to a dedicated page (`/dashboard/runs/[id]`) with the live Event Timeline; Workflows and MCP get sidebar pages with a workspace selector.
7. Delegated child runs execute synchronously inside the parent's exec (same container, shared timeout budget) — they do not take a second queue slot; workflow executions hold ONE tenant slot for their entire duration.
8. Retention job [P1] runs every 24 h in-process; graceful shutdown flushes the event buffer.

### Delta plan
schema+migration+templates → `src/events/*` (+ gateway/runner wiring) → `src/workflows/*` → `src/mcp/*` (+ proxy on :4001) → delegation → `src/trace/*` → runtime image (emitEvent + fs tools jail) → frontend (timeline, workflows, MCP, trace) → docs/tests → E2E verification.

---


## ASSUMPTIONS
1. Existing stack kept: Express 5 + TypeScript strict (CommonJS) backend, Next.js 16 + shadcn/ui frontend, JWT auth. The JSON-file store is **replaced by Prisma + PostgreSQL**; existing auth/profile/notification API shapes are preserved so the current UI keeps working.
2. Tenancy: signup creates a `Tenant` (optional "organization" field, defaults to "<first name>'s team"); the creator is `OWNER`. JWT payload becomes `{ sub, tenantId, role }` — old tokens become invalid (users must sign in again). Existing `data/db.json` users are not migrated.
3. The mission's `User` model is **extended** (not reduced) with the app's existing fields: `name`, `title`, `bio`, `avatarUrl`, `coverUrl`, `preferences Json`; a `Notification` model is added. Password-reset tokens stay in-memory (ephemeral by design).
4. PostgreSQL 16 runs via `docker-compose.dev.yml` on host port **5433** (avoids clashing with any local 5432).
5. `opencode` non-interactive invocation is not assumed: `run-task` isolates the call in ONE function and ships a **built-in fallback agent loop** (LLM via gateway + file/shell tools scoped to `/workspace`) honoring the exact same stdio contract. `USE_OPENCODE=1` switches to the real binary when available.
6. The gateway uses the real `AnthropicProvider` / `OpenAIProvider` exclusively — **you must set `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`) in `backend/.env`** for runs to execute. There is no mock provider.
7. LLM gateway is a **separate HTTP listener on port 4001** (`LLM_GATEWAY_PORT`), reachable from containers at `host.docker.internal:4001`; it is never proxied by the Next.js app.
8. Error envelope `{ error: { code, message } }` applies to all **new platform routes**; legacy auth/notification routes keep their existing `{ error: string }` shape (frontend client handles both).
9. Run concurrency: `p-queue@6` (CJS) for the global cap + a per-tenant semaphore. Timeout/cancel kill the exec'd process inside the container via `pkill -f "run-task --run <runId>"` (procps installed in the image).
10. Prisma `Decimal` money values serialize as strings in JSON; the frontend parses them for display.

## PLAN (implementation order)
1. Prisma schema + Postgres (compose) + migration + `seed.ts` (demo tenant/user; agent templates live in `src/agents/templates.ts`, instantiated into every new workspace).
2. Core: `config.ts`, `logger.ts` (pino), `prisma.ts`, `middleware/auth.ts` (tenant-scoped JWT), `middleware/error.ts`.
3. Port auth/profile/notifications/uploads to Prisma services (same endpoints).
4. `lib/docker.ts` (dockerode only): network, hardened container, volume, exec with timeout/kill.
5. LLM: `provider.ts`, `anthropic.ts`, `openai.ts`, `mock.ts`, `pricing.ts`, `tokens.ts` (run tokens), `gateway.ts` (+ per-run rate limit).
6. Services (`workspace`, `agent`, `run`, `cost`) + `queue/runner.ts` (worker, log bus, reaper, boot reconciliation).
7. Routes (`workspaces`, `agents`, `runs` incl. SSE + cancel, `costs`) with Zod; `app.ts` (helmet, CORS) + `server.ts` (graceful shutdown, healthz).
8. `docker/opencode-runtime/` image + `run-task` entrypoint.
9. Frontend: Workspaces / Workspace detail / Runs / Costs pages, sidebar entries, platform API client.
10. `docker-compose.dev.yml`, `.env.example`, README, E2E curl script, tenant-isolation integration test — then full E2E verification.
