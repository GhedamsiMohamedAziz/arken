import { createHash, randomBytes } from "crypto";
import {
  MCPConnection,
  MCPConnectionStatus,
  MCPServer,
  MCPServerType,
  Prisma,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError, notFound } from "../middleware/error";
import { assertRemoteMcpAllowed } from "../billing/metering";
import { getWorkspace } from "../services/workspace.service";
import { notifyUser, notifyWorkspaceOwner } from "../services/notification.service";
import { decryptSecret, encryptSecret } from "./crypto";
import { providerFor } from "./oauth/github";
import { TokenSet } from "./oauth/provider";
import { McpClient, McpToolDef } from "./client";
import { runProviderAction } from "./tools";

const STATE_TTL_MS = 10 * 60 * 1000;
const REMOTE_TYPES = new Set<MCPServerType>([
  MCPServerType.GITHUB,
  MCPServerType.SLACK,
  MCPServerType.GOOGLE,
]);

/**
 * OAuth provider servers get a FIXED, recognizable name (one per workspace)
 * instead of an arbitrary user string like "bn" — so both the UI and the
 * agent's capabilities always show the real provider. This is what lets an
 * agent map "check git repos" to the GitHub server reliably.
 */
export const CANONICAL_SERVER_NAME: Partial<Record<MCPServerType, string>> = {
  GITHUB: "github",
  SLACK: "slack",
  GOOGLE: "google-calendar",
};

/** The stored name for a server of this type, forcing the canonical name for providers. */
export function serverNameFor(type: MCPServerType, requested: string): string {
  return CANONICAL_SERVER_NAME[type] ?? requested;
}

/* ---------- Config validation (§5.3 + OAuth-only rule) ---------- */

const SECRET_KEY_RE = /token|secret|password|apikey|api_key|pat|authorization|credential/i;
const SECRET_VALUE_RE = /^(ghp_|github_pat_|gho_|Bearer |Basic |sk-)/i;

function rejectEmbeddedCredentials(value: unknown, path = "config"): void {
  if (typeof value === "string" && SECRET_VALUE_RE.test(value.trim())) {
    throw new HttpError(
      422,
      "VALIDATION_ERROR",
      `${path} contains a credential. Remote MCP connections are OAuth-only — connect with "Connect with OAuth" instead.`
    );
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(key)) {
        throw new HttpError(
          422,
          "VALIDATION_ERROR",
          `${path}.${key} looks like a credential. Remote MCP connections are OAuth-only.`
        );
      }
      rejectEmbeddedCredentials(v, `${path}.${key}`);
    }
  }
}

const FilesystemConfig = z.object({ allowedTools: z.array(z.string()).default([]) }).strict();
const GitHubConfig = z
  .object({
    allowedTools: z.array(z.string()).min(1),
  })
  .strict();
const SlackConfig = z.object({ allowedTools: z.array(z.string()).min(1) }).strict();
const GoogleConfig = z.object({ allowedTools: z.array(z.string()).min(1) }).strict();
/**
 * Metadata for a tool discovered from an MCP endpoint. Kept OUT of allowedTools
 * (which stays a string[] of names for enforcement + the agent prompt) and
 * stored under config.discoveredTools so descriptions/schemas survive.
 */
const DiscoveredTool = z.object({
  name: z.string(),
  description: z.string().default(""),
  inputSchema: z.record(z.string(), z.unknown()).default({}),
});
export type DiscoveredToolMeta = z.infer<typeof DiscoveredTool>;

const HttpConfig = z
  .object({
    baseUrl: z.string().url(),
    // MCP-transport servers discover their tools later, so an empty list is
    // valid at creation; plain "request" HTTP servers still pass ["request"].
    allowedTools: z.array(z.string()).default([]),
    // When true, baseUrl is a Streamable-HTTP MCP endpoint (JSON-RPC), not a
    // plain REST base — tool calls go through the generic MCP client.
    mcp: z.boolean().optional(),
    // Optional discovery filter: comma-separated names and/or /regex/ patterns.
    toolFilter: z.string().optional(),
    // Populated by discovery; never sent by clients (bearer creds are rejected
    // upstream, and tokenEnc is only written host-side by the module upsert).
    discoveredTools: z.array(DiscoveredTool).optional(),
  })
  .strict()
  .refine((c) => c.mcp === true || c.allowedTools.length > 0, {
    message: "allowedTools must not be empty for a non-MCP HTTP server.",
  });
