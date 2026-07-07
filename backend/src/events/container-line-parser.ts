import { RunEventType } from "@prisma/client";
import { logger } from "../logger";
import { emit } from "./event.service";
import { CONTAINER_ALLOWED_TYPES, EventUnion } from "./types";

export const EVENT_LINE_PREFIX = "@@EVENT@@";

export interface RunContext {
  tenantId: string;
  workspaceId: string;
  runId: string;
}

/**
 * Parses one stderr line from the container (§2.3).
 * Returns true when the line was an event line (consumed), false when it is a
 * plain log line (Phase 1 behavior unchanged).
 *
 * Security: tenant/workspace/run identifiers are FORCED from server-side
 * context; the container's event type must be on the allowlist; payloads are
 * validated against the Zod union before entering the single write path.
 */
export function handleContainerLine(ctx: RunContext, line: string): boolean {
  if (!line.startsWith(EVENT_LINE_PREFIX)) return false;

  const raw = line.slice(EVENT_LINE_PREFIX.length).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logger.warn({ runId: ctx.runId }, "container event line: invalid JSON — dropped");
    return true;
  }

  const validated = EventUnion.safeParse(parsed);
  if (!validated.success) {
    logger.warn(
      { runId: ctx.runId, issues: validated.error.issues.slice(0, 3) },
      "container event line: schema mismatch — dropped"
    );
    return true;
  }

  const type = validated.data.type as RunEventType;
  if (!CONTAINER_ALLOWED_TYPES.has(type)) {
    logger.warn(
      { runId: ctx.runId, type },
      "container event line: host-only type rejected"
    );
    return true;
  }

  void emit({
    tenantId: ctx.tenantId,
    workspaceId: ctx.workspaceId,
    runId: ctx.runId,
    type,
    payload: validated.data.payload as Record<string, unknown>,
  });
  return true;
}
