import { Router, Response } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../../middleware/auth";
import { HttpError, validateBody } from "../../middleware/error";
import { config } from "../../config";
import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { getWorkspace } from "../../services/workspace.service";
import { discoveredToolsOf } from "../../mcp/mcp.service";
import { ensureActivepiecesServer, ACTIVEPIECES_SERVER_NAME } from "./service";
import { provisionTenantActivepieces } from "./bootstrap";
import { apBaseUrl } from "./instance";
import { listTenantConnections } from "./connections";

/**
 * Workspace-scoped Activepieces integration endpoint. Mounted alongside the
 * other /api/workspaces routes WITHOUT touching their existing gates.
 *
 *   POST /api/workspaces/:id/integrations/activepieces   (ADMIN)
 */
export const workspaceIntegrationsRouter = Router();
workspaceIntegrationsRouter.use(requireAuth);

const ActivepiecesBody = z.object({
  baseUrl: z.string().url().optional(),
  token: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  toolFilter: z.string().optional(),
  discover: z.boolean().optional(),
});

workspaceIntegrationsRouter.post(
  "/:id/integrations/activepieces",
  requireRole(Role.ADMIN),
  validateBody(ActivepiecesBody),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof ActivepiecesBody>;
    const { server, tools } = await ensureActivepiecesServer(
      req.auth!.tenantId,
      String(req.params.id),
      body
    );
    res.status(201).json({ server, tools });
  }
);

/* ---------- Per-tenant provisioning (dedicated container) ------------------- */

// Guards against firing a second provisioning pipeline for a tenant while one is
// already running in this process.
const inFlight = new Set<string>();

async function toolsCountFor(tenantId: string, workspaceId: string): Promise<number> {
  const server = await prisma.mCPServer.findFirst({
    where: { tenantId, workspaceId, name: ACTIVEPIECES_SERVER_NAME },
  });
  return server ? discoveredToolsOf(server).length : 0;
}

/**
 * POST /api/workspaces/:id/integrations/activepieces/provision  (ADMIN)
 *
 * Kicks off the (slow: container boot) provisioning pipeline in the background
 * and returns 202 immediately with the current status. Poll the status endpoint
 * for progress. No secrets are ever returned.
 */
workspaceIntegrationsRouter.post(
  "/:id/integrations/activepieces/provision",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    if (!config.activepiecesProvisionEnabled) {
      throw new HttpError(
        503,
        "AP_PROVISION_DISABLED",
        "Activepieces provisioning is disabled (set ACTIVEPIECES_PROVISION_ENABLED=true)."
      );
    }
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    // Validates tenant ownership of the workspace (throws 404 otherwise).
    await getWorkspace(tenantId, workspaceId);

    const existing = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });

    if (!inFlight.has(tenantId)) {
      inFlight.add(tenantId);
      void provisionTenantActivepieces(tenantId, workspaceId)
        .catch((err) => logger.error({ err, tenantId }, "activepieces provisioning crashed"))
        .finally(() => inFlight.delete(tenantId));
    }

    res.status(202).json({ status: existing?.status ?? "PENDING" });
  }
);

/**
 * GET /api/workspaces/:id/integrations/activepieces/status  (ADMIN)
 * → { status, toolsCount, baseUrl?, lastError? }. No secrets.
 */
workspaceIntegrationsRouter.get(
  "/:id/integrations/activepieces/status",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    await getWorkspace(tenantId, workspaceId);

    const row = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
    if (!row) {
      res.json({ status: "NONE", toolsCount: 0 });
      return;
    }
    res.json({
      status: inFlight.has(tenantId) && row.status !== "RUNNING" ? "PENDING" : row.status,
      toolsCount: await toolsCountFor(tenantId, workspaceId),
      baseUrl: apBaseUrl(row.hostPort),
      lastError: row.lastError ?? undefined,
    });
  }
);

/**
 * GET /api/workspaces/:id/connectors/status  (any authenticated member)
 *
 * Connection state for the 753-app catalog for this tenant's dedicated engine:
 *   → { engine, connectedApps: string[] (short names), connectedCount, baseUrl? }
 *
 * `baseUrl` is the tenant's AP instance URL (for building a connect deep-link);
 * NO secret (token) is ever returned. Best-effort: an unreachable engine simply
 * yields an empty connectedApps list with the current engine status.
 */
workspaceIntegrationsRouter.get(
  "/:id/connectors/status",
  async (req: AuthedRequest, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const workspaceId = String(req.params.id);
    await getWorkspace(tenantId, workspaceId);

    const { engine, connectedApps, baseUrl } = await listTenantConnections(tenantId, workspaceId);
    res.json({
      engine,
      connectedApps,
      connectedCount: connectedApps.length,
      ...(baseUrl ? { baseUrl } : {}),
    });
  }
);