const BrowserConfig = z.object({ allowedTools: z.array(z.string()).min(1) }).strict();

export function validateServerConfig(
  type: MCPServerType,
  raw: unknown
): Record<string, unknown> {
  rejectEmbeddedCredentials(raw);
  const schema =
    type === MCPServerType.FILESYSTEM
      ? FilesystemConfig
      : type === MCPServerType.GITHUB
        ? GitHubConfig
        : type === MCPServerType.SLACK
          ? SlackConfig
          : type === MCPServerType.GOOGLE
            ? GoogleConfig
            : type === MCPServerType.HTTP
              ? HttpConfig
              : BrowserConfig;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      422,
      "VALIDATION_ERROR",
      `Invalid ${type} config: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`
    );
  }
  return parsed.data as Record<string, unknown>;
}

export function allowedToolsOf(server: MCPServer): string[] {
  const cfg = server.config as { allowedTools?: unknown };
  return Array.isArray(cfg.allowedTools) ? (cfg.allowedTools as string[]) : [];
}

/** True when this HTTP server speaks the MCP Streamable-HTTP transport. */
export function isMcpServer(server: MCPServer): boolean {
  return (
    server.type === MCPServerType.HTTP &&
    (server.config as { mcp?: unknown }).mcp === true
  );
}

/** The MCP endpoint URL for an MCP HTTP server (config.baseUrl). */
export function mcpBaseUrlOf(server: MCPServer): string | null {
  const cfg = server.config as { baseUrl?: unknown };
  return typeof cfg.baseUrl === "string" ? cfg.baseUrl : null;
}

/** Discovered tool metadata (name/description/inputSchema), if any. */
export function discoveredToolsOf(server: MCPServer): DiscoveredToolMeta[] {
  const cfg = server.config as { discoveredTools?: unknown };
  const raw = Array.isArray(cfg.discoveredTools) ? cfg.discoveredTools : [];
  return raw.filter(
    (t): t is DiscoveredToolMeta => !!t && typeof (t as { name?: unknown }).name === "string"
  );
}

/** Decrypts the bearer token stored (encrypted) under config.tokenEnc, if present. */
export function mcpTokenOf(server: MCPServer): string | null {
  const enc = (server.config as { tokenEnc?: unknown }).tokenEnc;
  if (typeof enc !== "string" || enc.length === 0) return null;
  try {
    return decryptSecret(enc);
  } catch {
    return null;
  }
}

/** config with any secret (tokenEnc) stripped, for API/UI responses. */
function publicConfig(config: unknown): Record<string, unknown> {
  const { tokenEnc: _drop, ...rest } = (config ?? {}) as Record<string, unknown>;
  return rest;
}

/**
 * Compiles config.toolFilter (comma-separated names and /regex/ patterns) into a
 * predicate. No filter → everything passes. A bare word matches the tool name
 * case-insensitively; `/.../` entries are treated as regular expressions.
 */
