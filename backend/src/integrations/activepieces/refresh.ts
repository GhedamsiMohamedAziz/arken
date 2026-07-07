import type { MCPServer } from "@prisma/client";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { encryptSecret, decryptSecret } from "../../mcp/crypto";
import { mcpTokenOf } from "../../mcp/mcp.service";
import { mintMcpToken } from "./apClient";
import { apBaseUrl } from "./instance";
import { ACTIVEPIECES_SERVER_NAME } from "./service";
import { provisionTenantActivepieces } from "./bootstrap";

/**
 * Re-mints the Activepieces MCP token after it expires (the /mcp endpoint 401s)
 * and persists it on the server's config, so agent tool calls self-heal instead
 * of silently failing. Prefers a light re-mint with the stored owner session
 * (no new platform); falls back to a full re-provision. Returns the fresh token,
 * or null if it could not be refreshed.
 */
export async function refreshActivepiecesToken(server: MCPServer): Promise<string | null> {
  if (server.name !== ACTIVEPIECES_SERVER_NAME) return null;

  const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId: server.tenantId } });
  if (!row?.hostPort) return null;
  const baseUrl = apBaseUrl(row.hostPort);
  const cfg = (server.config ?? {}) as Record<string, unknown>;

  // 1) Light path — re-mint with the stored owner session (no new platform).
  const sessionEnc = cfg.apSessionEnc;
  if (typeof sessionEnc === "string") {
    try {
      const session = JSON.parse(decryptSecret(sessionEnc)) as { token?: string; projectId?: string };
      const projectId = session.projectId ?? row.projectId ?? "";
      if (session.token && projectId) {
        const mcp = await mintMcpToken({ baseUrl, jwt: session.token, projectId });
        await prisma.mCPServer.update({
          where: { id: server.id },
          data: { config: { ...cfg, tokenEnc: encryptSecret(mcp.token) } },
        });
        logger.info({ tenantId: server.tenantId }, "refreshed activepieces mcp token (session re-mint)");
        return mcp.token;
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "activepieces token session re-mint failed; falling back to re-provision"
      );
    }
  }

  // 2) Full re-provision — re-auth → platform → mint → discover, then read back
  // the freshly-stored token. (bootstrap does not import refresh → no cycle.)
  try {
    const recap = await provisionTenantActivepieces(server.tenantId, server.workspaceId);
    if (recap.status !== "RUNNING") return null;
    const fresh = await prisma.mCPServer.findUnique({ where: { id: server.id } });
    return fresh ? mcpTokenOf(fresh) : null;
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "activepieces re-provision refresh failed"
    );
    return null;
  }
}
