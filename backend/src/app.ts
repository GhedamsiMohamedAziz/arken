import express, { Express } from "express";
import cors from "cors";
import helmet from "helmet";
import { config } from "./config";
import { errorHandler } from "./middleware/error";
import { authRouter } from "./routes/auth";
import { teamRouter } from "./routes/team";
import { notificationsRouter } from "./routes/notifications";
import { approvalsRouter } from "./routes/approvals";
import { workspacesRouter } from "./routes/workspaces";
import { runsRouter } from "./routes/runs";
import { costsRouter } from "./routes/costs";
import { agentsRouter } from "./routes/agents";
import {
  workflowExecutionsRouter,
  workflowsRouter,
  workspaceWorkflowsRouter,
} from "./workflows/routes";
import { mcpOAuthRouter, mcpServersRouter, workspaceMcpRouter } from "./mcp/routes";
import { workspaceIntegrationsRouter } from "./integrations/activepieces/routes";
import { connectorsRouter } from "./integrations/connectors/routes";
import { executionTraceRouter, runTraceRouter } from "./trace/routes";
import {
  hookIngressRouter,
  triggerResourcesRouter,
  workspaceTriggersRouter,
} from "./triggerdev/routes";
import { adminRouter } from "./admin/routes";
import { billingRouter, stripeWebhookHandler } from "./billing/routes";
import { prisma } from "./prisma";
import { pingDocker } from "./lib/docker";

export function createApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({ origin: config.corsOrigins }));

  // Stripe webhook needs the RAW request bytes for signature verification, so it
  // is registered BEFORE express.json() (which would otherwise consume the body).
  app.post(
    "/api/webhooks/stripe",
    express.raw({ type: "application/json" }),
    stripeWebhookHandler
  );

  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/healthz", async (_req, res) => {
    const checks: Record<string, string> = {};
    let healthy = true;
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.database = "ok";
    } catch {
      checks.database = "unreachable";
      healthy = false;
    }
    try {
      await pingDocker();
      checks.docker = "ok";
    } catch {
      checks.docker = "unreachable";
      healthy = false;
    }
    res.status(healthy ? 200 : 503).json({ status: healthy ? "ok" : "degraded", checks });
  });

  app.use(
    "/api/uploads",
    express.static(config.UPLOADS_DIR, { maxAge: "365d", immutable: true })
  );
  app.use("/api/auth", authRouter);
  app.use("/api/team", teamRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/approvals", approvalsRouter);
  app.use("/api/workspaces", workspacesRouter);
  app.use("/api/workspaces", workspaceWorkflowsRouter);
  app.use("/api/workspaces", workspaceMcpRouter);
  app.use("/api/workspaces", workspaceIntegrationsRouter);
  app.use("/api/runs", runTraceRouter);
  app.use("/api/runs", runsRouter);
  app.use("/api/agents", agentsRouter);
  app.use("/api/workflows", workflowsRouter);
  app.use("/api/workflow-executions", executionTraceRouter);
  app.use("/api/workflow-executions", workflowExecutionsRouter);
  app.use("/api/mcp-servers", mcpServersRouter);
  app.use("/api/connectors", connectorsRouter);
  // One callback pattern for every provider: /api/oauth/:provider/callback
  app.use("/api/oauth", mcpOAuthRouter);
  app.use("/api/mcp", mcpOAuthRouter); // legacy alias
  app.use("/api/costs", costsRouter);
  app.use("/api/billing", billingRouter);
  app.use("/api/workspaces", workspaceTriggersRouter);
  app.use("/api/trigger", triggerResourcesRouter);
  app.use("/api/hooks", hookIngressRouter);
  app.use("/api/admin", adminRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found." } });
  });
  app.use(errorHandler);

  return app;
}
