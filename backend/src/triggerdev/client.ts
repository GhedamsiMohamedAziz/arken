import { randomUUID } from "crypto";
import { TriggerRun } from "@prisma/client";
import { config } from "../config";
import { logger } from "../logger";
import { recordPendingTrigger, RecordTriggerInput, setTriggerExtRunId } from "./ingest.service";
import { dispatchTriggerRun } from "./dispatch.service";

/**
 * enqueueTrigger — the single entrypoint for firing a trigger.
 *
 * With TRIGGER_SECRET_KEY set, delivery goes through the Trigger.dev task
 * `dispatch-agent-event` (durable queue, per-tenant concurrency, retries).
 * Without it, a local in-process fallback performs the SAME dispatch — real
 * execution, identical TriggerRun records, just no cross-restart durability.
 */
export async function enqueueTrigger(
  input: Omit<RecordTriggerInput, "dispatchKey"> & { dispatchKey?: string }
): Promise<TriggerRun> {
  const dispatchKey = input.dispatchKey ?? `disp_${randomUUID()}`;
  const triggerRun = await recordPendingTrigger({ ...input, dispatchKey });

  if (config.triggerDevEnabled) {
    try {
      // Dynamic import: the SDK reads TRIGGER_SECRET_KEY from the environment.
      const { tasks } = await import("@trigger.dev/sdk/v3");
      const handle = await tasks.trigger(
        "dispatch-agent-event",
        { triggerRunId: triggerRun.id },
        {
          idempotencyKey: dispatchKey,
          concurrencyKey: triggerRun.tenantId,
          tags: [
            `tenant:${triggerRun.tenantId}`,
            `workspace:${triggerRun.workspaceId}`,
            `type:${triggerRun.triggerType}`,
          ],
        }
      );
      await setTriggerExtRunId(triggerRun.id, handle.id);
      return triggerRun;
    } catch (err) {
      logger.error(
        { err, triggerRunId: triggerRun.id },
        "trigger.dev delivery failed — falling back to local dispatch"
      );
    }
  }

  // Local fallback: same dispatch path, in-process.
  setImmediate(() => {
    void dispatchTriggerRun(triggerRun.id, 1).catch((err) =>
      logger.error({ err, triggerRunId: triggerRun.id }, "local dispatch failed")
    );
  });
  return triggerRun;
}