export function compileToolFilter(filter: string | undefined | null): (name: string) => boolean {
  const parts = (filter ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return () => true;
  const names = new Set<string>();
  const regexes: RegExp[] = [];
  for (const p of parts) {
    const rx = p.match(/^\/(.*)\/([a-z]*)$/);
    if (rx) {
      try {
        regexes.push(new RegExp(rx[1], rx[2] || "i"));
      } catch {
        // Ignore an invalid regex entry rather than failing the whole filter.
      }
    } else {
      names.add(p.toLowerCase());
    }
  }
  return (name: string) =>
    names.has(name.toLowerCase()) || regexes.some((r) => r.test(name));
}

/**
 * Discovers tools from an MCP HTTP server, applies config.toolFilter, and
 * persists the result: allowedTools = filtered names (string[], for enforcement
 * and the agent prompt) + config.discoveredTools = {name,description,inputSchema}.
 */
export async function discoverServerTools(
  tenantId: string,
  serverId: string
): Promise<{ server: PublicMCPServer; tools: DiscoveredToolMeta[] }> {
  const server = await getServer(tenantId, serverId);
  if (!isMcpServer(server)) {
    throw new HttpError(
      422,
      "VALIDATION_ERROR",
      "Discovery is only available for HTTP servers with config.mcp = true."
    );
  }
  const url = mcpBaseUrlOf(server);
  if (!url) throw new HttpError(422, "VALIDATION_ERROR", "MCP server has no baseUrl.");

  const client = new McpClient({ url, token: mcpTokenOf(server) });
  let discovered: McpToolDef[];
  try {
    discovered = await client.toolsList();
  } catch (err) {
    logger.warn({ err, serverId }, "mcp discovery failed");
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, "MCP_ERROR", "MCP discovery failed.");
  }

  const filter = compileToolFilter((server.config as { toolFilter?: string }).toolFilter);
  const kept = discovered.filter((t) => filter(t.name));
  const meta: DiscoveredToolMeta[] = kept.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));

  const nextConfig = {
    ...(server.config as Record<string, unknown>),
    allowedTools: meta.map((t) => t.name),
    discoveredTools: meta,
  };
  const updated = await prisma.mCPServer.update({
    where: { id: server.id },
    data: { config: nextConfig as Prisma.InputJsonValue },
    include: { connection: true },
  });
  logger.info(
    { serverId, discovered: discovered.length, kept: meta.length },
    "mcp tools discovered"
  );
  return { server: toPublicServer(updated), tools: meta };
}

/* ---------- Registry ---------- */

export interface PublicMCPServer {
  id: string;
  workspaceId: string;
  name: string;
  type: MCPServerType;
  enabled: boolean;
  config: Record<string, unknown>;
  allowedTools: string[];
  mcp: boolean;
  discoveredTools: DiscoveredToolMeta[];
  connection: {
    status: MCPConnectionStatus | "LOCAL";
    scopes: string[];
    expiresAt: string | null;
    lastError: string | null;
  };
  createdAt: string;
}

type ServerWithConnection = MCPServer & { connection: MCPConnection | null };

export function toPublicServer(server: ServerWithConnection): PublicMCPServer {
  const local = !REMOTE_TYPES.has(server.type);
  return {
    id: server.id,
    workspaceId: server.workspaceId,
    name: server.name,
    type: server.type,
    enabled: server.enabled,
    config: publicConfig(server.config),
    allowedTools: allowedToolsOf(server),
    mcp: isMcpServer(server),
    discoveredTools: discoveredToolsOf(server),
    connection: {
      status: local ? "LOCAL" : (server.connection?.status ?? MCPConnectionStatus.DISCONNECTED),
      scopes: server.connection?.scopes ?? [],
      expiresAt: server.connection?.expiresAt?.toISOString() ?? null,
      lastError: server.connection?.lastError ?? null,
    },
    createdAt: server.createdAt.toISOString(),
  };
}

export async function createServer(
  tenantId: string,
  workspaceId: string,
  input: { name: string; type: MCPServerType; config: unknown }
): Promise<PublicMCPServer> {
  await getWorkspace(tenantId, workspaceId);
  // Everything except FILESYSTEM is a remote server → plan feature gate
  // (402 FEATURE_NOT_IN_PLAN). No-op unless BILLING_ENFORCE_QUOTAS is on.
  if (input.type !== MCPServerType.FILESYSTEM) {
    await assertRemoteMcpAllowed(tenantId);
  }
  const validConfig = validateServerConfig(input.type, input.config);

  try {
    const server = await prisma.mCPServer.create({
      data: {
        tenantId,
        workspaceId,
        name: serverNameFor(input.type, input.name),
        type: input.type,
        config: validConfig as Prisma.InputJsonValue,
        ...(REMOTE_TYPES.has(input.type)
          ? { connection: { create: { tenantId, status: MCPConnectionStatus.DISCONNECTED } } }
          : {}),
      },
      include: { connection: true },
    });
    return toPublicServer(server);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "NAME_TAKEN", "An MCP server with this name already exists.");
    }
    throw err;
  }
}

