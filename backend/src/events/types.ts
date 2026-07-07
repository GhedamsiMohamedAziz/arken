import { RunEventType } from "@prisma/client";
import { z } from "zod";

/** Typed payloads per event type — one discriminated union (§2.2). */

export const RunStartedPayload = z.object({
  type: z.literal(RunEventType.RUN_STARTED),
  payload: z.object({
    agentId: z.string(),
    agentType: z.string(),
    model: z.string(),
    kind: z.string(),
    parentRunId: z.string().optional(),
  }),
});

export const RunProgressPayload = z.object({
  type: z.literal(RunEventType.RUN_PROGRESS),
  payload: z.object({ message: z.string() }),
});

export const LlmCallPayload = z.object({
  type: z.literal(RunEventType.LLM_CALL),
  payload: z.object({
    provider: z.string(),
    model: z.string(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  }),
});

export const ToolCallPayload = z.object({
  type: z.literal(RunEventType.TOOL_CALL),
  payload: z.object({
    server: z.string(),
    tool: z.string(),
    argsSummary: z.string(),
    success: z.boolean(),
    durationMs: z.number().int().nonnegative(),
    resultBytes: z.number().int().nonnegative(),
  }),
});

export const FileWritePayload = z.object({
  type: z.literal(RunEventType.FILE_WRITE),
  payload: z.object({
    path: z.string().refine((p) => p.startsWith("/workspace/"), {
      message: "path must resolve under /workspace",
    }),
    bytes: z.number().int().nonnegative(),
  }),
});

export const AgentSwitchPayload = z.object({
  type: z.literal(RunEventType.AGENT_SWITCH),
  payload: z.object({
    fromAgentId: z.string(),
    toAgentId: z.string(),
    childRunId: z.string(),
    depth: z.number().int().nonnegative(),
  }),
});

export const RunCompletedPayload = z.object({
  type: z.literal(RunEventType.RUN_COMPLETED),
  payload: z.object({
    exitCode: z.number().int().nullable(),
    outputChars: z.number().int().nonnegative(),
    totals: z.object({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative(),
    }),
  }),
});

export const RunFailedPayload = z.object({
  type: z.literal(RunEventType.RUN_FAILED),
  payload: z.object({
    reason: z.enum(["TIMEOUT", "ERROR", "CANCELLED"]),
    errorMessage: z.string(),
  }),
});

export const EventUnion = z.discriminatedUnion("type", [
  RunStartedPayload,
  RunProgressPayload,
  LlmCallPayload,
  ToolCallPayload,
  FileWritePayload,
  AgentSwitchPayload,
  RunCompletedPayload,
  RunFailedPayload,
]);

export type TypedEvent = z.infer<typeof EventUnion>;
export type EventPayloadOf<T extends TypedEvent["type"]> = Extract<
  TypedEvent,
  { type: T }
>["payload"];

/** Event types a container is allowed to emit via @@EVENT@@ lines (§2.3). */
export const CONTAINER_ALLOWED_TYPES: ReadonlySet<RunEventType> = new Set([
  RunEventType.RUN_PROGRESS,
  RunEventType.FILE_WRITE,
  RunEventType.TOOL_CALL,
]);

/** Terminal event types that are always awaited and never dropped. */
export const CRITICAL_TYPES: ReadonlySet<RunEventType> = new Set([
  RunEventType.RUN_STARTED,
  RunEventType.RUN_COMPLETED,
  RunEventType.RUN_FAILED,
]);
