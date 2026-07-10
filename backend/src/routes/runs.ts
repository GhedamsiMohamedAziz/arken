import { Router, Response } from "express";
import { RunStatus, Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateQuery } from "../middleware/error";
import { cancelRun, getRun, listRuns } from "../services/run.service";
import { getShareToken, mintShareToken, revokeShareToken } from "../services/share.service";
import { subscribeRunLogs } from "../queue/runner";
import { lastRunEvents, listRunEvents, type PublicEvent } from "../events/event.service";
import { subscribe as subscribeEvents, type BusEvent } from "../events/event.bus";

export const runsRouter = Router();

runsRouter.use(requireAuth);

const ListQuerySchema = z.object({
  workspaceId: z.string().optional(),
  status: z.enum(RunStatus).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

runsRouter.get("/", validateQuery(ListQuerySchema), async (req: AuthedRequest, res: Response) => {
  const query = res.locals.query as z.infer<typeof ListQuerySchema>;
  res.json(await listRuns(req.auth!.tenantId, query));
});

runsRouter.get("/:id", async (req: AuthedRequest, res: Response) => {
  res.json({ run: await getRun(req.auth!.tenantId, String(req.params.id)) });
});

runsRouter.post("/:id/cancel", async (req: AuthedRequest, res: Response) => {
  res.json({ run: await cancelRun(req.auth!.tenantId, String(req.params.id)) });
});

/* ---------- Public replay share link (D2) ---------- */

// Any member can see WHETHER a run is shared, but only ADMIN+ (who can
// mint/revoke) may read the raw token — it's an unauthenticated capability.
runsRouter.get("/:id/share", async (req: AuthedRequest, res: Response) => {
  const token = await getShareToken(req.auth!.tenantId, String(req.params.id));
  const isAdmin = req.auth!.role === Role.ADMIN || req.auth!.role === Role.OWNER;
  res.json({ shared: !!token, token: isAdmin ? token : undefined });
});

// Minting / revoking a public link is an ADMIN+ action.
runsRouter.post("/:id/share", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  const token = await mintShareToken(req.auth!.tenantId, String(req.params.id));
  res.status(201).json({ token });
});

runsRouter.delete("/:id/share", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  await revokeShareToken(req.auth!.tenantId, String(req.params.id));
  res.json({ message: "Share link revoked." });
});

/* ---------- Structured events (§2.4) ---------- */

const EventsQuerySchema = z.object({
  afterSeq: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

runsRouter.get(
  "/:id/events",
  validateQuery(EventsQuerySchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof EventsQuerySchema>;
    res.json(await listRunEvents(req.auth!.tenantId, String(req.params.id), query));
  }
);

const TERMINAL_STATUSES = new Set<RunStatus>([
  RunStatus.SUCCEEDED,
  RunStatus.FAILED,
  RunStatus.TIMEOUT,
  RunStatus.CANCELLED,
]);

/**
 * SSE stream of structured events. Message `id` = seq; honors the
 * `Last-Event-ID` header for gapless replay after reconnect; on first connect
 * replays the last 200 events, then goes live.
 */
runsRouter.get("/:id/events/stream", async (req: AuthedRequest, res: Response) => {
  const runId = String(req.params.id);
  const run = await getRun(req.auth!.tenantId, runId); // 404 cross-tenant

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  let sentUpTo = 0;
  const send = (evt: { seq: number; type: string; payload: unknown; createdAt: string }) => {
    if (evt.seq <= sentUpTo) return;
    sentUpTo = evt.seq;
    res.write(
      `id: ${evt.seq}\nevent: run-event\ndata: ${JSON.stringify({
        seq: evt.seq,
        type: evt.type,
        payload: evt.payload,
        createdAt: evt.createdAt,
      })}\n\n`
    );
  };

  // Subscribe BEFORE the replay query and buffer live events → no gap.
  let live = false;
  const pending: BusEvent[] = [];
  const unsubscribe = subscribeEvents(runId, (evt) => {
    if (live) send(evt);
    else pending.push(evt);
  });

  try {
    const lastIdHeader = req.headers["last-event-id"];
    const lastEventId = Number(
      Array.isArray(lastIdHeader) ? lastIdHeader[0] : (lastIdHeader ?? "")
    );

    let replay: PublicEvent[];
    if (Number.isFinite(lastEventId) && lastEventId > 0) {
      const page = await listRunEvents(req.auth!.tenantId, runId, {
        afterSeq: lastEventId,
        limit: 1000,
      });
      replay = page.events;
      sentUpTo = lastEventId;
    } else {
      replay = await lastRunEvents(req.auth!.tenantId, runId, 200);
    }
    for (const evt of replay) send(evt);
    for (const evt of pending) send(evt);
    live = true;
  } catch {
    unsubscribe();
    res.end();
    return;
  }

  // Terminal run with the replay fully delivered → nothing more will come.
  if (TERMINAL_STATUSES.has(run.status)) {
    unsubscribe();
    res.write(`event: end\ndata: {"status":"${run.status}"}\n\n`);
    res.end();
    return;
  }

  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/**
 * SSE stream of run logs [P1]. Replays the last 100 lines on connect,
 * then streams live lines and a terminal status event.
 */
runsRouter.get("/:id/stream", async (req: AuthedRequest, res: Response) => {
  const run = await getRun(req.auth!.tenantId, String(req.params.id)); // 404 cross-tenant

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const terminal = ["SUCCEEDED", "FAILED", "TIMEOUT", "CANCELLED"].includes(run.status);

  const unsubscribe = subscribeRunLogs(run.id, (evt) => {
    if (evt.type === "log") {
      send("log", { line: evt.line });
    } else {
      send("status", { status: evt.status });
      res.end();
    }
  });

  // Already finished and channel drained → emit status right away.
  if (terminal) {
    send("status", { status: run.status });
    unsubscribe();
    res.end();
    return;
  }

  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});
