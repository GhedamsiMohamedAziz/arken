import { randomBytes } from "crypto";
import { RunEventType } from "@prisma/client";
import { prisma } from "../prisma";
import { notFound } from "../middleware/error";
import { getRunTrace, type TraceNode } from "../trace/trace.service";

const EVENTS_LIMIT = 2000;

/** Mint (idempotently) an unguessable public replay token for a run. */
export async function mintShareToken(tenantId: string, runId: string): Promise<string> {
  const run = await prisma.run.findFirst({ where: { id: runId, tenantId }, select: { id: true, shareToken: true } });
  if (!run) throw notFound();
  if (run.shareToken) return run.shareToken;
  // 24 random bytes → 32-char url-safe token; retried on the (astronomically
  // unlikely) unique-collision.
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = randomBytes(24).toString("base64url");
    try {
      await prisma.run.update({ where: { id: run.id }, data: { shareToken: token } });
      return token;
    } catch {
      // unique collision — try another token
    }
  }
  throw new Error("Could not mint a share token.");
}

/** Revoke a run's public replay link. */
export async function revokeShareToken(tenantId: string, runId: string): Promise<void> {
  const run = await prisma.run.findFirst({ where: { id: runId, tenantId }, select: { id: true } });
  if (!run) throw notFound();
  await prisma.run.updateMany({ where: { id: run.id, tenantId }, data: { shareToken: null } });
}

/** The current token for a run (null if unshared). */
export async function getShareToken(tenantId: string, runId: string): Promise<string | null> {
  const run = await prisma.run.findFirst({ where: { id: runId, tenantId }, select: { shareToken: true } });
  if (!run) throw notFound();
  return run.shareToken;
}

/**
 * Per-event-type allowlist. Only these payload fields survive into a public
 * replay — everything else (raw args, file paths, error stacks, ids) is dropped
 * so a shared link can never leak tenant internals or secrets.
 */
function scrubPayload(type: RunEventType, payload: unknown): Record<string, unknown> {
  const p = (payload ?? {}) as Record<string, unknown>;
  switch (type) {
    case "RUN_STARTED":
      return { agentType: p.agentType, model: p.model, kind: p.kind };
    case "RUN_PROGRESS":
      return { message: p.message };
    case "LLM_CALL":
      return {
        provider: p.provider,
        model: p.model,
        durationMs: p.durationMs,
        inputTokens: p.inputTokens,
        outputTokens: p.outputTokens,
        costUsd: p.costUsd,
      };
    case "TOOL_CALL":
      return { server: p.server, tool: p.tool, success: p.success, durationMs: p.durationMs };
    case "FILE_WRITE":
      // basename only — never the full internal path.
      return { path: String(p.path ?? "").split("/").pop(), bytes: p.bytes };
    case "AGENT_SWITCH":
      return { childRunId: String(p.childRunId ?? "").slice(0, 8), depth: p.depth };
    case "RUN_COMPLETED":
      return { exitCode: p.exitCode };
    case "RUN_FAILED":
      // reason only — the raw errorMessage may carry stack traces / paths.
      return { reason: p.reason };
    default:
      return {};
  }
}

export interface PublicReplay {
  run: {
    agentName: string;
    agentType: string;
    kind: string;
    status: string;
    depth: number;
    stepOrder: number | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  };
  events: Array<{ seq: number; type: RunEventType; payload: Record<string, unknown>; createdAt: string }>;
  children: PublicReplay[];
  costs: TraceNode["costs"];
}

/** Scrub a full trace node into its public-safe shape (recursively). */
function toPublic(node: TraceNode): PublicReplay {
  return {
    run: {
      agentName: node.run.agentName,
      agentType: node.run.agentType,
      kind: node.run.kind,
      status: node.run.status,
      depth: node.run.depth,
      stepOrder: node.run.stepOrder,
      createdAt: node.run.createdAt,
      startedAt: node.run.startedAt,
      finishedAt: node.run.finishedAt,
    },
    events: node.events.map((e) => ({
      seq: e.seq,
      type: e.type,
      payload: scrubPayload(e.type, e.payload),
      createdAt: e.createdAt,
    })),
    children: node.children.map(toPublic),
    costs: node.costs,
  };
}

/**
 * Public, auth-free replay lookup: the token IS the authorization. Returns the
 * scrubbed trace, or throws 404 for an unknown/revoked token.
 */
export async function getPublicReplay(token: string): Promise<PublicReplay> {
  const run = await prisma.run.findUnique({
    where: { shareToken: token },
    select: { id: true, tenantId: true },
  });
  if (!run) throw notFound();
  const trace = await getRunTrace(run.tenantId, run.id, EVENTS_LIMIT);
  return toPublic(trace);
}
