import { TriggerType, TriggerRunStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { cronMatches } from "./cron";
import { enqueueTrigger } from "./client";
import { dispatchTriggerRun } from "./dispatch.service";

/**
 * Cron firing:
 * - With Trigger.dev configured, each TriggerSchedule row is registered as a
 *   Trigger.dev schedule (externalId = row id) and the `platform-cron` task
 *   delivers the tick to the backend — the PRIMARY path in production.
 * - This local scheduler evaluates enabled schedules every 30 s at minute
 *   granularity and acts as a WATCHDOG: for Trigger.dev-registered rows it
 *   gives the platform-cron task a short grace window each minute, then fires
 *   the row itself if Trigger.dev hasn't delivered. (Trigger.dev's dev-mode
 *   schedules silently detach across worker restarts, which otherwise wedges
 *   every cron with no fallback.) Rows without an external schedule fire
 *   immediately as before.
 *
 * Double fires are impossible: both paths use the same dispatchKey
 * (`cron_<scheduleId>_<minute>`), recordPendingTrigger dedups on that unique
 * key, and dispatchTriggerRun is idempotent — so a race between the local
 * watchdog and Trigger.dev collapses to a single TriggerRun + execution.
 */

// Seconds into the minute the local watchdog waits before firing a
// Trigger.dev-registered schedule, so Trigger.dev wins when it is alive. Must
// stay below the 30 s tick interval so at least one tick per minute clears it.
const TRIGGERDEV_GRACE_SECONDS = 20;

let timer: NodeJS.Timeout | null = null;
let dispatchWatchdog: NodeJS.Timeout | null = null;

async function tick(): Promise<void> {
  const now = new Date();
  const currentMinute = new Date(now);
  currentMinute.setSeconds(0, 0);

  // All enabled schedules — Trigger.dev-registered rows included (watchdog).
  const schedules = await prisma.triggerSchedule.findMany({ where: { enabled: true } });

  for (const schedule of schedules) {
    // Evaluate the cron in the schedule's own timezone (default "UTC").
    if (!cronMatches(schedule.cron, now, schedule.timezone)) continue;
    if (schedule.lastFiredAt && schedule.lastFiredAt >= currentMinute) continue;

    // Give the Trigger.dev platform-cron task first shot at its own schedules
    // for the first few seconds of the minute; only self-fire if it missed.
    if (
      config.triggerDevEnabled &&
      schedule.extScheduleId &&
      now.getSeconds() < TRIGGERDEV_GRACE_SECONDS
    ) {
      continue;
    }

    await prisma.triggerSchedule.update({
      where: { id: schedule.id },
      data: { lastFiredAt: now },
    });

    await fireSchedule(schedule.id, `cron_${schedule.id}_${currentMinute.getTime()}`).catch(
      (err) => logger.error({ err, scheduleId: schedule.id }, "cron fire failed")
    );
  }
}

/** Fires one schedule tick — also used by the Trigger.dev platform-cron task. */
export async function fireSchedule(scheduleId: string, dispatchKey: string): Promise<void> {
  const schedule = await prisma.triggerSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule || !schedule.enabled) return;

  // Both firing paths (local tick + Trigger.dev cron-tick) record the fire time.
  await prisma.triggerSchedule
    .update({ where: { id: scheduleId }, data: { lastFiredAt: new Date() } })
    .catch(() => undefined);

  await enqueueTrigger({
    tenantId: schedule.tenantId,
    workspaceId: schedule.workspaceId,
    agentId: schedule.agentId ?? undefined,
    triggerType: TriggerType.CRON,
    source: `cron:${schedule.name}`,
    payload: { cron: schedule.cron, scheduleName: schedule.name, firedAt: new Date().toISOString() },
    scheduleId: schedule.id,
    dispatchKey,
  });
  logger.info({ scheduleId, tenantId: schedule.tenantId }, "schedule fired");
}