export async function listServers(
  tenantId: string,
  workspaceId: string
): Promise<PublicMCPServer[]> {
  await getWorkspace(tenantId, workspaceId);
  const rows = await prisma.mCPServer.findMany({
    where: { tenantId, workspaceId },
    include: { connection: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(toPublicServer);
}

export async function getServer(
  tenantId: string,
  id: string
): Promise<ServerWithConnection> {
  const server = await prisma.mCPServer.findFirst({
    where: { id, tenantId },
    include: { connection: true },
  });
  if (!server) throw notFound();
  return server;
}

export async function setServerEnabled(
  tenantId: string,
  id: string,
  enabled: boolean
): Promise<PublicMCPServer> {
  const server = await getServer(tenantId, id);
  const updated = await prisma.mCPServer.update({
    where: { id: server.id },
    data: { enabled },
    include: { connection: true },
  });
  return toPublicServer(updated);
}

export async function renameServer(
  tenantId: string,
  id: string,
  newName: string
): Promise<PublicMCPServer> {
  const server = await getServer(tenantId, id);
  try {
    const updated = await prisma.mCPServer.update({
      where: { id: server.id },
      data: { name: newName },
      include: { connection: true },
    });
    return toPublicServer(updated);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "NAME_TAKEN", "An MCP server with this name already exists.");
    }
    throw err;
  }
}

export async function deleteServer(tenantId: string, id: string): Promise<void> {
  const server = await getServer(tenantId, id);
  await disconnectServer(tenantId, id).catch(() => undefined);
  await prisma.mCPServer.delete({ where: { id: server.id } });
}

/* ---------- OAuth 2.1 connect flow (§5.2) ---------- */

const b64url = (buf: Buffer) => buf.toString("base64url");

export async function startConnect(
  tenantId: string,
  serverId: string
): Promise<{ authorizeUrl: string }> {
  const server = await getServer(tenantId, serverId);
  if (!REMOTE_TYPES.has(server.type)) {
    throw new HttpError(422, "VALIDATION_ERROR", `${server.type} servers do not use OAuth.`);
  }
  await assertRemoteMcpAllowed(tenantId);

  const provider = providerFor(server.type);
  const state = b64url(randomBytes(24));
  const codeVerifier = b64url(randomBytes(48));
  const codeChallenge = b64url(createHash("sha256").update(codeVerifier).digest());
  const scopes = provider.defaultScopes(allowedToolsOf(server));
  const redirectUri = `${config.PUBLIC_BASE_URL}/api/oauth/${server.type.toLowerCase()}/callback`;

  await prisma.mCPConnection.upsert({
    where: { mcpServerId: server.id },
    create: {
      tenantId,
      mcpServerId: server.id,
      status: MCPConnectionStatus.PENDING_AUTH,
      oauthState: state,
      codeVerifierEnc: encryptSecret(codeVerifier),
      scopes,
    },
    update: {
      status: MCPConnectionStatus.PENDING_AUTH,
      oauthState: state,
      codeVerifierEnc: encryptSecret(codeVerifier),
      scopes,
      lastError: null,
    },
  });

  return {
    authorizeUrl: provider.authorizeUrl({ redirectUri, state, codeChallenge, scopes }),
  };
}

/** Handles the provider redirect. Returns the frontend URL to redirect to. */
export async function handleOAuthCallback(code: string, state: string): Promise<string> {
  const success = (name: string) =>
    `${config.PUBLIC_BASE_URL}/dashboard/integrations?connected=${encodeURIComponent(name)}`;
  const failure = (reason: string) =>
    `${config.PUBLIC_BASE_URL}/dashboard/integrations?error=${encodeURIComponent(reason)}`;

  const connection = await prisma.mCPConnection.findFirst({
    where: { oauthState: state, status: MCPConnectionStatus.PENDING_AUTH },
    include: { server: true },
  });
  if (!connection || !connection.codeVerifierEnc) {
    return failure("Invalid or expired OAuth state.");
  }

  // Single-use: consume the state IMMEDIATELY, before the code exchange.
  await prisma.mCPConnection.update({
    where: { id: connection.id },
    data: { oauthState: null },
  });

  if (Date.now() - connection.updatedAt.getTime() > STATE_TTL_MS) {
    await prisma.mCPConnection.update({
      where: { id: connection.id },
      data: { status: MCPConnectionStatus.ERROR, lastError: "OAuth state expired." },
    });
    return failure("OAuth state expired — try connecting again.");
  }

  try {
    const provider = providerFor(connection.server.type);
    const tokens = await provider.exchangeCode({
      redirectUri: `${config.PUBLIC_BASE_URL}/api/oauth/${connection.server.type.toLowerCase()}/callback`,
      code,
      codeVerifier: decryptSecret(connection.codeVerifierEnc),
    });
    await storeTokens(connection.id, tokens, connection.scopes);
    logger.info(
      { tenantId: connection.tenantId, serverId: connection.mcpServerId },
      "mcp oauth connected"
    );
    await notifyWorkspaceOwner(
      connection.server.workspaceId,
      `${connection.server.name} connected`,
      `Your agents can now use ${connection.server.name} tools in this workspace.`
    );
    return success(connection.server.name);
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 300) : "OAuth exchange failed.";
    await prisma.mCPConnection.update({
      where: { id: connection.id },
      data: { status: MCPConnectionStatus.ERROR, lastError: message, codeVerifierEnc: null },
    });
    logger.warn({ err, serverId: connection.mcpServerId }, "mcp oauth exchange failed");
    return failure(message);
  }
}

