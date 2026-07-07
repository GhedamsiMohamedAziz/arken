import { MCPServerType, Prisma } from "@prisma/client";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { HttpError } from "../../middleware/error";
import { getWorkspace } from "../../services/workspace.service";
import { encryptSecret } from "../../mcp/crypto";
import {
  DiscoveredToolMeta,
  PublicMCPServer,
  discoverServerTools,
  getServer,
  toPublicServer,
} from "../../mcp/mcp.service";
import { activepiecesConfig, activepiecesMcpEndpoint } from "./config";

export const ACTIVEPIECES_SERVER_NAME = "activepieces";

export interface EnsureActivepiecesInput {
  /** Activepieces base URL (defaults to ACTIVEPIECES_BASE_URL). */
  baseUrl?: string;
  /** MCP bearer JWT (defaults to ACTIVEPIECES_MCP_TOKEN). */
  token?: string;
  /** Project id, kept for reference/regeneration hints (defaults to env). */
  projectId?: string;
  /** Discovery filter override (defaults to ACTIVEPIECES_TOOL_FILTER). */
  toolFilter?: string;
  /** Run discovery immediately after upsert (default true). */
  discover?: boolean;
}

/**
 * Upserts the workspace's single "activepieces" MCP server (type HTTP, MCP
 * transport) with an encrypted bearer token, then optionally runs discovery.
 *
 * Everything is stored in the existing JSON columns — no schema change:
 *   config = { mcp:true, baseUrl:<base>/mcp, toolFilter?, tokenEnc:<enc>,
 *              projectId?, allowedTools:[…], discoveredTools:[…] }
 */
export async function ensureActivepiecesServer(
  tenantId: string,
  workspaceId: string,
  input: EnsureActivepiecesInput = {}
): Promise<{ server: PublicMCPServer; tools: DiscoveredToolMeta[] }> {
  await getWorkspace(tenantId, workspaceId);

  const env = activepiecesConfig();
  const baseUrl = (input.baseUrl ?? env.baseUrl ?? "").trim();
  const token = (input.token ?? env.mcpToken ?? "").trim();
  const projectId = (input.projectId ?? env.projectId ?? "").trim();
  const toolFilter = (input.toolFilter ?? env.toolFilter ?? "").trim();

  if (!baseUrl) {
    throw new HttpError(
      422,
      "VALIDATION_ERROR",
      "Activepieces base URL is required (set ACTIVEPIECES_BASE_URL or pass baseUrl)."
    );
  }
  if (!token) {
    throw new HttpError(
      422,
      "VALIDATION_ERROR",
      "An Activepieces MCP token is required. Generate one via POST /v1/projects/:projectId/mcp-server/token."
    );
  }

  const endpoint = activepiecesMcpEndpoint(baseUrl);

  // Preserve any previously discovered tools if the server already exists so a
  // re-run without immediate discovery doesn't wipe the agent's capabilities.
  const existing = await prisma.mCPServer.findFirst({
    where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
  });
  const prior = (existing?.config ?? {}) as Record<string, unknown>;

  const nextConfig: Record<string, unknown> = {
    mcp: true,
    baseUrl: endpoint,
    tokenEnc: encryptSecret(token),
    ...(toolFilter ? { toolFilter } : {}),
    ...(projectId ? { projectId } : {}),
    allowedTools: Array.isArray(prior.allowedTools) ? prior.allowedTools : [],
    ...(Array.isArray(prior.discoveredTools) ? { discoveredTools: prior.discoveredTools } : {}),
  };

  const server = existing
    ? await prisma.mCPServer.update({
        where: { id: existing.id },
        data: { config: nextConfig as Prisma.InputJsonValue, enabled: true },
      })
    : await prisma.mCPServer.create({
        data: {
          tenantId,
          workspaceId,
          name: ACTIVEPIECES_SERVER_NAME,
          type: MCPServerType.HTTP,
          config: nextConfig as Prisma.InputJsonValue,
        },
      });

  logger.info(
    { tenantId, workspaceId, serverId: server.id, endpoint },
    "activepieces mcp server upserted"
  );

  if (input.discover === false) {
    const full = await getServer(tenantId, server.id);
    return { server: toPublicServer(full), tools: [] };
  }

  return discoverServerTools(tenantId, server.id);
}
