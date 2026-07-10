import { createHash, randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { Prisma, Role, User } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { entitlementsFor, isUnlimited } from "../billing/plans";
import { sendEmail } from "./email.service";
import { deleteAccount } from "./user.service";

/**
 * Team management: members + invitations. Every function takes tenantId from
 * the verified JWT (never from the request), so all reads/writes are
 * tenant-scoped. Invitation tokens are stored as sha256 hashes — the raw token
 * only ever exists in the invite email.
 */

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatarUrl: string;
  createdAt: string;
}

export interface PendingInvitation {
  id: string;
  email: string;
  role: Role;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

/* ---------- List ---------- */

export async function listTeam(
  tenantId: string
): Promise<{ members: TeamMember[]; invitations: PendingInvitation[] }> {
  const [users, invitations] = await Promise.all([
    prisma.user.findMany({
      where: { tenantId },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, email: true, role: true, avatarUrl: true, createdAt: true },
    }),
    prisma.invitation.findMany({
      where: { tenantId, acceptedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      include: { invitedBy: { select: { name: true } } },
    }),
  ]);

  return {
    members: users.map((u) => ({ ...u, createdAt: u.createdAt.toISOString() })),
    invitations: invitations.map((inv) => ({
      id: inv.id,
      email: inv.email,
      role: inv.role,
      invitedByName: inv.invitedBy?.name ?? null,
      expiresAt: inv.expiresAt.toISOString(),
      createdAt: inv.createdAt.toISOString(),
    })),
  };
}

/* ---------- Invite ---------- */

/** Seat gate — same pattern as the other billing quotas in billing/metering.ts. */
async function assertSeatAvailable(tenantId: string): Promise<void> {
  if (!config.BILLING_ENFORCE_QUOTAS) return;

  const sub = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { plan: true },
  });
  const ent = entitlementsFor(sub?.plan ?? "FREE");
  if (isUnlimited(ent.maxSeats)) return;

  const seats = await prisma.user.count({ where: { tenantId } });
  if (seats >= ent.maxSeats) {
    throw new HttpError(
      402,
      "SEAT_LIMIT_REACHED",
      `Seat limit reached (${ent.maxSeats}). Upgrade your plan to invite more members.`
    );
  }
}

export async function createInvitation(input: {
  tenantId: string;
  invitedById: string;
  actorRole: Role;
  email: string;
  role: Role;
}): Promise<PendingInvitation> {
  const email = input.email.trim().toLowerCase();

  if (input.role === Role.OWNER) {
    throw new HttpError(400, "INVALID_ROLE", "Members can only be invited as ADMIN or MEMBER.");
  }
  // Granting ADMIN is an OWNER prerogative (same rule as role changes).
  if (input.role === Role.ADMIN && input.actorRole !== Role.OWNER) {
    throw new HttpError(403, "FORBIDDEN", "Only the OWNER can invite admins.");
  }

  await assertSeatAvailable(input.tenantId);

  const existingUser = await prisma.user.findUnique({ where: { email } });
  if (existingUser) {
    throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists.");
  }

  const pending = await prisma.invitation.findFirst({
    where: { tenantId: input.tenantId, email, acceptedAt: null, expiresAt: { gt: new Date() } },
  });
  if (pending) {
    throw new HttpError(409, "INVITE_EXISTS", "A pending invitation for this email already exists.");
  }

  // Replace any stale (expired, unaccepted) invitations for this email.
  await prisma.invitation.deleteMany({
    where: { tenantId: input.tenantId, email, acceptedAt: null },
  });

  const token = randomBytes(32).toString("hex");
  const invitation = await prisma.invitation.create({
    data: {
      tenantId: input.tenantId,
      email,
      role: input.role,
      tokenHash: sha256(token),
      invitedById: input.invitedById,
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    },
    include: { invitedBy: { select: { name: true } }, tenant: { select: { name: true } } },
  });

  const link = `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/signup?invite=${token}`;
  const { sent } = await sendEmail({
    to: email,
    subject: `You've been invited to join ${invitation.tenant.name} on Arken`,
    html: `<p>Hi,</p>
<p>${invitation.invitedBy.name} invited you to join <strong>${invitation.tenant.name}</strong> on Arken as ${invitation.role === Role.ADMIN ? "an admin" : "a member"}.</p>
<p>This invitation expires in 7 days. Accept it here:</p>
<p><a href="${link}">${link}</a></p>`,
  });
  if (!sent) {
    logger.info({ email, invitationId: invitation.id }, "invitation email not sent (dev transport or failure)");
  }

  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    invitedByName: invitation.invitedBy.name,
    expiresAt: invitation.expiresAt.toISOString(),
    createdAt: invitation.createdAt.toISOString(),
  };
}

/**
 * Re-sends a still-pending invitation: mints a fresh token, refreshes the
 * expiry window (same as a brand-new invite) and re-emails the link to the same
 * address. Accepted or unknown invitations 404 — same rule as revoke.
 */
