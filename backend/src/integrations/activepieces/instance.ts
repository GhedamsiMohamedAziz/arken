import { createServer } from "net";
import { createHmac } from "crypto";
import type { TenantActivepieces } from "@prisma/client";
import { ApInstanceStatus } from "@prisma/client";
import { docker } from "../../lib/docker";
import { config } from "../../config";
import { logger } from "../../logger";
import { prisma } from "../../prisma";
import { HttpError } from "../../middleware/error";

/**
 * Per-tenant Activepieces container orchestration (dockerode). Modeled on
 * src/lib/docker.ts but self-contained: it never touches the workspace-runtime
 * containers or the standalone AP on :8091, and it re-implements the small
 * `ensureImage`/name helpers locally instead of importing private ones.
 *
 * One tenant → one volume `arken-ap-<tenantId>` + one container
 * `arken-ap-<tenantId>` publishing AP's port 80 on an allocated host port in
 * ACTIVEPIECES_PORT_RANGE. The backend (on the host) reaches it at
 * http://localhost:<hostPort>.
 */

export const AP_HEALTH_TIMEOUT_MS = 150_000;
const AP_HEALTH_INTERVAL_MS = 3_000;
const AP_HEALTH_PROBE_TIMEOUT_MS = 5_000;

/**
 * Deterministic per-tenant secret for an AP instance's crypto env, keyed by
 * Arken's own JWT secret so it is not derivable from the tenantId alone and
 * stays stable across restarts (the persisted volume must remain decryptable).
 */
const apSecret = (tenantId: string, purpose: "enc" | "jwt") =>
  createHmac("sha256", config.JWT_SECRET).update(`ap-${purpose}:${tenantId}`).digest("hex");

export const apContainerName = (tenantId: string) => `arken-ap-${tenantId}`;
export const apVolumeName = (tenantId: string) => `arken-ap-${tenantId}`;
export const apBaseUrl = (hostPort: number) => `http://localhost:${hostPort}`;

export interface TenantInstance {
  baseUrl: string;
  hostPort: number;
  row: TenantActivepieces;
}

function isStatus(err: unknown, ...codes: number[]): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "statusCode" in err &&
    codes.includes((err as { statusCode: number }).statusCode)
  );
}

/* ---------- image + container helpers (local copies of docker.ts patterns) --- */

async function ensureImage(image: string): Promise<void> {
  const images = await docker.listImages({ filters: { reference: [image] } });
  if (images.length > 0) return;
  logger.info({ image }, "pulling activepieces image");
  await new Promise<void>((resolve, reject) => {
    docker.pull(image, (err: Error | null, stream: NodeJS.ReadableStream) => {
      if (err) return reject(err);
      docker.modem.followProgress(stream, (doneErr: Error | null) =>
        doneErr ? reject(doneErr) : resolve()
      );
    });
  });
}

async function containerIdByName(name: string): Promise<string | null> {
  const list = await docker.listContainers({ all: true, filters: { name: [name] } });
  const match = list.find((c) => c.Names.some((n) => n === `/${name}`));
  return match ? match.Id : null;
}

async function startContainer(containerId: string): Promise<void> {
  try {
    await docker.getContainer(containerId).start();
  } catch (err) {
    if (!isStatus(err, 304)) throw err; // 304 = already started
  }
}

/* ---------- port allocation ------------------------------------------------- */

/** Parses "8100-8199" → [8100, 8199]. Throws on a malformed range. */
export function parsePortRange(range: string): [number, number] {
  const m = range.match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
  if (!m) {
    throw new HttpError(500, "CONFIG_ERROR", `ACTIVEPIECES_PORT_RANGE is malformed: "${range}".`);
  }
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  if (lo > hi) {
    throw new HttpError(500, "CONFIG_ERROR", `ACTIVEPIECES_PORT_RANGE start > end: "${range}".`);
  }
  return [lo, hi];
}

/** True if nothing is currently bound to the port on 127.0.0.1. */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

/**
 * Allocates a free host port: scans ports already claimed by existing rows,
 * skips the standalone AP on :8091, and confirms the candidate can be bound.
 * `taken` lets callers exclude ports without a DB round-trip (tests).
 */
export async function allocateHostPort(taken?: Set<number>): Promise<number> {
  const [lo, hi] = parsePortRange(config.ACTIVEPIECES_PORT_RANGE);
  const used =
    taken ??
    new Set(
      (await prisma.tenantActivepieces.findMany({ select: { hostPort: true } })).map((r) => r.hostPort)
    );
  used.add(8091); // never collide with the pre-existing standalone AP
  for (let port = lo; port <= hi; port++) {
    if (used.has(port)) continue;
    if (await isPortFree(port)) return port;
  }
  throw new HttpError(
    503,
    "AP_NO_FREE_PORT",
    `No free Activepieces host port in range ${config.ACTIVEPIECES_PORT_RANGE}.`
  );
}

/* ---------- row helpers ----------------------------------------------------- */

async function markError(tenantId: string, message: string): Promise<void> {
  await prisma.tenantActivepieces
    .update({
      where: { tenantId },
      data: { status: ApInstanceStatus.ERROR, lastError: message.slice(0, 1000) },
    })
    .catch(() => undefined);
}

