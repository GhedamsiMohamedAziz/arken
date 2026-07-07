import { ApInstanceStatus } from "@prisma/client";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { flattenToolResult, McpClient } from "../../mcp/client";
import { isMcpServer, mcpBaseUrlOf, mcpTokenOf } from "../../mcp/mcp.service";
import { ACTIVEPIECES_SERVER_NAME } from "./service";
import { apBaseUrl } from "./instance";

/**
 * Read-only view of a tenant's Activepieces engine + the apps that already have
 * a live connection, derived by calling the `ap_list_connections` MCP tool on
 * the tenant's own dedicated instance.
 *
 * Never throws and never logs a secret: any failure downgrades to an empty
 * connection list while still reporting the engine's lifecycle state so the
 * frontend can render "provisioning" vs "ready" vs "connect an app".
 */

export type EngineStatus = "NONE" | "PENDING" | "RUNNING" | "ERROR";

export interface TenantConnectionsResult {
  /** Lifecycle of the tenant's dedicated AP engine. */
  engine: EngineStatus;
  /** Short piece names (catalog `name`, e.g. "slack") with a live connection. */
  connectedApps: string[];
  /** Base URL of the tenant's AP instance, for building a connect deep-link. */
  baseUrl?: string;
}

const LIST_CONNECTIONS_TOOL = "ap_list_connections";
const MCP_TIMEOUT_MS = 8_000;
const PIECE_PREFIX = "@activepieces/piece-";

/** Maps the DB instance status to the engine status exposed to the frontend. */
function engineStatusOf(status: ApInstanceStatus): EngineStatus {
  switch (status) {
    case ApInstanceStatus.RUNNING:
      return "RUNNING";
    case ApInstanceStatus.ERROR:
      return "ERROR";
    // PENDING (booting) and STOPPED (awaiting boot-time reconciliation) both
    // read as "not yet ready to connect apps".
    default:
      return "PENDING";
  }
}

/** `@activepieces/piece-slack` → `slack` (catalog short name). */
function shortPieceName(pieceName: string): string {
  return pieceName.startsWith(PIECE_PREFIX) ? pieceName.slice(PIECE_PREFIX.length) : pieceName;
}

/**
 * Coerces whatever `ap_list_connections` returns (array, {data:[]},
 * {connections:[]}, or a single object) into the list of connection records.
 */
function extractConnectionList(flat: unknown): Array<Record<string, unknown>> {
  const asRecords = (arr: unknown): Array<Record<string, unknown>> =>
    Array.isArray(arr)
      ? arr.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      : [];

  if (Array.isArray(flat)) return asRecords(flat);
  if (flat && typeof flat === "object") {
    const obj = flat as Record<string, unknown>;
    for (const key of ["connections", "data", "items", "result"]) {
      if (Array.isArray(obj[key])) return asRecords(obj[key]);
    }
  }
  return [];
}

/** Pulls a `@activepieces/piece-*` name out of a single connection record. */
function pieceNameOf(conn: Record<string, unknown>): string | null {
  for (const key of ["pieceName", "piece_name", "piece"]) {
    const v = conn[key];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

export async function listTenantConnections(
  tenantId: string,
  workspaceId: string
): Promise<TenantConnectionsResult> {
  const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
  if (!row) {
    return { engine: "NONE", connectedApps: [] };
  }

  const baseUrl = apBaseUrl(row.hostPort);
  const engine = engineStatusOf(row.status);

  // Only reach out to the MCP endpoint when the engine is actually up.
  if (engine !== "RUNNING") {
    return { engine, connectedApps: [], baseUrl };
  }

  const server = await prisma.mCPServer.findFirst({
    where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
  });
  if (!server || !server.enabled || !isMcpServer(server)) {
    return { engine, connectedApps: [], baseUrl };
  }

  const url = mcpBaseUrlOf(server);
  if (!url) {
    return { engine, connectedApps: [], baseUrl };
  }

  try {
    const client = new McpClient({ url, token: mcpTokenOf(server), timeoutMs: MCP_TIMEOUT_MS });
    const raw = await client.toolsCall(LIST_CONNECTIONS_TOOL, {});
    const flat = flattenToolResult(raw);
    const connections = extractConnectionList(flat);

    const shortNames = new Set<string>();
    for (const conn of connections) {
      const pieceName = pieceNameOf(conn);
      if (pieceName) shortNames.add(shortPieceName(pieceName));
    }

    return { engine, connectedApps: [...shortNames].sort(), baseUrl };
  } catch (err) {
    // Best-effort: the engine is up but the tool call failed (token rotation,
    // transient). Report the engine state with an empty list; never a secret.
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ tenantId, workspaceId, err: message }, "ap_list_connections failed");
    return { engine, connectedApps: [], baseUrl };
  }
}
