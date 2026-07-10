/**
 * Integration tests for the approvals lifecycle (B6 human-in-the-loop):
 * create/list/count, approve (execution resumed), reject (execution FAILED
 * "rejected by <user>"), expiry tick (EXPIRED + execution FAILED), and the
 * race guard on double decisions.
 *
 * Requires Postgres (DATABASE_URL) — skipped automatically without a database
 * (same describe.skipIf pattern as billing/metering.test.ts). resumeExecution
 * is mocked so approve() never touches Redis/BullMQ; everything else runs
 * against the real DB with a throwaway tenant.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalStatus, Role, WorkflowExecutionStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { HttpError } from "../middleware/error";

vi.mock("../workflows/execution.service", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../workflows/execution.service")>();
  return { ...mod, resumeExecution: vi.fn(async () => undefined) };
});

import { resumeExecution } from "../workflows/execution.service";
import {
  approveApproval,
  countPendingApprovals,
  expireOverdueApprovals,
  listApprovals,
  rejectApproval,
} from "./approval.service";

const noDb = !process.env.DATABASE_URL || process.env.VITEST_NO_DB === "1";

describe.skipIf(noDb)("services/approval (DB)", () => {
  let tenantId: string;
  let userId: string;
  let workspaceId: string;
  let workflowId: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: { name: "vitest approvals (throwaway)", slug: `vitest-approvals-${suffix}` },
    });
    tenantId = tenant.id;
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `vitest-approvals-${suffix}@example.com`,
        passwordHash: "x",
        role: Role.ADMIN,
        name: "Vitest Admin",
      },
    });
    userId = user.id;
    const workspace = await prisma.workspace.create({
      data: {
        tenantId,
        userId,
        name: `vitest-approvals-${suffix}`,
        volumeName: `vitest-approvals-${suffix}`,
      },
    });
    workspaceId = workspace.id;
    const workflow = await prisma.workflow.create({
      data: { tenantId, workspaceId, name: `vitest-approvals-${suffix}` },
    });
    workflowId = workflow.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.approval.deleteMany({ where: { tenantId } });
    await prisma.notification.deleteMany({ where: { tenantId } });
    await prisma.workflowExecution.deleteMany({ where: { tenantId } });
    await prisma.workflow.deleteMany({ where: { tenantId } });
    await prisma.workspace.deleteMany({ where: { tenantId } });
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    vi.mocked(resumeExecution).mockClear();
  });

  /** A WAITING_APPROVAL execution + its PENDING approval, like the engine makes. */
  async function makePausedExecution(expiresAt = new Date(Date.now() + 24 * 3_600_000)) {
    const exec = await prisma.workflowExecution.create({
      data: {
        tenantId,
        workspaceId,
        workflowId,
        status: WorkflowExecutionStatus.WAITING_APPROVAL,
        currentStepOrder: 2,
        input: "test input",
        startedAt: new Date(),
      },
    });
    const approval = await prisma.approval.create({
      data: {
        tenantId,
        workspaceId,
        title: "Approve step 2 of workflow \"vitest\"",
        context: { stepOrder: 2, agentType: "QA" },
        expiresAt,
        executionId: exec.id,
        stepOrder: 2,
      },
    });
    return { exec, approval };
  }

  it("creation: a PENDING approval is listed and counted", async () => {
    const { approval } = await makePausedExecution();
    const pending = await listApprovals(tenantId, { status: ApprovalStatus.PENDING, limit: 50 });
    expect(pending.approvals.some((a) => a.id === approval.id)).toBe(true);
    expect(await countPendingApprovals(tenantId)).toBeGreaterThanOrEqual(1);
  });

  it("approve: flips to APPROVED, stamps the decider and resumes the execution", async () => {
    const { exec, approval } = await makePausedExecution();
    const result = await approveApproval(tenantId, approval.id, userId);

    expect(result.status).toBe(ApprovalStatus.APPROVED);
    expect(result.decidedById).toBe(userId);
    expect(result.decidedByName).toBe("Vitest Admin");
    expect(vi.mocked(resumeExecution)).toHaveBeenCalledWith(exec.id);

    // Double decision loses the race → 409.
    await expect(rejectApproval(tenantId, approval.id, userId)).rejects.toMatchObject({
      status: 409,
    } satisfies Partial<HttpError>);
  });

  it("reject: flips to REJECTED and fails the execution with 'rejected by <user>'", async () => {
    const { exec, approval } = await makePausedExecution();
    const result = await rejectApproval(tenantId, approval.id, userId);
    expect(result.status).toBe(ApprovalStatus.REJECTED);

    const failed = await prisma.workflowExecution.findUnique({ where: { id: exec.id } });
    expect(failed?.status).toBe(WorkflowExecutionStatus.FAILED);
    expect(failed?.errorMessage).toContain("rejected by Vitest Admin");
    expect(failed?.failedStepOrder).toBe(2);
    expect(failed?.finishedAt).not.toBeNull();
    expect(vi.mocked(resumeExecution)).not.toHaveBeenCalled();
  });

  it("expire: the tick flips overdue PENDING approvals and fails their execution", async () => {
    const { exec, approval } = await makePausedExecution(new Date(Date.now() - 60_000));
    const expired = await expireOverdueApprovals();
    expect(expired).toBeGreaterThanOrEqual(1);

    const row = await prisma.approval.findUnique({ where: { id: approval.id } });
    expect(row?.status).toBe(ApprovalStatus.EXPIRED);

    const failed = await prisma.workflowExecution.findUnique({ where: { id: exec.id } });
    expect(failed?.status).toBe(WorkflowExecutionStatus.FAILED);
    expect(failed?.errorMessage).toContain("expired");
  });

  it("expired-but-not-yet-ticked approvals cannot be decided", async () => {
    const { approval } = await makePausedExecution(new Date(Date.now() - 60_000));
    await expect(approveApproval(tenantId, approval.id, userId)).rejects.toMatchObject({
      status: 409,
    } satisfies Partial<HttpError>);
  });

  it("cross-tenant access is a 404", async () => {
    const { approval } = await makePausedExecution();
    await expect(approveApproval("other-tenant", approval.id, userId)).rejects.toMatchObject({
      status: 404,
    } satisfies Partial<HttpError>);
  });
});
