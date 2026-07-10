import { randomUUID } from "crypto";
import { DelayedError, Job, Queue, Worker } from "bullmq";
import { RunStatus, WorkflowExecutionStatus, WorkspaceStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import {
  execTask,
  gatewayUrlFor,
  getContainerState,
  killExec,
  listPlatformContainers,
  stopContainer,
} from "../lib/docker";
import { bullConnection, closeRedis, NODE_ID, publisher, subscriber } from "./redis";
import { clampMaxRounds, runtimeLimitsFor } from "./limits";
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

/* ---------- Durable queue (BullMQ) [B1] ----------
 *
 * One Redis-backed queue `runs` carries two job kinds:
 *  - "run"  — a standalone run; payload { runId, tenantId, timeoutMs } with a
 *    deterministic jobId (`run-<runId>` — BullMQ forbids ":" in custom ids)
 *    so reconciliation can look it up.
 *    Fully durable: a QUEUED run whose job is in Redis restarts on its own
 *    after a backend restart.
 *  - "work" — a workflow execution's whole multi-step body (one closure = one
 *    slot, same semantics as before). Closures cannot be serialized, so the
 *    body lives in `pendingWork`; a "work" job that survives a restart lost
 *    its closure and is finalized explicitly (see failOrphanWork).
 *
 * Concurrency: the Worker's `concurrency` is the GLOBAL cap
 * (GLOBAL_MAX_RUNS). The per-tenant cap (plan-based via concurrencyLimitFor,
 * TENANT_MAX_RUNS otherwise) is a Redis counter checked when a job is picked
 * up: no free tenant slot → the job is parked in the delayed set
 * (moveToDelayed + DelayedError) and retried shortly, so one tenant can never
 * occupy the whole global capacity.
 */

const QUEUE_NAME = "runs";
const TENANT_ACTIVE_PREFIX = "arken:tenant-active:";
const TENANT_RETRY_DELAY_MS = 2_000;

type RunsJobData =
  | { kind: "run"; runId: string; tenantId: string; timeoutMs: number; maxRounds?: number }
  | { kind: "work"; label: string; tenantId: string; workId: string };

const JOB_OPTS = {
  attempts: 1,
  removeOnComplete: { count: 1_000 },
  removeOnFail: { count: 1_000 },
} as const;

/** Deterministic job id for a standalone run (no ":" — BullMQ forbids it). */
const runJobId = (runId: string) => `run-${runId}`;

let runsQueue: Queue<RunsJobData> | null = null;
let runsWorker: Worker<RunsJobData> | null = null;

function queue(): Queue<RunsJobData> {
  if (!runsQueue) {
    runsQueue = new Queue<RunsJobData>(QUEUE_NAME, { connection: bullConnection() });
  }
  return runsQueue;
}

/** In-process bodies of "work" jobs — keyed by workId, consumed exactly once. */
const pendingWork = new Map<string, () => Promise<void>>();

async function acquireTenantSlot(tenantId: string): Promise<boolean> {
  const limit = await concurrencyLimitFor(tenantId);
  const active = await bullConnection().incr(TENANT_ACTIVE_PREFIX + tenantId);
  if (active > limit) {
    await bullConnection().decr(TENANT_ACTIVE_PREFIX + tenantId);
    return false;
  }
  return true;
}

// Decrement-and-maybe-delete as ONE atomic step. A plain decr-then-del leaks a
// concurrent acquire's incr if it interleaves between the two commands, letting
// a tenant briefly run limit+1. The Lua body runs atomically on the Redis side,
// so no acquire can slip in between the decrement and the cleanup delete.
const RELEASE_SLOT_LUA = `
local v = redis.call('decr', KEYS[1])
if v <= 0 then redis.call('del', KEYS[1]) end
return v
`;

async function releaseTenantSlot(tenantId: string): Promise<void> {
  await bullConnection().eval(RELEASE_SLOT_LUA, 1, TENANT_ACTIVE_PREFIX + tenantId);
}

/** Slot counters are this process's live state: a crash leaks them, so they
 *  are reset at boot (single-node worker; revisit for multi-node workers). */
async function clearTenantSlots(): Promise<void> {
  const conn = bullConnection();
  let cursor = "0";
  do {
    const [next, keys] = await conn.scan(
      cursor,
      "MATCH",
      `${TENANT_ACTIVE_PREFIX}*`,
      "COUNT",
      100
    );
    cursor = next;
    if (keys.length > 0) await conn.del(...keys);
  } while (cursor !== "0");
}

/** A "work" job that outlived its process (restart) has no closure left. Its
 *  only producer is the workflow engine — finalize the execution PROPERLY
 *  instead of leaving it RUNNING forever. Its child runs were already
 *  finalized by reconcile() at boot. */
async function failOrphanWork(label: string): Promise<void> {
  const prefix = "workflow-execution:";
  if (!label.startsWith(prefix)) {
    logger.warn({ label }, "orphaned work job after restart (no recovery handler)");
    return;
  }
  const executionId = label.slice(prefix.length);
  const res = await prisma.workflowExecution.updateMany({
    where: {
      id: executionId,
      status: { in: [WorkflowExecutionStatus.PENDING, WorkflowExecutionStatus.RUNNING] },
    },
    data: {
      status: WorkflowExecutionStatus.FAILED,
      errorMessage: "Workflow execution interrupted by backend restart.",
      finishedAt: new Date(),
    },
  });
  if (res.count > 0) {
    logger.warn({ executionId }, "failed workflow execution interrupted by restart");
  }
}

async function processJob(job: Job<RunsJobData>, token?: string): Promise<void> {
  const { tenantId } = job.data;
  if (!(await acquireTenantSlot(tenantId))) {
    // Tenant at its concurrency cap — park the job and retry shortly.
    await job.moveToDelayed(Date.now() + TENANT_RETRY_DELAY_MS, token);
    throw new DelayedError();
  }
  try {
    if (job.data.kind === "run") {
      await execute(job.data.runId, job.data.timeoutMs, job.data.maxRounds);
    } else {
      const work = pendingWork.get(job.data.workId);
      if (work) {
        pendingWork.delete(job.data.workId);
        await work();
      } else {
        await failOrphanWork(job.data.label);
      }
    }
  } finally {
    await releaseTenantSlot(tenantId);
  }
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
    // Best effort: drop the persisted job too (the worker would skip it anyway
    // — execute() re-checks the status when the job is picked up).
    await queue()
      .remove(runJobId(runId))
      .catch((err) => logger.debug({ err, runId }, "queued job removal failed"));
    finishLogs(runId, RunStatus.CANCELLED);
    // execute() never runs for a job cancelled while QUEUED, so its finally-block
    // cleanup won't fire — drop the flag here to avoid leaking the Set entry.
    cancelRequested.delete(runId);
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

async function execute(runId: string, timeoutMs: number, maxRoundsOverride?: number): Promise<void> {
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
    // Plan-based runtime limits (B4) — run-task reads them from the task JSON
    // instead of its hardcoded MAX_ROUNDS / COMMAND_TIMEOUT_MS constants.
    const limits = await runtimeLimitsFor(run.tenantId);
    // Task-scoped budget: a per-run override can only TIGHTEN the plan cap.
    const effectiveMaxRounds = clampMaxRounds(limits.maxRounds, maxRoundsOverride);
    const task = JSON.stringify({
      runId,
      agent: {
        type: run.agent.type.toLowerCase(),
        systemPrompt: composedPrompt,
        model: run.agent.model,
      },
      task: run.input,
      timeoutMs,
      limits: {
        maxRounds: effectiveMaxRounds,
        commandTimeoutMs: limits.commandTimeoutMs,
      },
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
 * Schedules a unit of work under the concurrency model (global cap + per-
 * tenant limiter, both enforced by the worker). A workflow execution passes
 * its entire multi-step body as one unit — it holds exactly one slot. The
 * closure itself is process-local; if the process dies before it runs, the
 * surviving job is finalized by failOrphanWork.
 */
export function enqueueWork(tenantId: string, label: string, work: () => Promise<void>): void {
  const workId = randomUUID();
  pendingWork.set(workId, work);
  queue()
    .add(label, { kind: "work", label, tenantId, workId }, JOB_OPTS)
    .catch((err) => {
      pendingWork.delete(workId);
      logger.error({ err, tenantId, label }, "failed to enqueue work");
    });
}

/**
 * Persists the run's job to the durable queue. Throws if the enqueue fails
 * (e.g. Redis unreachable) so callers can fail the run CLOSED instead of
 * leaving a QUEUED row that never executes and only clears at the next boot.
 */
export async function enqueueRun(
  runId: string,
  tenantId: string,
  timeoutMs: number,
  maxRounds?: number
): Promise<void> {
  try {
    await queue().add(
      `run:${runId}`,
      { kind: "run", runId, tenantId, timeoutMs, maxRounds },
      { ...JOB_OPTS, jobId: runJobId(runId) }
    );
  } catch (err) {
    logger.error({ err, tenantId, runId }, "failed to enqueue run");
    throw err;
  }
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
      // A STOPPED workspace legitimately has no container (stopping removes it),
      // so a missing container is only an error for one we expected to be up.
      if (ws.status === WorkspaceStatus.STOPPED) {
        status = WorkspaceStatus.STOPPED;
        statusReason = null;
      } else {
        status = WorkspaceStatus.ERROR;
        statusReason = "Container missing after backend restart.";
      }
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

  // The queue is durable now — only truly interrupted runs are finalized:
  //  - QUEUED with a persisted BullMQ job → left alone, the worker restarts it
  //    on its own.
  //  - QUEUED without a job (workflow step / delegated child whose parent
  //    closure died, or a lost enqueue) → RUN_FAILED, explicit reason.
  //  - RUNNING → the exec's output stream died with the previous process and
  //    Docker offers no re-attach for exec instances (the exec id + stream are
  //    not recoverable), so a still-running run-task is an orphan: kill it and
  //    fail the run PROPERLY with an explicit RUN_FAILED event (no more
  //    silent hard-fail).
  const active = await prisma.run.findMany({
    where: { status: { in: [RunStatus.QUEUED, RunStatus.RUNNING] } },
    include: { workspace: { select: { containerId: true } } },
  });

  for (const run of active) {
    if (run.status === RunStatus.QUEUED) {
      // Distinguish "job is genuinely gone" from "Redis errored transiently".
      // Boot is exactly when Redis is flakiest; failing a QUEUED run on a
      // lookup error would drop a still-durable job (the worker would later
      // dequeue it and execute() would early-return on the now-FAILED status).
      // On error, leave the run QUEUED for a later pass rather than lose it.
      let job;
      try {
        job = await queue().getJob(runJobId(run.id));
      } catch (err) {
        logger.warn(
          { err, runId: run.id },
          "reconciliation: getJob failed (Redis?) — leaving QUEUED run untouched"
        );
        continue;
      }
      if (job) {
        logger.info({ runId: run.id }, "reconciliation: queued run has a persisted job — kept");
        continue;
      }
    }

    if (run.status === RunStatus.RUNNING && run.workspace?.containerId) {
      const state = await getContainerState(run.workspace.containerId).catch(() => null);
      if (state?.running) {
        await killExec(run.workspace.containerId, run.id).catch((err) =>
          logger.warn({ err, runId: run.id }, "reconciliation: orphan exec kill failed")
        );
      }
    }

    const errorMessage =
      run.status === RunStatus.RUNNING
        ? "Run interrupted by backend restart."
        : "Queued run lost by backend restart (no persisted job).";

    try {
      await emit({
        tenantId: run.tenantId,
        workspaceId: run.workspaceId,
        runId: run.id,
        type: RunEventType.RUN_FAILED,
        payload: { reason: "INTERRUPTED", errorMessage },
      });
    } catch (err) {
      logger.error({ err, runId: run.id }, "reconciliation: RUN_FAILED emit failed");
    }
    await prisma.run
      .update({
        where: { id: run.id },
        data: {
          status: RunStatus.FAILED,
          errorMessage,
          finishedAt: new Date(),
          runTokenHash: null,
        },
      })
      .catch((err) => logger.error({ err, runId: run.id }, "reconciliation: run update failed"));
    if (run.triggerRunId) {
      await completeTriggerFromRun(run.triggerRunId, RunStatus.FAILED, errorMessage).catch(
        (err) => logger.warn({ err, runId: run.id }, "reconciliation: trigger completion failed")
      );
    }
    await finishRunEvents(run.id);
    finishLogs(run.id, RunStatus.FAILED);
    logger.warn({ runId: run.id, from: run.status }, "reconciled interrupted run");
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
  // Order matters: slot counters + interrupted runs are reconciled BEFORE the
  // worker starts pulling persisted jobs.
  await clearTenantSlots().catch((err) => logger.warn({ err }, "tenant slot reset failed"));
  await reconcile();

  runsWorker = new Worker<RunsJobData>(QUEUE_NAME, processJob, {
    connection: bullConnection(),
    concurrency: config.GLOBAL_MAX_RUNS,
  });
  runsWorker.on("failed", (job, err) => {
    if (err instanceof DelayedError) return; // tenant limiter parked the job
    logger.error({ err, jobId: job?.id, label: job?.name }, "runs queue job failed");
  });
  runsWorker.on("error", (err) => logger.warn({ err: err.message }, "runs worker error"));

  reaperTimer = setInterval(() => void reapIdleWorkspaces(), 5 * 60_000);
  reaperTimer.unref();
  // Nightly event-retention job [P1]
  retentionTimer = setInterval(() => void pruneOldEvents(), 24 * 60 * 60_000);
  retentionTimer.unref();
}

/** Graceful shutdown: stop accepting work, wait ≤ maxWaitMs for active runs.
 *  Anything still active after the deadline stays in Redis as a stalled job /
 *  RUNNING run and is finalized by reconcile() at next boot. */
export async function shutdownRunner(maxWaitMs = 30_000): Promise<void> {
  if (reaperTimer) clearInterval(reaperTimer);
  if (retentionTimer) clearInterval(retentionTimer);
  const worker = runsWorker;
  runsWorker = null;
  if (worker) {
    await Promise.race([
      worker.close(), // graceful: waits for active jobs
      new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
    ]);
    await worker.close(true).catch(() => undefined);
  }
  await runsQueue?.close().catch(() => undefined);
  runsQueue = null;
  await shutdownEvents();
  await closeRedis();
}
