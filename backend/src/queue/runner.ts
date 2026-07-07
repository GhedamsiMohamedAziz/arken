import { randomUUID } from "crypto";
import { DelayedError, Job, Queue, Worker } from "bullmq";
import { RunStatus, WorkspaceStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import PQueue from "p-queue";
import {
  execTask,
  gatewayUrlFor,
  getContainerState,
  killExec,
  listPlatformContainers,
  stopContainer,
} from "../lib/docker";
import { bullConnection, closeRedis, NODE_ID, publisher, subscriber } from "./redis";
import { runtimeLimitsFor } from "./limits";
import { mintRunToken, revokeRunToken } from "../llm/tokens";
import { ensureWorkspaceRunning, stopWorkspaceIfIdle, touchWorkspace } from "../services/workspace.service";
import { emit, finishRunEvents, pruneOldEvents, shutdownEvents } from "../events/event.service";
import { handleContainerLine } from "../events/container-line-parser";
import { completeTriggerFromRun } from "../triggerdev/ingest.service";
import { buildSystemPrompt } from "../agents/prompt";
import { RunEventType, RunKind, MeterKind } from "@prisma/client";
import { concurrencyLimitFor, recordUsage } from "../billing/metering";

/* ---------- Live log bus (feeds the SSE stream) ----------
 *
 * Dual-path: the in-memory bus stays the primary, zero-latency path for
 * same-node subscribers; every event is ALSO published on Redis pub/sub
 * (channel `run-logs:<runId>`), and subscribers listen to both, so an SSE
 * endpoint on another node still sees the lines (multi-node ready).
 * Messages carry the origin NODE_ID — a node ignores its own Redis echo. */

export type LogEvent =
  | { type: "log"; line: string }
  | { type: "status"; status: RunStatus };

interface Channel {
  lines: string[];
  listeners: Set<(event: LogEvent) => void>;
  finished: RunStatus | null;
}

const REPLAY_LINES = 100;
const channels = new Map<string, Channel>();

const LOG_CHANNEL_PREFIX = "run-logs:";

function channel(runId: string): Channel {
  let ch = channels.get(runId);
  if (!ch) {
    ch = { lines: [], listeners: new Set(), finished: null };
    channels.set(runId, ch);
  }
  return ch;
}

/** Deliver an event to the local bus (replay buffer + listeners). */
function deliverLocal(runId: string, event: LogEvent): void {
  const ch = channel(runId);
  if (event.type === "log") {
    ch.lines.push(event.line);
    if (ch.lines.length > REPLAY_LINES) ch.lines.shift();
    for (const listener of ch.listeners) listener(event);
  } else {
    ch.finished = event.status;
    for (const listener of ch.listeners) listener(event);
    setTimeout(() => channels.delete(runId), 60_000).unref();
  }
}

/** Fire-and-forget publish to Redis — SSE must survive a Redis outage. */
function publishLogEvent(runId: string, event: LogEvent): void {
  publisher()
    .publish(LOG_CHANNEL_PREFIX + runId, JSON.stringify({ origin: NODE_ID, event }))
    .catch((err) => logger.debug({ err, runId }, "run-log publish failed"));
}

function appendLog(runId: string, line: string): void {
  deliverLocal(runId, { type: "log", line });
  publishLogEvent(runId, { type: "log", line });
}

function finishLogs(runId: string, status: RunStatus): void {
  deliverLocal(runId, { type: "status", status });
  publishLogEvent(runId, { type: "status", status });
}

/* Redis-side subscriptions, refcounted per run (one shared connection). */

const redisSubCounts = new Map<string, number>();
let subscriberWired = false;

function wireSubscriber(): void {
  if (subscriberWired) return;
  subscriberWired = true;
  subscriber().on("message", (channelName: string, raw: string) => {
    if (!channelName.startsWith(LOG_CHANNEL_PREFIX)) return;
    const runId = channelName.slice(LOG_CHANNEL_PREFIX.length);
    try {
      const msg = JSON.parse(raw) as { origin: string; event: LogEvent };
      if (msg.origin === NODE_ID) return; // already delivered via the in-memory bus
      deliverLocal(runId, msg.event);
    } catch {
      // Malformed message — ignore.
    }
  });
}

function retainRedisSub(runId: string): void {
  wireSubscriber();
  const count = redisSubCounts.get(runId) ?? 0;
  redisSubCounts.set(runId, count + 1);
  if (count === 0) {
    subscriber()
      .subscribe(LOG_CHANNEL_PREFIX + runId)
      .catch((err) => logger.debug({ err, runId }, "run-log subscribe failed"));
  }
}

function releaseRedisSub(runId: string): void {
  const count = redisSubCounts.get(runId) ?? 0;
  if (count <= 1) {
    redisSubCounts.delete(runId);
    subscriber()
      .unsubscribe(LOG_CHANNEL_PREFIX + runId)
      .catch((err) => logger.debug({ err, runId }, "run-log unsubscribe failed"));
  } else {
    redisSubCounts.set(runId, count - 1);
  }
}

/**
 * Subscribes to a run's log stream; replays the last 100 lines (and the
 * terminal status, if already finished). Listens on BOTH the in-memory bus
 * and Redis pub/sub. Returns an unsubscribe function.
 */
export function subscribeRunLogs(
  runId: string,
  listener: (event: LogEvent) => void
): () => void {
  const ch = channel(runId);
  for (const line of ch.lines) listener({ type: "log", line });
  if (ch.finished) {
    listener({ type: "status", status: ch.finished });
    return () => undefined;
  }
  ch.listeners.add(listener);
  retainRedisSub(runId);
  let released = false;
  return () => {
    ch.listeners.delete(listener);
    if (!released) {
      released = true;
      releaseRedisSub(runId);
    }
  };
}

/* ---------- Concurrency: global queue + per-tenant semaphore ---------- */

const queue = new PQueue({ concurrency: config.GLOBAL_MAX_RUNS });

const tenantActive = new Map<string, number>();
const tenantWaiters = new Map<string, Array<() => void>>();

async function acquireTenantSlot(tenantId: string, limit: number): Promise<void> {
  const active = tenantActive.get(tenantId) ?? 0;
  if (active < limit) {
    tenantActive.set(tenantId, active + 1);
    return;
  }
  await new Promise<void>((resolve) => {
    const waiters = tenantWaiters.get(tenantId) ?? [];
    waiters.push(resolve);
    tenantWaiters.set(tenantId, waiters);
  });
  tenantActive.set(tenantId, (tenantActive.get(tenantId) ?? 0) + 1);
}

function releaseTenantSlot(tenantId: string): void {
  tenantActive.set(tenantId, Math.max(0, (tenantActive.get(tenantId) ?? 1) - 1));
  const next = tenantWaiters.get(tenantId)?.shift();
  if (next) next();
}

/* ---------- Cancellation ---------- */

const cancelRequested = new Set<string>();
const activeContainers = new Map<string, string>(); // runId -> containerId

export async function requestCancel(runId: string): Promise<void> {
  cancelRequested.add(runId);

  // Queued: terminal state immediately (the worker skips it when dequeued).
  const updated = await prisma.run.updateMany({
    where: { id: runId, status: RunStatus.QUEUED },
    data: {
      status: RunStatus.CANCELLED,
      finishedAt: new Date(),
      errorMessage: "Cancelled before execution.",
    },
  });
  if (updated.count > 0) {
    finishLogs(runId, RunStatus.CANCELLED);
    return;
  }

  // Running: kill the exec'd process — the worker finalizes the status.
  const containerId = activeContainers.get(runId);
  if (containerId) {
    await killExec(containerId, runId).catch((err) =>
      logger.warn({ err, runId }, "cancel kill failed")
    );
  }
}

/* ---------- Execution pipeline ---------- */

interface AgentResult {
  status: "succeeded" | "failed";
  output: string | null;
  error: string | null;
  usage?: { model: string; inputTokens: number; outputTokens: number };
  toolCalls?: unknown[];
}

function parseResult(stdout: string): AgentResult | null {
  const marker = stdout.lastIndexOf("@@RESULT@@");
  if (marker < 0) return null;
  try {
    return JSON.parse(stdout.slice(marker + "@@RESULT@@".length).trim()) as AgentResult;
  } catch {
    return null;
  }
}

const STDERR_TAIL = 8 * 1024;

async function execute(runId: string, timeoutMs: number): Promise<void> {
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: { agent: true },
  });
  if (!run || run.status !== RunStatus.QUEUED) return; // cancelled or gone

  const log = logger.child({
    tenantId: run.tenantId,
    workspaceId: run.workspaceId,
    runId,
  });

  let finalStatus: RunStatus = RunStatus.FAILED;
  let output: string | null = null;
  let errorMessage: string | null = null;
  let exitCode: number | null = null;
  // Set when the container actually starts running; drives the compute meter.
  let startedAtMs: number | null = null;

  try {
    if (cancelRequested.has(runId)) {
      finalStatus = RunStatus.CANCELLED;
      errorMessage = "Cancelled before execution.";
      return;
    }

    const workspace = await ensureWorkspaceRunning(run.tenantId, run.workspaceId);
    if (!workspace.containerId) throw new Error("Workspace has no container.");

    startedAtMs = Date.now();
    await prisma.run.update({
      where: { id: runId },
      data: { status: RunStatus.RUNNING, startedAt: new Date() },
    });
    await emit({
      tenantId: run.tenantId,
      workspaceId: run.workspaceId,
      runId,
      type: RunEventType.RUN_STARTED,
      payload: {
        agentId: run.agentId,
        agentType: run.agent.type,
        model: run.agent.model,
        kind: run.kind,
        ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
      },
    });
    appendLog(runId, "[platform] run started");

    const { token, hash } = mintRunToken(
      {
        tenantId: run.tenantId,
        workspaceId: run.workspaceId,
        agentId: run.agentId,
        runId,
      },
      timeoutMs + 60_000
    );
    await prisma.run.update({ where: { id: runId }, data: { runTokenHash: hash } });

    activeContainers.set(runId, workspace.containerId);
    runDeadlines.set(runId, Date.now() + timeoutMs);

    const gatewayUrl = await gatewayUrlFor(workspace.containerId);
    // Layered prompt: Arken context + role + live capabilities, before the
    // agent's own skills/instructions.
    const composedPrompt = await buildSystemPrompt(run.agent, run.tenantId, run.workspaceId);
    const task = JSON.stringify({
      runId,
      agent: {
        type: run.agent.type.toLowerCase(),
        systemPrompt: composedPrompt,
        model: run.agent.model,
      },
      task: run.input,
      timeoutMs,
      llm: { baseUrl: gatewayUrl, token },
    });

    const eventCtx = { tenantId: run.tenantId, workspaceId: run.workspaceId, runId };
    const result = await execTask(workspace.containerId, task, {
      runId,
      timeoutMs,
      onLog: (line) => {
        if (!handleContainerLine(eventCtx, line)) appendLog(runId, line);
      },
    });
    exitCode = result.exitCode;

    const parsed = parseResult(result.stdout);
    if (cancelRequested.has(runId)) {
      finalStatus = RunStatus.CANCELLED;
      errorMessage = "Cancelled by user.";
    } else if (result.timedOut) {
      finalStatus = RunStatus.TIMEOUT;
      errorMessage = `Run exceeded ${timeoutMs} ms and was killed.`;
    } else if (result.exitCode === 0 && parsed?.status === "succeeded") {
      finalStatus = RunStatus.SUCCEEDED;
      output = parsed.output ?? "";
      // Safety net (also covers pre-fix runtime images): a succeeded run must
      // never have empty output — downstream workflow steps read it.
      if (!output.trim()) {
        const files = await prisma.runEvent.findMany({
          where: { runId, type: RunEventType.FILE_WRITE },
          select: { payload: true },
        });
        const paths = files
          .map((f) => (f.payload as { path?: string })?.path)
          .filter((p): p is string => Boolean(p));
        output = paths.length
          ? `Run completed. Files written: ${paths.join(", ")}.`
          : "Run completed (no textual output).";
      }
    } else {
      finalStatus = RunStatus.FAILED;
      output = parsed?.output ?? null;
      errorMessage =
        parsed?.error ??
        (result.stderr.trim().slice(-STDERR_TAIL) || `Process exited with code ${result.exitCode}.`);
    }
  } catch (err) {
    finalStatus = cancelRequested.has(runId) ? RunStatus.CANCELLED : RunStatus.FAILED;
    errorMessage = err instanceof Error ? err.message.slice(0, STDERR_TAIL) : "Execution failed.";
    log.error({ err }, "run execution error");
  } finally {
    // Terminal event is persisted BEFORE the Run status changes (§2.1).
    try {
      const totalsRow = await prisma.run.findUnique({
        where: { id: runId },
        select: { inputTokens: true, outputTokens: true, costUsd: true },
      });
      const totals = {
        inputTokens: totalsRow?.inputTokens ?? 0,
        outputTokens: totalsRow?.outputTokens ?? 0,
        costUsd: Number(totalsRow?.costUsd ?? 0),
      };
      if (finalStatus === RunStatus.SUCCEEDED) {
        await emit({
          tenantId: run.tenantId,
          workspaceId: run.workspaceId,
          runId,
          type: RunEventType.RUN_COMPLETED,
          payload: { exitCode, outputChars: output?.length ?? 0, totals },
        });
      } else {
        const reason =
          finalStatus === RunStatus.TIMEOUT
            ? "TIMEOUT"
            : finalStatus === RunStatus.CANCELLED
              ? "CANCELLED"
              : "ERROR";
        await emit({
          tenantId: run.tenantId,
          workspaceId: run.workspaceId,
          runId,
          type: RunEventType.RUN_FAILED,
          payload: { reason, errorMessage: (errorMessage ?? "").slice(0, 2000) },
        });
      }
    } catch (err) {
      log.error({ err }, "terminal event emit failed");
    }

    // A run must never remain RUNNING after its process ends.
    await prisma.run
      .update({
        where: { id: runId },
        data: {
          status: finalStatus,
          output,
          errorMessage,
          exitCode,
          finishedAt: new Date(),
          runTokenHash: null,
        },
      })
      .catch((err) => log.error({ err }, "failed to persist run result"));

    // Compute-minutes meter (Phase 2): the wall-time the container actually ran.
    // Covers every run kind uniformly (single, workflow step, delegated child).
    if (startedAtMs !== null) {
      await recordUsage({
        tenantId: run.tenantId,
        meter: MeterKind.COMPUTE_MINUTES,
        quantity: (Date.now() - startedAtMs) / 60_000,
        idempotencyKey: `run:${runId}:compute`,
      });
    }

    revokeRunToken(runId);
    activeContainers.delete(runId);
    runDeadlines.delete(runId);
    cancelRequested.delete(runId);
    await touchWorkspace(run.workspaceId);
    // Stop the workspace once idle — but only for standalone runs. Workflow
    // steps and delegated children are handled by their owner's completion.
    if (config.STOP_WORKSPACE_AFTER_RUN && run.kind === RunKind.SINGLE && !run.triggerRunId) {
      await stopWorkspaceIfIdle(run.workspaceId);
    }
    if (run.triggerRunId) {
      await completeTriggerFromRun(run.triggerRunId, finalStatus, errorMessage);
    }
    appendLog(runId, `[platform] run finished: ${finalStatus}`);
    await finishRunEvents(runId);
    finishLogs(runId, finalStatus);
    log.info({ status: finalStatus, exitCode }, "run finished");
  }
}