export async function resendInvitation(
  tenantId: string,
  invitationId: string
): Promise<PendingInvitation> {
  const existing = await prisma.invitation.findFirst({
    where: { id: invitationId, tenantId },
  });
  if (!existing || existing.acceptedAt) {
    throw new HttpError(404, "NOT_FOUND", "Invitation not found.");
  }

  const token = randomBytes(32).toString("hex");
  const invitation = await prisma.invitation.update({
    where: { id: existing.id },
    data: {
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    },
    include: { invitedBy: { select: { name: true } }, tenant: { select: { name: true } } },
  });

  const link = `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/signup?invite=${token}`;
  const { sent } = await sendEmail({
    to: invitation.email,
    subject: `You've been invited to join ${invitation.tenant.name} on Arken`,
    html: `<p>Hi,</p>
<p>${invitation.invitedBy.name} invited you to join <strong>${invitation.tenant.name}</strong> on Arken as ${invitation.role === Role.ADMIN ? "an admin" : "a member"}.</p>
<p>This invitation expires in 7 days. Accept it here:</p>
<p><a href="${link}">${link}</a></p>`,
  });
  if (!sent) {
    logger.info({ email: invitation.email, invitationId: invitation.id }, "invitation email not sent (dev transport or failure)");
  }

  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    invitedByName: invitation.invitedBy.name,
    expiresAt: invitation.expiresAt.toISOString(),
    createdAt: invitation.createdAt.toISOString(),
  };
}

/**
 * Public token inspection for the signup page: given a raw invite token, returns
 * just enough to frame the join screen. Only for a pending, unexpired invite;
 * anything else (unknown, accepted, expired) is a 404. Never leaks anything
 * beyond the team name, inviter name and the invited email address.
 */
export async function inspectInvitation(
  token: string
): Promise<{ teamName: string; inviterName: string | null; email: string }> {
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: sha256(token) },
    include: { invitedBy: { select: { name: true } }, tenant: { select: { name: true } } },
  });
  if (!invitation || invitation.acceptedAt !== null || invitation.expiresAt <= new Date()) {
    throw new HttpError(404, "NOT_FOUND", "This invitation is invalid or has expired.");
  }
  return {
    teamName: invitation.tenant.name,
    inviterName: invitation.invitedBy?.name ?? null,
    email: invitation.email,
  };
}

export async function revokeInvitation(tenantId: string, invitationId: string): Promise<void> {
  const invitation = await prisma.invitation.findFirst({
    where: { id: invitationId, tenantId },
  });
  if (!invitation || invitation.acceptedAt) {
    throw new HttpError(404, "NOT_FOUND", "Invitation not found.");
  }
  await prisma.invitation.delete({ where: { id: invitation.id } });
}

/* ---------- Accept (public — the invitee has no session yet) ---------- */

export async function acceptInvitation(
  token: string,
  input: { name: string; password: string }
): Promise<User> {
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: sha256(token) },
  });
  if (!invitation || invitation.acceptedAt !== null || invitation.expiresAt <= new Date()) {
    throw new HttpError(400, "INVALID_INVITATION", "This invitation is invalid or has expired.");
  }

  const existing = await prisma.user.findUnique({ where: { email: invitation.email } });
  if (existing) {
    throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists.");
  }

  const passwordHash = await bcrypt.hash(input.password, 10);

  return prisma.$transaction(async (tx) => {
    // Claim atomically — a concurrent accept of the same token loses here.
    const claimed = await tx.invitation.updateMany({
      where: { id: invitation.id, acceptedAt: null },
      data: { acceptedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new HttpError(400, "INVALID_INVITATION", "This invitation is invalid or has expired.");
    }
    return tx.user.create({
      data: {
        tenantId: invitation.tenantId,
        email: invitation.email,
        passwordHash,
        role: invitation.role,
        name: input.name.trim(),
        preferences: {
          emailNotifications: true,
          productUpdates: true,
          weeklyDigest: false,
        } as unknown as Prisma.InputJsonValue,
        notifications: {
          create: [
            {
              tenantId: invitation.tenantId,
              title: "Welcome to Arken 🎉",
              body: `Hi ${input.name.trim().split(" ")[0]}, you've joined the team. Take a look around!`,
            },
          ],
        },
      },
    });
  });
}

/* ---------- Members ---------- */

async function getMember(tenantId: string, memberId: string) {
  const member = await prisma.user.findFirst({ where: { id: memberId, tenantId } });
  if (!member) {
    throw new HttpError(404, "NOT_FOUND", "Member not found.");
  }
  return member;
}

async function assertNotLastOwner(tenantId: string, member: { id: string; role: Role }): Promise<void> {
  if (member.role !== Role.OWNER) return;
  const otherOwners = await prisma.user.count({
    where: { tenantId, role: Role.OWNER, id: { not: member.id } },
  });
  if (otherOwners === 0) {
    throw new HttpError(400, "LAST_OWNER", "A team must keep at least one OWNER.");
  }
}

/** OWNER-only (enforced at the route). Nobody can demote the last OWNER. */
export async function updateMemberRole(
  tenantId: string,
  memberId: string,
  role: Role
): Promise<TeamMember> {
  const member = await getMember(tenantId, memberId);
  if (role !== Role.OWNER) {
    await assertNotLastOwner(tenantId, member);
  }
  const updated = await prisma.user.update({
    where: { id: member.id },
    data: { role },
    select: { id: true, name: true, email: true, role: true, avatarUrl: true, createdAt: true },
  });
  return { ...updated, createdAt: updated.createdAt.toISOString() };
}

/** ADMIN+. Not yourself, never the last OWNER, and only an OWNER can remove an OWNER. */
export async function removeMember(
  tenantId: string,
  actor: { userId: string; role: Role },
  memberId: string
): Promise<void> {
  if (memberId === actor.userId) {
    throw new HttpError(400, "CANNOT_REMOVE_SELF", "You cannot remove yourself from the team.");
  }
  const member = await getMember(tenantId, memberId);
  if (member.role === Role.OWNER && actor.role !== Role.OWNER) {
    throw new HttpError(403, "FORBIDDEN", "Only an OWNER can remove another OWNER.");
  }
  await assertNotLastOwner(tenantId, member);
  // Reuses the account-deletion path (workspace/container/upload cleanup).
  await deleteAccount(member.id, tenantId);
}
