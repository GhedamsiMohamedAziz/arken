import { Router, Response } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../../middleware/auth";
import { validateBody } from "../../middleware/error";
import { ensureActivepiecesServer } from "./service";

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