/**
 * Schedules a unit of work under the concurrency model: the tenant slot is
 * acquired BEFORE the global slot so one tenant cannot occupy the whole
 * global queue while waiting on its own limit. A workflow execution passes
 * its entire multi-step body as one unit — it holds exactly one slot.
 */
export function enqueueWork(tenantId: string, label: string, work: () => Promise<void>): void {
  void (async () => {
    // Plan-based concurrency when enforcement is on; global default otherwise.
    const limit = await concurrencyLimitFor(tenantId);
    await acquireTenantSlot(tenantId, limit);
    try {
      await queue.add(work);
    } catch (err) {
      logger.error({ err, tenantId, label }, "queue execution failure");
    } finally {
      releaseTenantSlot(tenantId);
    }
  })();
}

export function enqueueRun(runId: string, tenantId: string, timeoutMs: number): void {
  enqueueWork(tenantId, `run:${runId}`, () => execute(runId, timeoutMs));
}

/**
 * Executes a run immediately on the caller's slot — used by the workflow
 * engine (steps inside one held slot) and by delegation (parent's budget).
 */
export async function executeRunNow(runId: string, timeoutMs: number): Promise<void> {
  await execute(runId, timeoutMs);
}

/** Remaining wall-clock budget of an actively executing run (delegation). */
const runDeadlines = new Map<string, number>();

