import { Router, Response } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { validateQuery } from "../middleware/error";
import { getExecutionTrace, getRunTrace } from "./trace.service";

const TraceQuerySchema = z.object({
  eventsLimit: z.coerce.number().int().min(1).max(2000).default(500),
});

/** Mounted under /api/runs */
export const runTraceRouter = Router();
runTraceRouter.use(requireAuth);

runTraceRouter.get(
  "/:id/trace",
  validateQuery(TraceQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof TraceQuerySchema>;
    res.json(await getRunTrace(req.auth!.tenantId, String(req.params.id), query.eventsLimit));
  }
);

/** Mounted under /api/workflow-executions */
export const executionTraceRouter = Router();
executionTraceRouter.use(requireAuth);

executionTraceRouter.get(
  "/:id/trace",
  validateQuery(TraceQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof TraceQuerySchema>;
    res.json(
      await getExecutionTrace(req.auth!.tenantId, String(req.params.id), query.eventsLimit)
    );
  }
);