async function storeTokens(
  connectionId: string,
  tokens: TokenSet,
  requestedScopes: string[]
): Promise<void> {
  await prisma.mCPConnection.update({
    where: { id: connectionId },
    data: {
      status: MCPConnectionStatus.CONNECTED,
      accessTokenEnc: encryptSecret(tokens.accessToken),
      refreshTokenEnc: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
      expiresAt: tokens.expiresAt,
      scopes: tokens.scopes.length > 0 ? tokens.scopes : requestedScopes,
      codeVerifierEnc: null,
      lastError: null,
    },
  });
}

/* ---------- Access-token retrieval with single-flight refresh ---------- */

const refreshFlights = new Map<string, Promise<string>>();

export async function getAccessToken(server: ServerWithConnection): Promise<string> {
  const connection = server.connection;
  if (!connection || connection.status !== MCPConnectionStatus.CONNECTED) {
    throw new HttpError(409, "NOT_CONNECTED", `MCP server "${server.name}" is not connected.`);
  }
  if (!connection.accessTokenEnc) {
    throw new HttpError(409, "NOT_CONNECTED", "Connection has no stored token.");
  }

  const needsRefresh =
    connection.expiresAt !== null && connection.expiresAt.getTime() - Date.now() < 60_000;
  if (!needsRefresh) return decryptSecret(connection.accessTokenEnc);

  if (!connection.refreshTokenEnc) {
    throw new HttpError(409, "NOT_CONNECTED", "Token expired and no refresh token is available.");
  }

  const existing = refreshFlights.get(connection.id);
  if (existing) return existing;

  const flight = (async () => {
    try {
      const provider = providerFor(server.type);
      const tokens = await provider.refresh(decryptSecret(connection.refreshTokenEnc as string));
      await storeTokens(connection.id, tokens, connection.scopes);
      return tokens.accessToken;
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 300) : "Token refresh failed.";
      await prisma.mCPConnection.update({
        where: { id: connection.id },
        data: { status: MCPConnectionStatus.ERROR, lastError: message },
      });
      const workspace = await prisma.workspace.findUnique({
        where: { id: server.workspaceId },
        select: { userId: true, tenantId: true },
      });
      if (workspace) {
        await notifyUser(
          workspace.userId,
          workspace.tenantId,
          `MCP connection error: ${server.name}`,
          `Token refresh failed — reconnect the server. (${message})`
        ).catch(() => undefined);
      }
      throw new HttpError(409, "NOT_CONNECTED", `Token refresh failed for "${server.name}".`);
    } finally {
      refreshFlights.delete(connection.id);
    }
  })();

  refreshFlights.set(connection.id, flight);
  return flight;
}

/** Maps a flow's `connection: "<ref>"` to the native MCP server type it needs. */
const CONNECTION_REF_TYPE: Record<string, MCPServerType> = {
  github: MCPServerType.GITHUB,
  slack: MCPServerType.SLACK,
  google: MCPServerType.GOOGLE,
};

/**
 * Runs a native app action (e.g. github.create_issue) for a workspace: resolves
 * its stored token and dispatches to the shared provider executor. Lets the flow
 * engine execute named app actions without Activepieces. Throws NOT_CONNECTED
 * when the workspace has no connected account for the provider.
 */
