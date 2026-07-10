import { prisma } from "../prisma";
import { bullConnection } from "../queue/redis";

/**
 * Liveness/readiness report for load balancers, k8s probes, and monitoring.
 * Checks the critical dependencies (Postgres, Redis) with a short timeout so a
 * hung dependency can't hang the probe. Overall status is "degraded" (503) if
 * any check fails, "ok" (200) otherwise.
 */

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p.finally(() => clearTimeout(timer)), timeout]);
}

async function checkDatabase(): Promise<boolean> {
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1`, 2000);
    return true;
  } catch {
    return false;
  }
}

async function checkRedis(): Promise<boolean> {
  try {
    const pong = await withTimeout(bullConnection().ping(), 2000);
    return pong === "PONG";
  } catch {
    return false;
  }
}

export interface HealthReport {
  status: "ok" | "degraded";
  checks: { database: "up" | "down"; redis: "up" | "down" };
  uptimeSeconds: number;
}

export async function healthReport(): Promise<HealthReport> {
  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
  return {
    status: database && redis ? "ok" : "degraded",
    checks: { database: database ? "up" : "down", redis: redis ? "up" : "down" },
    uptimeSeconds: Math.round(process.uptime()),
  };
}
