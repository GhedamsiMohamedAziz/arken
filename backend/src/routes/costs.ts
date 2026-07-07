import { Router, Response } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { validateQuery } from "../middleware/error";
import { costSummary } from "../services/cost.service";

export const costsRouter = Router();

costsRouter.use(requireAuth);

const SummaryQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  groupBy: z.enum(["workspace", "agent", "model"]).default("workspace"),
});

costsRouter.get(
  "/summary",
  validateQuery(SummaryQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof SummaryQuerySchema>;
    res.json(await costSummary(req.auth!.tenantId, query));
  }
);