/**
 * Reads-or-creates the tenant's TenantActivepieces row, allocating a host port
 * on first creation. Kept separate so the row (and its port) exists before any
 * Docker work.
 */
export async function ensureInstanceRow(tenantId: string): Promise<TenantActivepieces> {
  const existing = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
  if (existing) return existing;
  const hostPort = await allocateHostPort();
  return prisma.tenantActivepieces.create({ data: { tenantId, hostPort } });
}

/* ---------- health probe ---------------------------------------------------- */

/** Polls GET <baseUrl>/api/v1/flags until it answers 200 (AP boots slowly). */
export async function waitHealthy(baseUrl: string): Promise<void> {
  const deadline = Date.now() + AP_HEALTH_TIMEOUT_MS;
  let lastErr = "no response";
  while (Date.now() < deadline) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AP_HEALTH_PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(`${baseUrl}/api/v1/flags`, { signal: controller.signal });
      if (res.status === 200) return;
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
    await new Promise((r) => setTimeout(r, AP_HEALTH_INTERVAL_MS));
  }
  throw new HttpError(
    504,
    "AP_UNHEALTHY",
    `Activepieces did not become healthy within ${AP_HEALTH_TIMEOUT_MS}ms (${lastErr}).`
  );
}

/* ---------- main orchestration ---------------------------------------------- */

/**
 * Lazily ensures a running, healthy AP instance for the tenant and returns its
 * base URL. Idempotent: reuses the existing container/volume/port. On failure
 * the row is marked ERROR with lastError and an HttpError is thrown for the
 * caller (bootstrap/route) to record — it never throws uncaught at boot because
 * boot never calls it.
 */
export async function ensureTenantInstance(tenantId: string): Promise<TenantInstance> {
  const row = await ensureInstanceRow(tenantId);
  const hostPort = row.hostPort;
  const baseUrl = apBaseUrl(hostPort);
  const name = apContainerName(tenantId);
  const volume = apVolumeName(tenantId);

  try {
    // Reuse an existing container (by stored id or by name) — just (re)start it.
    let containerId = row.containerId ?? (await containerIdByName(name));

    if (containerId) {
      await startContainer(containerId);
    } else {
      await ensureImage(config.ACTIVEPIECES_IMAGE);

      // Volume is idempotent — createVolume is a no-op if it already exists.
      await docker.createVolume({
        Name: volume,
        Labels: { "arken.role": "activepieces", "arken.tenantId": tenantId },
      });

      const container = await docker.createContainer({
        name,
        Image: config.ACTIVEPIECES_IMAGE,
        Labels: { "arken.role": "activepieces", "arken.tenantId": tenantId },
        Env: [
          `AP_FRONTEND_URL=${baseUrl}`,
          // Listen on the HOST port INSIDE the container too, so AP_FRONTEND_URL
          // (http://localhost:<hostPort>) resolves from both the host (Arken's
          // calls, OAuth redirects) AND from inside the container (the worker
          // fetches its own API via AP_FRONTEND_URL when executing a piece).
          // Default is 80; with the app on 80 but AP_FRONTEND_URL on the host
          // port, every in-container piece execution hit ECONNREFUSED and the
          // action failed with INTERNAL_ERROR ("finished without returning
          // anything").
          `AP_PORT=${hostPort}`,
          "AP_DB_TYPE=PGLITE",
          "AP_REDIS_TYPE=MEMORY",
          "AP_QUEUE_MODE=MEMORY",
          "AP_EXECUTION_MODE=UNSANDBOXED",
          "AP_TELEMETRY_ENABLED=false",
          // Provide the crypto secrets up front so the worker doesn't race the
          // app on first boot generating settings.json (which crashes it on a
          // fresh volume). Derived from Arken's secret + tenantId → stable
          // across restarts so the persisted volume stays decryptable.
          `AP_ENCRYPTION_KEY=${apSecret(tenantId, "enc").slice(0, 32)}`,
          `AP_JWT_SECRET=${apSecret(tenantId, "jwt")}`,
        ],
        ExposedPorts: { [`${hostPort}/tcp`]: {} },
        HostConfig: {
          PortBindings: { [`${hostPort}/tcp`]: [{ HostPort: String(hostPort) }] },
          Mounts: [{ Type: "volume", Source: volume, Target: "/root/.activepieces" }],
          RestartPolicy: { Name: "unless-stopped" },
        },
      });
      await container.start();
      containerId = container.id;
      logger.info({ tenantId, hostPort, containerId }, "created activepieces container");
    }

    const updated = await prisma.tenantActivepieces.update({
      where: { tenantId },
      data: {
        containerId,
        volumeName: volume,
        hostPort,
        // Keep RUNNING only once healthy; mark PENDING while we boot.
        status: ApInstanceStatus.PENDING,
        lastError: null,
      },
    });

    await waitHealthy(baseUrl);

    return { baseUrl, hostPort, row: updated };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markError(tenantId, message);
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, "AP_INSTANCE_FAILED", `Failed to ensure Activepieces instance: ${message}`);
  }
}
