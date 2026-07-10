import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { z } from "zod";

// Minimal .env loader (no dotenv dependency). Existing env vars win.
const envPath = join(__dirname, "..", ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
}

const int = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback);

const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: int(3001),
  LLM_GATEWAY_PORT: int(4001),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(1).default("dev-secret-change-me"),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  // Temporary local override: set LLM_OVERRIDE=ollama to route EVERY model call
  // to a local Ollama instance (real inference, $0). Unset to restore providers.
  LLM_OVERRIDE: z.string().optional(),
  OLLAMA_BASE_URL: z.string().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().default("qwen2.5-coder:7b"),
  GLOBAL_MAX_RUNS: int(10),
  TENANT_MAX_RUNS: int(2),
  // Durable run queue (BullMQ) + run-log pub/sub. docker-compose.dev.yml maps
  // the platform Redis to host port 6390 — set REDIS_URL accordingly in .env.
  REDIS_URL: z.string().default("redis://localhost:6379"),
  IDLE_TIMEOUT_MIN: int(30),
  // Stop a workspace's container as soon as it has no more active work
  // (no queued/running runs, no active workflow executions). 1 = default.
  STOP_WORKSPACE_AFTER_RUN: z
    .string()
    .optional()
    .transform((v) => v === undefined || v === "1" || v === "true"),
  RUN_DEFAULT_TIMEOUT_MS: int(600_000),
  RUN_MAX_TIMEOUT_MS: int(1_800_000),
  RUNTIME_IMAGE: z.string().default("opencode-runtime:latest"),
  // Run agent tasks through the real opencode executor (with the Arken MCP
  // bridge) instead of the built-in loop. run-task falls back to the built-in
  // loop if opencode is unavailable.
  AGENT_USE_OPENCODE: z.coerce.boolean().default(false),
  // Docker Engine endpoint. Unset (default) = local /var/run/docker.sock.
  // Set to tcp://localhost:2375 to go through the docker-socket-proxy
  // (docker compose --profile hardened) instead of the raw root socket.
  // Also accepts unix:///path/to/docker.sock.
  DOCKER_HOST: z.string().optional(),
  DOCKER_NETWORK: z.string().default("agents-net"),
  // Per-workspace container resource limits. 2 GiB gives headroom for tool
  // commands (tsc, tests) — bump higher when running heavy local models.
  WORKSPACE_MEMORY_GIB: z.coerce.number().positive().default(2),
  WORKSPACE_PIDS_LIMIT: int(512),
  // --- Phase 2 ---
  WORKFLOW_MAX_STEPS: int(10),
  WORKFLOW_MAX_DURATION_MIN: int(60),
  MAX_DELEGATION_DEPTH: int(2),
  MAX_CHILD_RUNS_PER_RUN: int(5),
  MAX_EVENTS_PER_RUN: int(10_000),
  EVENT_PAYLOAD_MAX_KB: int(16),
  EVENT_RETENTION_DAYS: int(30),
  MCP_TOKEN_ENC_KEY: z.string().optional(),
  GITHUB_OAUTH_CLIENT_ID: z.string().optional(),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().optional(),
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // 1 = workspace containers get NO direct internet egress; the only reachable
  // service is the gateway proxy (LLM + MCP tools). External actions must go
  // through MCP executors on the host.
  WORKSPACE_EGRESS_LOCKDOWN: z
    .string()
    .optional()
    .transform((v) => v === undefined || v === "1" || v === "true"),
  DOCKER_INTERNAL_NETWORK: z.string().default("agents-internal"),
  EGRESS_PROXY_NAME: z.string().default("acme-egress"),
  PUBLIC_BASE_URL: z.string().default("http://localhost:3000"),
  // --- Phase 3: Trigger.dev orchestration + admin observability ---
  TRIGGER_SECRET_KEY: z.string().optional(),
  TRIGGER_PROJECT_REF: z.string().optional(),
  // Self-hosted Trigger.dev instance URL (the SDK reads this from the env).
  TRIGGER_API_URL: z.string().optional(),
  // Where Trigger.dev tasks reach the backend's internal dispatch endpoint
  BACKEND_INTERNAL_URL: z.string().default("http://localhost:4001"),
  ORCHESTRATOR_DISPATCH_SECRET: z.string().default("dev-dispatch-secret-change-me"),
  PLATFORM_ADMIN_EMAILS: z.string().default(""),
  // --- Billing (Stripe). All optional: absent = billing endpoints return a
  // clear BILLING_NOT_CONFIGURED error, the server still boots. Use TEST keys. ---
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // Stripe Price IDs for the self-serve tiers (create them in the dashboard).
  STRIPE_PRICE_PRO: z.string().optional(),
  STRIPE_PRICE_TEAM: z.string().optional(),
  BILLING_TRIAL_DAYS: int(14),
  // Enforce plan quotas (run cap, spend cap, workspace cap, remote-MCP feature
  // gate, plan-based concurrency). Metering is always on; this switches on the
  // 402 gates. Default ON (production behavior) — set BILLING_ENFORCE_QUOTAS=false
  // (or 0) in backend/.env to keep a dev environment non-blocking.
  BILLING_ENFORCE_QUOTAS: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? true : v === "1" || v === "true")),
  // Gate agent runs on the tenant owner's email being verified. Mirrors the
  // BILLING_ENFORCE_QUOTAS shape but DEFAULT OFF (undefined = false) so dev,
  // demo and existing tests stay unaffected until it is explicitly flipped on
  // with EMAIL_VERIFICATION_ENFORCED=1 (or =true) in backend/.env.
  EMAIL_VERIFICATION_ENFORCED: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
  // --- Transactional email (Resend). Absent → DEV transport: emails are
  // logged (with their links) instead of sent, and nothing breaks. ---
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Arken <onboarding@resend.dev>"),
  // URL containers use to reach the gateway (host.docker.internal = the host)
  LLM_GATEWAY_URL: z.string().default("http://host.docker.internal:4001"),
  // --- Activepieces MCP integration (all optional) ---
  // Base URL of the Activepieces instance (the MCP endpoint is <BASE_URL>/mcp).
  ACTIVEPIECES_BASE_URL: z.string().optional(),
  // Bearer JWT from POST /v1/projects/:projectId/mcp-server/token. When set,
  // the "Add Activepieces" flow / ensureActivepiecesServer can seed a server
  // without the caller supplying a token, and live tests are enabled.
  ACTIVEPIECES_MCP_TOKEN: z.string().optional(),
  ACTIVEPIECES_PROJECT_ID: z.string().optional(),
  // Optional discovery filter — comma-separated names and/or /regex/ patterns.
  ACTIVEPIECES_TOOL_FILTER: z.string().optional(),
  // --- Activepieces per-tenant provisioning (dedicated container per tenant) ---
  // Master switch for on-demand provisioning. Absent → enabled in dev, disabled
  // in production (surfaced as config.activepiecesProvisionEnabled below).
  ACTIVEPIECES_PROVISION_ENABLED: z.string().optional(),
  // Docker image for the per-tenant instances. Pin a known version: the MCP
  // token endpoint (POST /mcp-server/token) and the /mcp Streamable-HTTP
  // transport exist from 0.86.x; `latest` on this host is 0.82.0 where that
  // endpoint 404s. Bump deliberately, not implicitly via `latest`.
  ACTIVEPIECES_IMAGE: z.string().default("activepieces/activepieces:0.86.1"),
  // Inclusive host-port range Arken allocates instances from. Must NOT overlap
  // the standalone AP on :8091.
  ACTIVEPIECES_PORT_RANGE: z.string().default("8100-8199"),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  UPLOADS_DIR: z.string().default(join(__dirname, "..", "data", "uploads")),
  LOG_LEVEL: z.string().default("info"),
  // Enterprise SSO via WorkOS. Absent → SSO config is stored/previewed but the
  // IdP handshake returns a clear "not configured" until these are provided.
  WORKOS_API_KEY: z.string().optional(),
  WORKOS_CLIENT_ID: z.string().optional(),
  WORKOS_REDIRECT_URI: z.string().default("http://localhost:3001/api/auth/sso/callback"),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  // Logger is not available yet — this is a boot-time fatal.
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = {
  ...parsed.data,
  isDev: parsed.data.NODE_ENV !== "production",
  corsOrigins: parsed.data.CORS_ORIGINS.split(",").map((s) => s.trim()),
  platformAdminEmails: parsed.data.PLATFORM_ADMIN_EMAILS.split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  triggerDevEnabled: Boolean(parsed.data.TRIGGER_SECRET_KEY),
  billingEnabled: Boolean(parsed.data.STRIPE_SECRET_KEY),
  // True once the WorkOS credentials are present; gates the live IdP handshake.
  ssoProviderConfigured: Boolean(parsed.data.WORKOS_API_KEY && parsed.data.WORKOS_CLIENT_ID),
  // On-demand AP provisioning: explicit env wins, otherwise on outside production.
  activepiecesProvisionEnabled:
    parsed.data.ACTIVEPIECES_PROVISION_ENABLED !== undefined
      ? parsed.data.ACTIVEPIECES_PROVISION_ENABLED === "1" ||
        parsed.data.ACTIVEPIECES_PROVISION_ENABLED === "true"
      : parsed.data.NODE_ENV !== "production",
};

export type Config = typeof config;
