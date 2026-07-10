import { Server } from "http";
import { ApInstanceStatus } from "@prisma/client";
import { config } from "./config";
import { logger } from "./logger";
import { prisma } from "./prisma";
import { getContainerState, startContainer } from "./lib/docker";
import { createApp } from "./app";
import { createGatewayApp } from "./llm/gateway";
import { seedModelPricing } from "./llm/pricing";
import { seedStarterCatalog } from "./marketplace/import";
import { initRunner, shutdownRunner } from "./queue/runner";
import { startLocalScheduler, stopLocalScheduler } from "./triggerdev/scheduler";
import {
  startApprovalExpiryTicker,
  stopApprovalExpiryTicker,
} from "./services/approval.service";

/**
 * Boot-time reconciliation for per-tenant Activepieces engines: a Docker daemon
 * restart leaves their containers stopped. For every provisioned instance we
 * best-effort (re)start its container so the engine is up without any manual
 * action. Never blocks or fails boot — Docker/AP being unavailable is tolerated.
 */
async function reconcileActivepiecesInstances(): Promise<void> {
  let rows;
  try {
    rows = await prisma.tenantActivepieces.findMany({
      where: { containerId: { not: null } },
      select: { tenantId: true, containerId: true, status: true },
    });
  } catch (err) {
    logger.warn({ err }, "activepieces reconciliation: could not list instances");
    return;
  }

  let started = 0;
  for (const row of rows) {
    const containerId = row.containerId;
    if (!containerId) continue;
    try {
      const state = await getContainerState(containerId);
      if (!state.exists) {
        // Container is gone — flip a RUNNING row to STOPPED so status is honest.
        // Re-creation happens lazily on the next provision/ensure call.
        if (row.status === ApInstanceStatus.RUNNING) {
          await prisma.tenantActivepieces
            .update({ where: { tenantId: row.tenantId }, data: { status: ApInstanceStatus.STOPPED } })
            .catch(() => undefined);
        }
        continue;
      }
      if (!state.running) {
        await startContainer(containerId);
        started++;
      }
    } catch (err) {
      logger.warn({ err, tenantId: row.tenantId }, "activepieces reconciliation: start failed");
    }
  }
  logger.info({ instances: rows.length, started }, "activepieces instances reconciled");
}

async function main(): Promise<void> {
  // Model catalog defaults (create-only — admin edits are never overwritten).
  await seedModelPricing();
  logger.info("model pricing catalog seeded");

  // Marketplace starter catalog (idempotent upsert; AP importer tops it up later).
  const templateCount = await seedStarterCatalog();
  logger.info({ templateCount }, "marketplace starter catalog seeded");

  const app = createApp();
  const gateway = createGatewayApp();

  const apiServer: Server = app.listen(config.PORT, () => {
    logger.info(`API server running at http://localhost:${config.PORT}`);
  });

  // Internal LLM gateway — reachable from containers via host.docker.internal.
  const gatewayServer: Server = gateway.listen(config.LLM_GATEWAY_PORT, () => {
    logger.info(`LLM gateway listening on :${config.LLM_GATEWAY_PORT}`);
  });

  await initRunner();
  startLocalScheduler();
  startApprovalExpiryTicker(); // B6: expires PENDING approvals past their 24h deadline
  logger.info("run queue initialized (reconciliation done, reaper armed)");

  // Best-effort: (re)start per-tenant Activepieces engines after a Docker/host
  // restart. Never blocks boot — failures are logged and swallowed.
  await reconcileActivepiecesInstances().catch((err) =>
    logger.warn({ err }, "activepieces reconciliation crashed")
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down");

    apiServer.close();
    gatewayServer.close();
    stopLocalScheduler();
    stopApprovalExpiryTicker();
    await shutdownRunner(30_000);
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.fatal({ err }, "boot failed");
  process.exit(1);
});
