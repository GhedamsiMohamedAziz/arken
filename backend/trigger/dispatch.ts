import { schedules, task } from "@trigger.dev/sdk/v3";

/**
 * Trigger.dev tasks — DELIVERY SHIMS ONLY (architecture rule 1-2).
 * They never touch the database, containers, MCP or LLMs: they POST a
 * dispatch order to the backend orchestration layer and retry on delivery
 * failure. All business logic lives in the backend.
 */

const BACKEND_URL = process.env.BACKEND_INTERNAL_URL ?? "http://localhost:4001";
const SECRET = process.env.ORCHESTRATOR_DISPATCH_SECRET ?? "";

async function deliver(triggerRunId: string, attempt: number): Promise<unknown> {
  const res = await fetch(`${BACKEND_URL}/internal/orchestrator/v1/dispatch`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-orchestrator-secret": SECRET,
    },
    body: JSON.stringify({ triggerRunId, attempt }),
  });
  if (!res.ok) {
    // Throwing lets Trigger.dev's retry policy take over (attempt increments).
    throw new Error(`backend dispatch returned ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

/** Event/webhook deliveries — queued with per-tenant concurrencyKey. */
export const dispatchAgentEvent = task({
  id: "dispatch-agent-event",
  queue: { concurrencyLimit: 2 },
  run: async (payload: { triggerRunId: string }, { ctx }) => {
    return deliver(payload.triggerRunId, ctx.attempt.number);
  },
});

/** Cron ticks — one Trigger.dev schedule per TriggerSchedule row (externalId). */
export const platformCron = schedules.task({
  id: "platform-cron",
  run: async (payload) => {
    if (!payload.externalId) return { skipped: "no externalId" };
    const res = await fetch(`${BACKEND_URL}/internal/orchestrator/v1/cron-tick`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-orchestrator-secret": SECRET,
      },
      body: JSON.stringify({
        scheduleId: payload.externalId,
        timestamp: payload.timestamp.toISOString(),
      }),
    });
    if (!res.ok) {
      throw new Error(`backend cron-tick returned ${res.status}: ${await res.text()}`);
    }
    return res.json();
  },
});
