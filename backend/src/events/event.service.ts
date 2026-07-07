import { Prisma, RunEventType } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { notFound } from "../middleware/error";
import { publish } from "./event.bus";
import { CRITICAL_TYPES } from "./types";

export interface EmitInput {
  tenantId: string;
  workspaceId: string;
  runId: string;
  type: RunEventType;
  payload: Record<string, unknown>;
}

interface PendingRow {
  tenantId: string;
  workspaceId: string;
  runId: string;
  seq: number;
  type: RunEventType;
  payload: Prisma.InputJsonValue;
  createdAt: Date;
}

/* ---------- Redaction (§2.1) ---------- */

const SECRET_KEY_RE = /token|secret|authorization|password|apikey/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = SECRET_KEY_RE.test(key) && typeof v === "string" ? "[REDACTED]" : redact(v, depth + 1);
  }
  return out;
}

function capPayload(payload: Record<string, unknown>): Prisma.InputJsonValue {
  const redacted = redact(payload) as Record<string, unknown>;
  const maxBytes = config.EVENT_PAYLOAD_MAX_KB * 1024;
  const json = JSON.stringify(redacted);
  if (json.length <= maxBytes) return redacted as Prisma.InputJsonValue;

  // Truncate the largest string fields until it fits.
  const truncated: Record<string, unknown> = { ...redacted, truncated: true };
  for (const [key, v] of Object.entries(truncated)) {
    if (typeof v === "string" && v.length > 512) {
      truncated[key] = v.slice(0, 512) + "…";
    }
  }
  const retry = JSON.stringify(truncated);
  return (
    retry.length <= maxBytes
      ? truncated
      : { truncated: true, note: "payload exceeded limit" }
  ) as Prisma.InputJsonValue;
}

/* ---------- Per-run sequence counters ---------- */

const counters = new Map<string, number>();
const eventCounts = new Map<string, number>();
const truncationNotified = new Set<string>();

async function nextSeq(runId: string): Promise<number> {
  let current = counters.get(runId);
  if (current === undefined) {
    const max = await prisma.runEvent.aggregate({
      where: { runId },
      _max: { seq: true },
    });
    current = max._max.seq ?? 0;
  }
  const next = current + 1;
  counters.set(runId, next);
  return next;
}

/* ---------- Buffered writer (flush every 250 ms or 50 events) ---------- */

let buffer: PendingRow[] = [];
let flushTimer: NodeJS.Timeout | null = null;

async function flushBuffer(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (buffer.length === 0) return;
  const rows = buffer;
  buffer = [];
  try {
    await prisma.runEvent.createMany({ data: rows, skipDuplicates: true });
  } catch (err) {
    logger.error({ err, count: rows.length }, "event buffer flush failed");
  }
}

function scheduleFlush(): void {
  if (buffer.length >= 50) {
    void flushBuffer();
    return;
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => void flushBuffer(), 250);
    flushTimer.unref();
  }
}

/* ---------- The single write path ---------- */

/**
 * EventService.emit — the ONLY way an event is persisted (§2.1).
 * Critical events (RUN_STARTED/COMPLETED/FAILED) are awaited; everything else
 * goes through the buffered writer so event writes never block execution.
 */
export async function emit(input: EmitInput): Promise<void> {
  // Per-run cap: beyond the limit drop RUN_PROGRESS first, with one notice.
  const count = (eventCounts.get(input.runId) ?? 0) + 1;
  eventCounts.set(input.runId, count);
  if (count > config.MAX_EVENTS_PER_RUN && !CRITICAL_TYPES.has(input.type)) {
    if (!truncationNotified.has(input.runId)) {
      truncationNotified.add(input.runId);
      await emitRow(input.tenantId, input.workspaceId, input.runId, RunEventType.RUN_PROGRESS, {
        message: `Event limit (${config.MAX_EVENTS_PER_RUN}) reached — further non-critical events are dropped.`,
      }, false);
    }
    if (input.type === RunEventType.RUN_PROGRESS) return;
    if (count > config.MAX_EVENTS_PER_RUN * 2) return; // hard stop for all non-critical
  }

  await emitRow(
    input.tenantId,
    input.workspaceId,
    input.runId,
    input.type,
    input.payload,
    CRITICAL_TYPES.has(input.type)
  );
}

