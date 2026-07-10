import { Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { logger } from "../logger";

/**
 * Audit-lite: an append-only log of security/governance mutations. Writes are
 * best-effort — a failed audit write is logged but never blocks or fails the
 * underlying action. The actor's email is denormalized at write time so entries
 * stay meaningful even after the user is deleted.
 */

export interface AuditInput {
  tenantId: string;
  actorUserId: string;
  action: string;
  targetType?: string;
  targetId?: string;
  targetLabel?: string;
  metadata?: Prisma.InputJsonValue;
}

export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    const actor = await prisma.user.findUnique({
      where: { id: input.actorUserId },
      select: { email: true },
    });
    await prisma.auditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorEmail: actor?.email ?? "unknown",
        action: input.action,
        targetType: input.targetType ?? null,
        targetId: input.targetId ?? null,
        targetLabel: input.targetLabel ?? null,
        metadata: input.metadata,
      },
    });
  } catch (err) {
    logger.warn({ err, action: input.action }, "failed to record audit log entry");
  }
}

export interface PublicAuditEntry {
  id: string;
  actorEmail: string;
  action: string;
  targetType: string | null;
  targetLabel: string | null;
  metadata: unknown;
  createdAt: string;
}

/** RFC-4180 CSV cell: quote when it contains a comma, quote, or newline. */
function csvCell(value: unknown): string {
  const s =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The tenant's audit log as a CSV string (newest first, capped at 10k rows). */
export async function exportAuditCsv(tenantId: string): Promise<string> {
  const rows = await prisma.auditLog.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    take: 10_000,
  });
  const lines = ["timestamp,actor,action,targetType,targetLabel,metadata"];
  for (const r of rows) {
    lines.push(
      [
        csvCell(r.createdAt.toISOString()),
        csvCell(r.actorEmail),
        csvCell(r.action),
        csvCell(r.targetType),
        csvCell(r.targetLabel),
        csvCell(r.metadata),
      ].join(",")
    );
  }
  return lines.join("\r\n");
}

export async function listAudit(
  tenantId: string,
  opts: { cursor?: string; limit?: number }
): Promise<{ entries: PublicAuditEntry[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
  const rows = await prisma.auditLog.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    entries: page.map((r) => ({
      id: r.id,
      actorEmail: r.actorEmail,
      action: r.action,
      targetType: r.targetType,
      targetLabel: r.targetLabel,
      metadata: r.metadata,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}
