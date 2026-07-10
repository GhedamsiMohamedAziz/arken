import { randomUUID } from "crypto";
import { Prisma, RunStatus, Workspace, WorkspaceStatus, WorkflowExecutionStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { config } from "../config";
import { provisionTenantActivepieces } from "../integrations/activepieces/bootstrap";
import { HttpError, notFound } from "../middleware/error";
import { assertWorkspaceCreationAllowed } from "../billing/metering";
import { AGENT_TEMPLATES } from "../agents/templates";
import { SHIP_FEATURE_TEMPLATE } from "../workflows/templates";
import {
  createWorkspaceContainer,
  getContainerState,
  removeContainer,
  removeVolume,
  startContainer,
  stopContainer,
  volumeNameFor,
} from "../lib/docker";

export interface PublicWorkspace {
  id: string;
  name: string;
  status: WorkspaceStatus;
  statusReason: string | null;
  containerRunning: boolean | null;
  lastActiveAt: string;
  createdAt: string;
  /** List-only additive fields (see listWorkspaces); absent on other endpoints. */
  agentCount?: number;
  activeRuns?: number;
}

export function toPublicWorkspace(
  ws: Workspace,
  containerRunning: boolean | null = null
): PublicWorkspace {
  return {
    id: ws.id,
    name: ws.name,
    status: ws.status,
    statusReason: ws.statusReason,
    containerRunning,
    lastActiveAt: ws.lastActiveAt.toISOString(),
    createdAt: ws.createdAt.toISOString(),
  };
}

/** Loads a workspace scoped to the tenant — 404 on cross-tenant access. */
export async function getWorkspace(tenantId: string, id: string): Promise<Workspace> {
  const ws = await prisma.workspace.findFirst({
    where: { id, tenantId, status: { not: WorkspaceStatus.DELETED } },
  });
  if (!ws) throw notFound();
  return ws;
}

export async function listWorkspaces(tenantId: string): Promise<PublicWorkspace[]> {
  const rows = await prisma.workspace.findMany({
    where: { tenantId, status: { not: WorkspaceStatus.DELETED } },
    orderBy: { createdAt: "desc" },
    include: {
      _count: {
        select: {
          agents: true,
          runs: { where: { status: { in: [RunStatus.QUEUED, RunStatus.RUNNING] } } },
        },
      },
    },
  });
  return rows.map((ws) => ({
    ...toPublicWorkspace(ws),
    agentCount: ws._count.agents,
    activeRuns: ws._count.runs,
  }));
}

export async function getWorkspaceDetail(
  tenantId: string,
  id: string
): Promise<PublicWorkspace> {
  const ws = await getWorkspace(tenantId, id);
  let containerRunning: boolean | null = null;
  if (ws.containerId) {
    const state = await getContainerState(ws.containerId).catch(() => null);
    containerRunning = state ? state.exists && state.running : null;
  }
  return toPublicWorkspace(ws, containerRunning);
}

export async function createWorkspace(
  tenantId: string,
  userId: string,
  name: string
): Promise<PublicWorkspace> {
  // Plan gate (402 QUOTA_EXCEEDED) — no-op unless BILLING_ENFORCE_QUOTAS is on.
  await assertWorkspaceCreationAllowed(tenantId);

  const id = randomUUID();

  let ws: Workspace;
  try {
    ws = await prisma.workspace.create({
      data: {
        id,
        tenantId,
        userId,
        name,
        status: WorkspaceStatus.CREATING,
        volumeName: volumeNameFor(id),
        agents: {
          create: AGENT_TEMPLATES.map((t) => ({
            tenantId,
            type: t.type,
            name: t.name,
            model: t.model,
            systemPrompt: t.systemPrompt,
          })),
        },
        workflows: {
          create: [
            {
              tenantId,
              name: SHIP_FEATURE_TEMPLATE.name,
              description: SHIP_FEATURE_TEMPLATE.description,
              steps: {
                create: SHIP_FEATURE_TEMPLATE.steps.map((s) => ({
                  order: s.order,
                  agentType: s.agentType,
                  inputTemplate: s.inputTemplate,
                })),
              },
            },
          ],
        },
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "NAME_TAKEN", "A workspace with this name already exists.");
    }
    throw err;
  }

  try {
    const ref = await createWorkspaceContainer({ tenantId, workspaceId: id, userId });
    ws = await prisma.workspace.update({
      where: { id },
      data: {
        status: WorkspaceStatus.RUNNING,
        containerId: ref.containerId,
        statusReason: null,
      },
    });
    logger.info({ tenantId, workspaceId: id, containerId: ref.containerId }, "workspace provisioned");

    // Fire-and-forget: bring up the tenant's dedicated Activepieces automation
    // engine in the background so the whole flow is 100% automatic (no manual
    // "Enable"). Never awaited and never allowed to fail workspace creation —
    // the pipeline is idempotent (one instance per tenant) and self-reporting.
    if (config.activepiecesProvisionEnabled) {
      logger.info({ tenantId, workspaceId: id }, "auto-provisioning activepieces engine for tenant");
      void provisionTenantActivepieces(tenantId, id).catch((err) =>
        logger.warn({ err, tenantId, workspaceId: id }, "activepieces auto-provision failed")
      );
    }

    return toPublicWorkspace(ws, true);
  } catch (err) {
    const reason = err instanceof Error ? err.message.slice(0, 500) : "provisioning failed";
    ws = await prisma.workspace.update({
      where: { id },
      data: { status: WorkspaceStatus.ERROR, statusReason: reason },
    });
    logger.error({ err, tenantId, workspaceId: id }, "workspace provisioning failed");
    return toPublicWorkspace(ws, false);
  }
}

function assertTransition(ws: Workspace, allowed: WorkspaceStatus[], action: string): void {
  if (!allowed.includes(ws.status)) {
    throw new HttpError(
      409,
      "INVALID_STATE",
      `Cannot ${action} a workspace in status ${ws.status}.`
    );
  }
}

export async function startWorkspace(tenantId: string, id: string): Promise<PublicWorkspace> {
  const ws = await getWorkspace(tenantId, id);
  if (ws.status === WorkspaceStatus.RUNNING) return toPublicWorkspace(ws, true);
  assertTransition(ws, [WorkspaceStatus.STOPPED], "start");
  if (!ws.containerId) {
    throw new HttpError(409, "INVALID_STATE", "Workspace has no container.");
  }

  try {
    await startContainer(ws.containerId);
  } catch (err) {
    const reason = err instanceof Error ? err.message.slice(0, 500) : "start failed";
    const updated = await prisma.workspace.update({
      where: { id },
      data: { status: WorkspaceStatus.ERROR, statusReason: reason },
    });
    logger.error({ err, tenantId, workspaceId: id }, "workspace start failed");
    return toPublicWorkspace(updated, false);
  }

  const updated = await prisma.workspace.update({
    where: { id },
    data: { status: WorkspaceStatus.RUNNING, statusReason: null, lastActiveAt: new Date() },
  });
  return toPublicWorkspace(updated, true);
}

export async function stopWorkspace(tenantId: string, id: string): Promise<PublicWorkspace> {
  const ws = await getWorkspace(tenantId, id);
  if (ws.status === WorkspaceStatus.STOPPED) return toPublicWorkspace(ws, false);
  assertTransition(ws, [WorkspaceStatus.RUNNING], "stop");
  if (ws.containerId) await stopContainer(ws.containerId);
  const updated = await prisma.workspace.update({
    where: { id },
    data: { status: WorkspaceStatus.STOPPED },
  });
  return toPublicWorkspace(updated, false);
}

export async function deleteWorkspace(
  tenantId: string,
  id: string,
  purge: boolean
): Promise<void> {
  const ws = await getWorkspace(tenantId, id);
  assertTransition(
    ws,
    [WorkspaceStatus.STOPPED, WorkspaceStatus.ERROR, WorkspaceStatus.RUNNING],
    "delete"
  );

  if (ws.containerId) {
    await stopContainer(ws.containerId).catch(() => undefined);
    await removeContainer(ws.containerId);
  }
  if (purge) {
    await removeVolume(ws.volumeName).catch((err) =>
      logger.warn({ err, workspaceId: id }, "volume removal failed")
    );
  }

  // Free the (tenantId, name) slot for future workspaces; keep the row for history.
  await prisma.workspace.update({
    where: { id },
    data: {
      status: WorkspaceStatus.DELETED,
      containerId: null,
      name: `${ws.name}-deleted-${Date.now()}`,
    },
  });
}

/** Used by the run pipeline: brings a STOPPED workspace back to RUNNING. */
export async function ensureWorkspaceRunning(tenantId: string, id: string): Promise<Workspace> {
  const ws = await getWorkspace(tenantId, id);
  if (ws.status === WorkspaceStatus.RUNNING) return ws;
  if (ws.status !== WorkspaceStatus.STOPPED) {
    throw new HttpError(
      409,
      "INVALID_STATE",
      `Workspace is ${ws.status} and cannot execute runs.`
    );
  }
  await startWorkspace(tenantId, id);
  return getWorkspace(tenantId, id);
}

export async function touchWorkspace(id: string): Promise<void> {
  await prisma.workspace
    .update({ where: { id }, data: { lastActiveAt: new Date() } })
    .catch(() => undefined);
}

/**
 * Stops a workspace's container once it has no more active work — called after
 * a top-level run or a workflow execution finishes. Idempotent and tolerant:
 * skips if another run/execution is still active, or the workspace isn't RUNNING.
 */
export async function stopWorkspaceIfIdle(workspaceId: string): Promise<void> {
  const [activeRuns, activeExecutions, ws] = await Promise.all([
    prisma.run.count({
      where: { workspaceId, status: { in: [RunStatus.QUEUED, RunStatus.RUNNING] } },
    }),
    prisma.workflowExecution.count({
      where: {
        workspaceId,
        status: { in: [WorkflowExecutionStatus.PENDING, WorkflowExecutionStatus.RUNNING] },
      },
    }),
    prisma.workspace.findUnique({ where: { id: workspaceId } }),
  ]);

  if (activeRuns > 0 || activeExecutions > 0) return;
  if (!ws || ws.status !== WorkspaceStatus.RUNNING || !ws.containerId) return;

  try {
    await stopContainer(ws.containerId);
    await prisma.workspace.update({
      where: { id: workspaceId },
      data: { status: WorkspaceStatus.STOPPED },
    });
    logger.info({ workspaceId }, "workspace stopped (no active work)");
  } catch (err) {
    logger.warn({ err, workspaceId }, "stop-after-run failed");
  }
}