export async function runWorkspaceAppAction(
  tenantId: string,
  workspaceId: string,
  provider: string,
  action: string,
  inputs: Record<string, unknown>
): Promise<unknown> {
  const type = CONNECTION_REF_TYPE[provider.trim().toLowerCase()];
  if (!type) throw new HttpError(422, "VALIDATION_ERROR", `No native runner for "${provider}".`);
  const token = await resolveWorkspaceConnectionToken(tenantId, workspaceId, provider);
  if (!token) {
    throw new HttpError(409, "NOT_CONNECTED", `No connected "${provider}" account for this workspace.`);
  }
  return runProviderAction(type, token, action, inputs);
}

/**
 * Resolves a flow's `connection` ref (e.g. "github") to the workspace's stored
 * bearer token (with refresh), or null when there is no connected account. This
 * lets the native flow engine authenticate app calls from the SAME per-workspace
 * credential store the MCP tools use — so imported flows run without Activepieces.
 */
export async function resolveWorkspaceConnectionToken(
  tenantId: string,
  workspaceId: string,
  ref: string
): Promise<string | null> {
  const type = CONNECTION_REF_TYPE[ref.trim().toLowerCase()];
  if (!type) return null;
  const server = await prisma.mCPServer.findFirst({
    where: { tenantId, workspaceId, type, enabled: true },
    include: { connection: true },
  });
  if (!server || server.connection?.status !== MCPConnectionStatus.CONNECTED) return null;
  try {
    return await getAccessToken(server);
  } catch {
    return null;
  }
}

/**
 * Connect a remote MCP server (github/slack/google) directly from a Personal
 * Access Token / bearer token — no browser OAuth. Stores it in the same
 * MCPConnection store the OAuth flow uses, so native tools AND native flows
 * (via resolveWorkspaceConnectionToken) can use it immediately. For GitHub the
 * token is validated against the API and its scopes captured.
 */
export async function connectServerWithToken(
  tenantId: string,
  serverId: string,
  token: string
): Promise<PublicMCPServer> {
  const server = await getServer(tenantId, serverId);
  if (!REMOTE_TYPES.has(server.type)) {
    throw new HttpError(422, "VALIDATION_ERROR", `"${server.name}" does not use a token connection.`);
  }

  let scopes: string[] = [];
  if (server.type === MCPServerType.GITHUB) {
    const res = await fetch("https://api.github.com/user", {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "arken-agent-platform/1.0",
      },
    });
    if (!res.ok) {
      throw new HttpError(422, "INVALID_TOKEN", `GitHub rejected the token (HTTP ${res.status}).`);
    }
    scopes = (res.headers.get("x-oauth-scopes") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  await prisma.mCPConnection.upsert({
    where: { mcpServerId: server.id },
    create: {
      tenantId,
      mcpServerId: server.id,
      status: MCPConnectionStatus.CONNECTED,
      accessTokenEnc: encryptSecret(token),
      scopes,
    },
    update: {
      status: MCPConnectionStatus.CONNECTED,
      accessTokenEnc: encryptSecret(token),
      refreshTokenEnc: null,
      expiresAt: null,
      scopes,
      codeVerifierEnc: null,
      oauthState: null,
      lastError: null,
    },
  });
  return toPublicServer(await getServer(tenantId, serverId));
}

export async function disconnectServer(tenantId: string, serverId: string): Promise<void> {
  const server = await getServer(tenantId, serverId);
  const connection = server.connection;
  if (!connection) return;

  if (connection.accessTokenEnc && REMOTE_TYPES.has(server.type)) {
    try {
      const provider = providerFor(server.type);
      await provider.revoke(decryptSecret(connection.accessTokenEnc));
    } catch (err) {
      logger.warn({ err, serverId }, "mcp token revocation failed (best-effort)");
    }
  }

  await prisma.mCPConnection.update({
    where: { id: connection.id },
    data: {
      status: MCPConnectionStatus.REVOKED,
      accessTokenEnc: null,
      refreshTokenEnc: null,
      codeVerifierEnc: null,
      oauthState: null,
      expiresAt: null,
    },
  });
}