export function remainingBudgetMs(runId: string): number | null {
  const deadline = runDeadlines.get(runId);
  return deadline === undefined ? null : Math.max(0, deadline - Date.now());
}

/* ---------- Boot reconciliation [P1] ---------- */

export async function reconcile(): Promise<void> {
  const containers = await listPlatformContainers().catch((err) => {
    logger.error({ err }, "reconciliation: cannot list containers");
    return [];
  });
  const byWorkspace = new Map(
    containers.map((c) => [c.Labels["platform.workspaceId"], c] as const)
  );

  const workspaces = await prisma.workspace.findMany({
    where: { status: { in: [WorkspaceStatus.CREATING, WorkspaceStatus.RUNNING, WorkspaceStatus.STOPPED] } },
  });

  for (const ws of workspaces) {
    const live = byWorkspace.get(ws.id);
    let status = ws.status;
    let statusReason = ws.statusReason;

    if (!live) {
      status = WorkspaceStatus.ERROR;
      statusReason = "Container missing after backend restart.";
    } else if (live.State === "running") {
      status = WorkspaceStatus.RUNNING;
      statusReason = null;
    } else {
      status = WorkspaceStatus.STOPPED;
    }

    if (status !== ws.status || (live && live.Id !== ws.containerId)) {
      await prisma.workspace.update({
        where: { id: ws.id },
        data: { status, statusReason, ...(live ? { containerId: live.Id } : {}) },
      });
      logger.info(
        { workspaceId: ws.id, from: ws.status, to: status },
        "reconciled workspace status"
      );
    }
  }

  // In-memory queue died with the previous process: fail interrupted runs.
  const interrupted = await prisma.run.updateMany({
    where: { status: { in: [RunStatus.QUEUED, RunStatus.RUNNING] } },
    data: {
      status: RunStatus.FAILED,
      errorMessage: "Backend restarted during execution.",
      finishedAt: new Date(),
    },
  });
  if (interrupted.count > 0) {
    logger.warn({ count: interrupted.count }, "failed interrupted runs after restart");
  }
}

