import { randomUUID } from "crypto";
import IORedis, { Redis } from "ioredis";
import { config } from "../config";
import { logger } from "../logger";

/**
 * Shared Redis connections for the durable run queue (BullMQ) and the
 * run-log pub/sub (SSE fan-out across nodes).
 *
 * Three lazily created connections:
 *  - `bullConnection` — BullMQ queue/worker (maxRetriesPerRequest: null, a
 *    BullMQ requirement so blocking commands survive reconnects).
 *  - `publisher`      — plain connection for PUBLISH.
 *  - `subscriber`     — dedicated connection in subscriber mode (a Redis
 *    connection that SUBSCRIBEs cannot issue other commands).
 */

/** Identifies this backend process on the log pub/sub so a node can ignore
 *  its own messages (they were already delivered via the in-memory bus). */
export const NODE_ID = randomUUID();

function createConnection(label: string, opts: Record<string, unknown> = {}): Redis {
  const conn = new IORedis(config.REDIS_URL, {
    // Never give up: the queue must ride out Redis restarts.
    retryStrategy: (times) => Math.min(times * 500, 5_000),
    enableOfflineQueue: true,
    ...opts,
  });
  conn.on("error", (err) => {
    logger.warn({ err: err.message, label }, "redis connection error");
  });
  conn.on("ready", () => {
    logger.info({ label }, "redis connection ready");
  });
  return conn;
}

let bull: Redis | null = null;
let pub: Redis | null = null;
let sub: Redis | null = null;

export function bullConnection(): Redis {
  if (!bull) bull = createConnection("bullmq", { maxRetriesPerRequest: null });
  return bull;
}

export function publisher(): Redis {
  if (!pub) pub = createConnection("publisher");
  return pub;
}

export function subscriber(): Redis {
  if (!sub) sub = createConnection("subscriber");
  return sub;
}

export async function closeRedis(): Promise<void> {
  const conns = [bull, pub, sub].filter((c): c is Redis => c !== null);
  bull = pub = sub = null;
  await Promise.allSettled(conns.map((c) => c.quit()));
}
