/**
 * Approvals (B6: human-in-the-loop) — v1 gates workflow steps.
 *
 * The Approval row is created by the workflow engine when it reaches a step
 * with requiresApproval (see execution.service.ts for the pause/resume
 * architecture). This service owns the decision lifecycle:
 *   - approve  → Approval APPROVED, execution re-enqueued (resumeExecution)
 *   - reject   → Approval REJECTED, execution FAILED "Rejected by <user>"
 *   - expiry   → a 60s tick (unref'd, armed at boot) flips overdue PENDING
 *                rows to EXPIRED and fails their execution.
 * Every transition is guarded by an updateMany on status=PENDING so
 * concurrent decisions cannot double-fire.
 */
import { Approval, ApprovalStatus, Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { HttpError, notFound } from "../middleware/error";
import { failWaitingExecution, resumeExecution } from "../workflows/execution.service";

export interface PublicApproval {
  id: string;
  workspaceId: string;
  kind: string;
  status: ApprovalStatus;
  title: string;
  context: Record<string, unknown>;
  decidedById: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  expiresAt: string;
  executionId: string | null;
  stepOrder: number | null;
  createdAt: string;
}

function toPublic(a: Approval, decidedByName: string | null = null): PublicApproval {
  return {
    id: a.id,
    workspaceId: a.workspaceId,
    kind: a.kind,
    status: a.status,
    title: a.title,
    context: (a.context ?? {}) as Record<string, unknown>,
    decidedById: a.decidedById,
    decidedByName,
    decidedAt: a.decidedAt?.toISOString() ?? null,
    decisionReason: a.decisionReason,
    expiresAt: a.expiresAt.toISOString(),
    executionId: a.executionId,
    stepOrder: a.stepOrder,
    createdAt: a.createdAt.toISOString(),
  };
}

export async function listApprovals(
  tenantId: string,
  filters: { status?: ApprovalStatus; cursor?: string; limit: number }
): Promise<{ approvals: PublicApproval[]; nextCursor: string | null }> {
  // Cursor pagination mirrors listRuns (run.service): fetch limit+1 to detect a
  // next page, cursor by id with skip:1. Additive — callers passing only
  // {status,limit} still get the full page and can ignore nextCursor.
  const rows = await prisma.approval.findMany({
    where: { tenantId, ...(filters.status ? { status: filters.status } : {}) },
    orderBy: { createdAt: "desc" },
    take: filters.limit + 1,
    ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;

  // Approval has no relation to User (decider may be deleted) — resolve names
  // in one batch for display.
  const deciderIds = [...new Set(page.map((r) => r.decidedById).filter((v): v is string => !!v))];
  const users = deciderIds.length
    ? await prisma.user.findMany({
        where: { id: { in: deciderIds } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = new Map(users.map((u) => [u.id, u.name]));
  return {
    approvals: page.map((a) =>
      toPublic(a, a.decidedById ? (nameById.get(a.decidedById) ?? null) : null)
    ),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}

/** Lightweight badge count — polled by the sidebar every 30s. */
export function countPendingApprovals(tenantId: string): Promise<number> {
  return prisma.approval.count({
    where: { tenantId, status: ApprovalStatus.PENDING, expiresAt: { gt: new Date() } },
  });
}

async function loadPending(tenantId: string, id: string): Promise<Approval> {
  const approval = await prisma.approval.findFirst({ where: { id, tenantId } });
  if (!approval) throw notFound();
  if (approval.status !== ApprovalStatus.PENDING) {
    throw new HttpError(409, "INVALID_STATE", `This approval is already ${approval.status}.`);
  }
  if (approval.expiresAt.getTime() <= Date.now()) {
    throw new HttpError(409, "INVALID_STATE", "This approval has expired.");
  }
  return approval;
}

/** PENDING → decided, race-safe: exactly one caller wins the updateMany. */
async function decide(
  tenantId: string,
  id: string,
  userId: string,
  status: ApprovalStatus,
  reason?: string | null
): Promise<Approval> {
  const approval = await loadPending(tenantId, id);
  const res = await prisma.approval.updateMany({
    where: { id: approval.id, status: ApprovalStatus.PENDING },
    data: {
      status,
      decidedById: userId,
      decidedAt: new Date(),
      ...(reason ? { decisionReason: reason } : {}),
    },
  });
  if (res.count === 0) {
    throw new HttpError(409, "INVALID_STATE", "This approval was already decided.");
  }
  return (await prisma.approval.findUnique({ where: { id: approval.id } })) as Approval;
}

export async function approveApproval(
  tenantId: string,
  id: string,
  userId: string
): Promise<PublicApproval> {
  const approval = await decide(tenantId, id, userId, ApprovalStatus.APPROVED);
  if (approval.executionId) {
    await resumeExecution(approval.executionId);
  }
  logger.info({ approvalId: id, tenantId, userId }, "approval approved");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  return toPublic(approval, user?.name ?? null);
}

export async function rejectApproval(
  tenantId: string,
  id: string,
  userId: string,
  reason?: string
): Promise<PublicApproval> {
  const trimmedReason = reason?.trim() || undefined;
  const approval = await decide(
    tenantId,
    id,
    userId,
    ApprovalStatus.REJECTED,
    trimmedReason ?? null
  );
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  const who = user?.name ?? "an administrator";
  if (approval.executionId) {
    const base = `Step ${approval.stepOrder ?? "?"} rejected by ${who}`;
    await failWaitingExecution(
      approval.executionId,
      trimmedReason ? `${base}: ${trimmedReason}` : `${base}.`
    );
  }
  logger.info({ approvalId: id, tenantId, userId }, "approval rejected");
  return toPublic(approval, user?.name ?? null);
}

/* ---------- Expiry tick ---------- */

/** Flips overdue PENDING approvals to EXPIRED and fails their execution. */
export async function expireOverdueApprovals(): Promise<number> {
  const overdue = await prisma.approval.findMany({
    where: { status: ApprovalStatus.PENDING, expiresAt: { lte: new Date() } },
    take: 100,
  });
  let expired = 0;
  for (const approval of overdue) {
    const res = await prisma.approval.updateMany({
      where: { id: approval.id, status: ApprovalStatus.PENDING },
      data: { status: ApprovalStatus.EXPIRED, decidedAt: new Date() },
    });
    if (res.count === 0) continue; // decided in the meantime
    expired++;
    if (approval.executionId) {
      await failWaitingExecution(
        approval.executionId,
        `Approval for step ${approval.stepOrder ?? "?"} expired after 24 hours.`
      ).catch((err) =>
        logger.error({ err, approvalId: approval.id }, "expiry: execution finalize failed")
      );
    }
    logger.warn({ approvalId: approval.id, tenantId: approval.tenantId }, "approval expired");
  }
  return expired;
}

let expiryTimer: NodeJS.Timeout | null = null;

export function startApprovalExpiryTicker(): void {
  if (expiryTimer) return;
  expiryTimer = setInterval(() => {
    void expireOverdueApprovals().catch((err) =>
      logger.error({ err }, "approval expiry tick failed")
    );
  }, 60_000);
  expiryTimer.unref();
}

export function stopApprovalExpiryTicker(): void {
  if (expiryTimer) clearInterval(expiryTimer);
  expiryTimer = null;
}
