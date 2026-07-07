import { Router, Response } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import { deleteAgent, getAgent, toPublicAgent, updateAgent } from "../services/agent.service";

export const agentsRouter = Router();
agentsRouter.use(requireAuth);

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
  validateBody(UpdateSchema),
  async (req: AuthedRequest, res: Response) => {
    const agent = await updateAgent(req.auth!.tenantId, String(req.params.id), req.body);
    res.json({ agent });
  }
);

agentsRouter.delete("/:id", async (req: AuthedRequest, res: Response) => {
  await deleteAgent(req.auth!.tenantId, String(req.params.id));
  res.json({ message: "Agent deleted." });
});