async function emitRow(
  tenantId: string,
  workspaceId: string,
  runId: string,
  type: RunEventType,
  payload: Record<string, unknown>,
  awaited: boolean
): Promise<void> {
  const seq = await nextSeq(runId);
  const capped = capPayload(payload);
  const createdAt = new Date();

  const row: PendingRow = { tenantId, workspaceId, runId, seq, type, payload: capped, createdAt };

  if (awaited) {
    await flushBuffer(); // keep global ordering: buffered rows land first
    await prisma.runEvent.create({ data: row }).catch((err) => {
      logger.error({ err, runId, type }, "critical event persist failed");
    });
  } else {
    buffer.push(row);
    scheduleFlush();
  }

  publish({ runId, seq, type, payload: capped, createdAt: createdAt.toISOString() });
}

/** Called by the runner when a run reaches a terminal state. */
export async function finishRunEvents(runId: string): Promise<void> {
  await flushBuffer();
  counters.delete(runId);
  eventCounts.delete(runId);
  truncationNotified.delete(runId);
}

/** Graceful-shutdown hook. */
export async function shutdownEvents(): Promise<void> {
  await flushBuffer();
}

/* ---------- Reads (tenant-scoped) ---------- */

export interface PublicEvent {
  seq: number;
  type: RunEventType;
  payload: unknown;
  createdAt: string;
}

async function assertRunTenant(tenantId: string, runId: string): Promise<void> {
  const run = await prisma.run.findFirst({
    where: { id: runId, tenantId },
    select: { id: true },
  });
  if (!run) throw notFound();
}

export async function listRunEvents(
  tenantId: string,
  runId: string,
  opts: { afterSeq?: number; limit: number }
): Promise<{ events: PublicEvent[]; nextAfterSeq: number | null }> {
  await assertRunTenant(tenantId, runId);
  await flushBuffer(); // reads see everything emitted so far
  const rows = await prisma.runEvent.findMany({
    where: { runId, ...(opts.afterSeq !== undefined ? { seq: { gt: opts.afterSeq } } : {}) },
    orderBy: { seq: "asc" },
    take: opts.limit,
  });
  return {
    events: rows.map((r) => ({
      seq: r.seq,
      type: r.type,
      payload: r.payload,
      createdAt: r.createdAt.toISOString(),
    })),
    nextAfterSeq: rows.length === opts.limit ? rows[rows.length - 1].seq : null,
  };
}

/** Last N events in ascending order (SSE first-connect replay). */
export async function lastRunEvents(
  tenantId: string,
  runId: string,
  count: number
): Promise<PublicEvent[]> {
  await assertRunTenant(tenantId, runId);
  await flushBuffer();
  const rows = await prisma.runEvent.findMany({
    where: { runId },
    orderBy: { seq: "desc" },
    take: count,
  });
  return rows.reverse().map((r) => ({
    seq: r.seq,
    type: r.type,
    payload: r.payload,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Nightly retention job [P1]: prune old non-critical events. */
export async function pruneOldEvents(): Promise<number> {
  const cutoff = new Date(Date.now() - config.EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const result = await prisma.runEvent.deleteMany({
    where: {
      createdAt: { lt: cutoff },
      type: {
        notIn: [RunEventType.RUN_STARTED, RunEventType.RUN_COMPLETED, RunEventType.RUN_FAILED],
      },
    },
  });
  if (result.count > 0) {
    logger.info({ count: result.count }, "event retention: pruned old events");
  }
  return result.count;
}
