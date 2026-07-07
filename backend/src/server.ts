import { Server } from "http";
import { config } from "./config";
import { logger } from "./logger";
import { prisma } from "./prisma";
import { createApp } from "./app";
import { createGatewayApp } from "./llm/gateway";
import { seedModelPricing } from "./llm/pricing";
import { initRunner, shutdownRunner } from "./queue/runner";
import { startLocalScheduler, stopLocalScheduler } from "./triggerdev/scheduler";
import {
  startApprovalExpiryTicker,
  stopApprovalExpiryTicker,
} from "./services/approval.service";

async function main(): Promise<void> {
  // Model catalog defaults (create-only — admin edits are never overwritten).
  await seedModelPricing();
  logger.info("model pricing catalog seeded");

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