/** Registers/removes the schedule with Trigger.dev when configured. */
export async function syncScheduleWithTriggerDev(scheduleId: string): Promise<void> {
  if (!config.triggerDevEnabled) return;
  const schedule = await prisma.triggerSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) return;
  try {
    const { schedules } = await import("@trigger.dev/sdk/v3");
    if (schedule.enabled) {
      const created = await schedules.create({
        task: "platform-cron",
        cron: schedule.cron,
        externalId: schedule.id,
        deduplicationKey: schedule.id,
      });
      await prisma.triggerSchedule.update({
        where: { id: schedule.id },
        data: { extScheduleId: created.id },
      });
    } else if (schedule.extScheduleId) {
      await schedules.del(schedule.extScheduleId);
      await prisma.triggerSchedule.update({
        where: { id: schedule.id },
        data: { extScheduleId: null },
      });
    }
  } catch (err) {
    logger.error({ err, scheduleId }, "trigger.dev schedule sync failed");
  }
}

/**
 * Dispatch watchdog — the sibling of the cron watchdog for the NEXT hop.
 *
 * `enqueueTrigger` normally hands delivery to Trigger.dev's `dispatch-agent-event`
 * task; when that task is accepted but never processed (dev-mode worker asleep),
 * the TriggerRun is stranded in PENDING and never becomes a Run — the trigger
 * "fires" but nothing executes. A dispatched TriggerRun leaves PENDING the moment
 * dispatch starts (markTriggerRunning → RUNNING), so a row still PENDING past a
 * short grace means delivery was dropped: dispatch it in-process.
 *
 * Safe against races: dispatchTriggerRun is idempotent (returns the existing
 * run/execution), so a later Trigger.dev wake-up can't double-execute.
 *
 * Rows older than the stale ceiling are unrecoverably late (e.g. an every-minute
 * cron that missed an hour) — we CANCEL them rather than backfill a run flood.
 */
const DISPATCH_WATCHDOG_GRACE_MS = 15_000; // let Trigger.dev deliver first
const DISPATCH_STALE_MS = 3 * 60_000; // older PENDING = give up (no backfill)

async function reapStuckDispatches(): Promise<void> {
  const now = Date.now();
  const graceCutoff = new Date(now - DISPATCH_WATCHDOG_GRACE_MS);
  const staleCutoff = new Date(now - DISPATCH_STALE_MS);

  const stale = await prisma.triggerRun.updateMany({
    where: { status: TriggerRunStatus.PENDING, createdAt: { lt: staleCutoff } },
    data: { status: TriggerRunStatus.CANCELLED },
  });
  if (stale.count > 0) {
    logger.warn({ count: stale.count }, "dispatch watchdog cancelled stale (undeliverable) triggers");
  }

  const stuck = await prisma.triggerRun.findMany({
    where: { status: TriggerRunStatus.PENDING, createdAt: { lt: graceCutoff, gte: staleCutoff } },
    orderBy: { createdAt: "asc" },
    take: 25,
    select: { id: true },
  });
  for (const tr of stuck) {
    await dispatchTriggerRun(tr.id, 1).catch((err) =>
      logger.error({ err, triggerRunId: tr.id }, "dispatch watchdog dispatch failed")
    );
  }
  if (stuck.length > 0) {
    logger.info({ count: stuck.length }, "dispatch watchdog dispatched stuck triggers in-process");
  }
}

export function startLocalScheduler(): void {
  timer = setInterval(() => void tick(), 30_000);
  timer.unref();
  dispatchWatchdog = setInterval(() => void reapStuckDispatches(), 15_000);
  dispatchWatchdog.unref();
  logger.info(
    { triggerDev: config.triggerDevEnabled },
    "cron scheduler armed (tick: 30s, dispatch watchdog: 15s)"
  );
}

export function stopLocalScheduler(): void {
  if (timer) clearInterval(timer);
  if (dispatchWatchdog) clearInterval(dispatchWatchdog);
}
