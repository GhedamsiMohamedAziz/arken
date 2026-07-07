import { Express, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { config } from "../config";
import { validateBody } from "../middleware/error";
import { dispatchTriggerRun } from "./dispatch.service";
import { fireSchedule } from "./scheduler";

const DispatchSchema = z.object({
  triggerRunId: z.string().min(1),
  attempt: z.number().int().min(1).default(1),
});

const CronTickSchema = z.object({
  scheduleId: z.string().min(1),
  timestamp: z.coerce.date(),
});

function requireOrchestratorSecret(req: Request, res: Response, next: NextFunction): void {
  const secret = req.headers["x-orchestrator-secret"];
  if (secret !== config.ORCHESTRATOR_DISPATCH_SECRET) {
    res.status(401).json({
      error: { code: "UNAUTHORIZED", message: "Invalid orchestrator secret." },
    });
    return;
  }
  next();
}

/**
 * Internal orchestration entrypoint called by Trigger.dev tasks (never by
 * browsers). Auth: shared secret header — rotate ORCHESTRATOR_DISPATCH_SECRET
 * to revoke. Business logic stays entirely in the backend (§rules 1-3).
 */
export function mountOrchestratorDispatch(app: Express): void {
  app.post(
    "/internal/orchestrator/v1/dispatch",
    requireOrchestratorSecret,
    validateBody(DispatchSchema),
    async (req: Request, res: Response) => {
      const body = req.body as z.infer<typeof DispatchSchema>;
      const result = await dispatchTriggerRun(body.triggerRunId, body.attempt);
      res.status(result.replayed ? 200 : 202).json(result);
    }
  );

  // Cron ticks delivered by the Trigger.dev `platform-cron` schedule task.
  app.post(
    "/internal/orchestrator/v1/cron-tick",
    requireOrchestratorSecret,
    validateBody(CronTickSchema),
    async (req: Request, res: Response) => {
      const body = req.body as z.infer<typeof CronTickSchema>;
      const minute = new Date(body.timestamp);
      minute.setSeconds(0, 0);
      await fireSchedule(body.scheduleId, `cron_${body.scheduleId}_${minute.getTime()}`);
      res.status(202).json({ scheduleId: body.scheduleId, fired: true });
    }
  );
}
