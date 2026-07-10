import { Router, Response } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import {
  deleteAgent,
  getAgent,
  listAllAgents,
  toPublicAgent,
  updateAgent,
} from "../services/agent.service";

export const agentsRouter = Router();
agentsRouter.use(requireAuth);

// Tenant-wide list — mounted before '/:id' so '/' isn't captured as an id.
agentsRouter.get("/", async (req: AuthedRequest, res: Response) => {
  const agents = await listAllAgents(req.auth!.tenantId);
  res.json({ agents });
});

agentsRouter.get("/:id", async (req: AuthedRequest, res: Response) => {
  const agent = await getAgent(req.auth!.tenantId, String(req.params.id));
  res.json({ agent: toPublicAgent(agent) });
});

const UpdateSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  systemPrompt: z.string().trim().min(10).max(20_000).optional(),
});

agentsRouter.patch(
  "/:id",
  requireRole(Role.ADMIN),
  validateBody(UpdateSchema),
  async (req: AuthedRequest, res: Response) => {
    const agent = await updateAgent(req.auth!.tenantId, String(req.params.id), req.body);
    res.json({ agent });
  }
);

agentsRouter.delete("/:id", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  await deleteAgent(req.auth!.tenantId, String(req.params.id));
  res.json({ message: "Agent deleted." });
});