/* ---------- Idle reaper [P1] ---------- */

async function reapIdleWorkspaces(): Promise<void> {
  const cutoff = new Date(Date.now() - config.IDLE_TIMEOUT_MIN * 60_000);
  const idle = await prisma.workspace.findMany({
    where: {
      status: WorkspaceStatus.RUNNING,
      lastActiveAt: { lt: cutoff },
      runs: { none: { status: RunStatus.RUNNING } },
    },
  });
  for (const ws of idle) {
    try {
      if (ws.containerId) await stopContainer(ws.containerId);
      await prisma.workspace.update({
        where: { id: ws.id },
        data: { status: WorkspaceStatus.STOPPED },
      });
      logger.info({ workspaceId: ws.id, tenantId: ws.tenantId }, "reaped idle workspace");
    } catch (err) {
      logger.warn({ err, workspaceId: ws.id }, "idle reap failed");
    }
  }
}

let reaperTimer: NodeJS.Timeout | null = null;

let retentionTimer: NodeJS.Timeout | null = null;

export async function initRunner(): Promise<void> {
  await reconcile();
  reaperTimer = setInterval(() => void reapIdleWorkspaces(), 5 * 60_000);
  reaperTimer.unref();
  // Nightly event-retention job [P1]
  retentionTimer = setInterval(() => void pruneOldEvents(), 24 * 60 * 60_000);
  retentionTimer.unref();
}

/** Graceful shutdown: stop accepting work, wait ≤ maxWaitMs for active runs. */
export async function shutdownRunner(maxWaitMs = 30_000): Promise<void> {
  queue.pause();
  if (reaperTimer) clearInterval(reaperTimer);
  if (retentionTimer) clearInterval(retentionTimer);
  const deadline = Date.now() + maxWaitMs;
  while (queue.pending > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
  }
  await shutdownEvents();
}
