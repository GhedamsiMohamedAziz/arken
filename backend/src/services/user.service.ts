import { createHash, randomBytes, randomUUID } from "crypto";
import { unlinkSync } from "fs";
import { basename, join } from "path";
import bcrypt from "bcryptjs";
import { Prisma, Role, User } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { removeContainer, removeVolume } from "../lib/docker";
import { sendEmail } from "./email.service";

export interface Preferences {
  emailNotifications: boolean;
  productUpdates: boolean;
  weeklyDigest: boolean;
}

const DEFAULT_PREFERENCES: Preferences = {
  emailNotifications: true,
  productUpdates: true,
  weeklyDigest: false,
};

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  title: string;
  bio: string;
  avatarUrl: string;
  coverUrl: string;
  preferences: Preferences;
  createdAt: string;
  role: Role;
  tenantId: string;
  isPlatformAdmin: boolean;
  emailVerifiedAt: string | null;
  pendingEmail: string | null;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    title: user.title,
    bio: user.bio,
    avatarUrl: user.avatarUrl,
    coverUrl: user.coverUrl,
    preferences: {
      ...DEFAULT_PREFERENCES,
      ...(user.preferences as Partial<Preferences>),
    },
    createdAt: user.createdAt.toISOString(),
    role: user.role,
    tenantId: user.tenantId,
    isPlatformAdmin: config.platformAdminEmails.includes(user.email.toLowerCase()),
    emailVerifiedAt: user.emailVerifiedAt ? user.emailVerifiedAt.toISOString() : null,
    pendingEmail: user.pendingEmail,
  };
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "org"
  );
}

export async function registerUser(input: {
  name: string;
  email: string;
  password: string;
  organization?: string;
}): Promise<User> {
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists.");
  }

  const name = input.name.trim();
  const orgName = input.organization?.trim() || `${name.split(" ")[0]}'s team`;
  const slug = `${slugify(orgName)}-${randomUUID().slice(0, 6)}`;
  const passwordHash = await bcrypt.hash(input.password, 10);

  const user = await prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({ data: { name: orgName, slug } });
    // Provision an explicit FREE Subscription so quota enforcement reads a real
    // plan row instead of falling back to an invisible `?? "FREE"`. This row is
    // also what the Stripe webhook updates on checkout, so a paying signup has
    // something to upgrade rather than a missing record.
    await tx.subscription.create({
      data: { tenantId: tenant.id, plan: "FREE", status: "ACTIVE", currentPeriodStart: new Date() },
    });
    return tx.user.create({
      data: {
        tenantId: tenant.id,
        email,
        passwordHash,
        role: Role.OWNER,
        name,
        preferences: DEFAULT_PREFERENCES as unknown as Prisma.InputJsonValue,
        notifications: {
          create: [
            {
              tenantId: tenant.id,
              title: "Welcome to Arken 🎉",
              body: `Hi ${name.split(" ")[0]}, your account is ready. Take a look around!`,
            },
            {
              tenantId: tenant.id,
              title: "Set up your workspace",
              body: "Create a workspace to run your first AI agent.",
            },
          ],
        },
      },
    });
  });

  // Brand-new tenant owner: send a signup verification link. Invite-accept
  // users are not created here (accepting an invite already proves ownership).
  // The account exists regardless of email delivery — never fail signup on it.
  try {
    await sendSignupVerificationEmail(user);
  } catch (err) {
    logger.warn({ err, userId: user.id }, "signup verification email failed");
  }

  return user;
}

export async function loginUser(email: string, password: string): Promise<User> {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
  });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }
  return user;
}

export async function getUser(userId: string, tenantId: string): Promise<User> {
  const user = await prisma.user.findFirst({ where: { id: userId, tenantId } });
  if (!user) {
    throw new HttpError(401, "UNAUTHORIZED", "Invalid or expired session.");
  }
  return user;
}

export async function updateProfile(
  userId: string,
  tenantId: string,
  fields: { name?: string; email?: string; title?: string; bio?: string }
): Promise<User> {
  const user = await getUser(userId, tenantId);

  // An email change is NOT applied to the live account here. Instead it is
  // parked on pendingEmail and only swapped in once the new address confirms
  // ownership via verifyEmailChange(). Name/title/bio apply immediately.
  let pendingEmailChange: string | null = null;
  if (fields.email !== undefined) {
    const email = fields.email.trim().toLowerCase();
    if (email !== user.email) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing && existing.id !== user.id) {
        throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists.");
      }
      pendingEmailChange = email;
    }
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      ...(fields.name !== undefined ? { name: fields.name.trim() } : {}),
      ...(fields.title !== undefined ? { title: fields.title.trim() } : {}),
      ...(fields.bio !== undefined ? { bio: fields.bio.trim() } : {}),
      ...(pendingEmailChange ? { pendingEmail: pendingEmailChange } : {}),
    },
  });

  // Confirmation goes to the NEW address; a delivery failure must not undo the
  // (already-applied) name/title/bio changes.
  if (pendingEmailChange) {
    try {
      await sendEmailChangeConfirmationEmail(updated, pendingEmailChange);
    } catch (err) {
      logger.warn({ err, userId: updated.id }, "email-change confirmation email failed");
    }
  }

  return updated;
}

export async function updatePreferences(
  userId: string,
  tenantId: string,
  prefs: Partial<Preferences>
): Promise<User> {
  const user = await getUser(userId, tenantId);
  const merged = {
    ...DEFAULT_PREFERENCES,
    ...(user.preferences as Partial<Preferences>),
    ...prefs,
  };
  return prisma.user.update({
    where: { id: user.id },
    data: { preferences: merged as unknown as Prisma.InputJsonValue },
  });
}

export async function changePassword(
  userId: string,
  tenantId: string,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const user = await getUser(userId, tenantId);
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new HttpError(400, "INVALID_PASSWORD", "Current password is incorrect.");
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(newPassword, 10) },
  });
}

/* ---------- Password reset (DB-persisted, one-time, 1 h expiry) ---------- */

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Creates a one-time reset token for the user (only the sha256 hash is stored)
 * and emails the reset link. Email failures are logged, never thrown — the
 * endpoint must not leak whether an account exists.
 */
export async function createResetToken(email: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
  });
  if (!user) {
    // Caller already guards, but never mint a token for an unknown email.
    throw new HttpError(404, "NOT_FOUND", "No account for that email.");
  }

  const token = randomBytes(32).toString("hex");
  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
    },
  });

  const link = `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/reset-password?token=${token}`;
  await sendEmail({
    to: user.email,
    subject: "Reset your Arken password",
    html: `<p>Hi ${user.name.split(" ")[0]},</p>
<p>We received a request to reset your Arken password. This link expires in 1 hour and can be used once:</p>
<p><a href="${link}">${link}</a></p>
<p>If you didn't request this, you can safely ignore this email.</p>`,
  });
  return token;
}

export async function resetPassword(token: string, password: string): Promise<void> {
  const entry = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: sha256(token) },
  });
  if (!entry || entry.usedAt !== null || entry.expiresAt <= new Date()) {
    throw new HttpError(400, "INVALID_RESET_TOKEN", "This reset link is invalid or has expired.");
  }
  // Mark used atomically (one-time use even under concurrent submits), then
  // update the password.
  const claimed = await prisma.passwordResetToken.updateMany({
    where: { id: entry.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count === 0) {
    throw new HttpError(400, "INVALID_RESET_TOKEN", "This reset link is invalid or has expired.");
  }
  await prisma.user.update({
    where: { id: entry.userId },
    data: { passwordHash: await bcrypt.hash(password, 10) },
  });
}

export async function findUserByEmail(email: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
}

/* ---------- Email verification (signup + email-change confirmation) ----------
 * One-time DB-persisted tokens (24 h). Only the sha256 hash is stored (same
 * shape as PasswordResetToken). newEmail=null => a signup-verification token;
 * newEmail=<addr> => an email-change confirmation token. Email failures are
 * logged by the caller, never allowed to break the triggering action. */

const EMAIL_VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

const INVALID_VERIFICATION_TOKEN = "This verification link is invalid or has expired.";

async function createEmailVerificationToken(
  userId: string,
  newEmail: string | null
): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await prisma.emailVerificationToken.create({
    data: {
      userId,
      tokenHash: sha256(token),
      newEmail,
      expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TOKEN_TTL_MS),
    },
  });
  return token;
}

async function sendSignupVerificationEmail(user: User): Promise<void> {
  const token = await createEmailVerificationToken(user.id, null);
  const link = `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/verify-email?token=${token}`;
  await sendEmail({
    to: user.email,
    subject: "Verify your Arken email",
    html: `<p>Hi ${user.name.split(" ")[0]},</p>
<p>Welcome to Arken. Confirm this email address to finish setting up your account. This link expires in 24 hours:</p>
<p><a href="${link}">${link}</a></p>
<p>If you didn't create an Arken account, you can safely ignore this email.</p>`,
  });
}

async function sendEmailChangeConfirmationEmail(user: User, newEmail: string): Promise<void> {
  const token = await createEmailVerificationToken(user.id, newEmail);
  const link = `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/verify-email-change?token=${token}`;
  await sendEmail({
    to: newEmail,
    subject: "Confirm your new Arken email",
    html: `<p>Hi ${user.name.split(" ")[0]},</p>
<p>Confirm this address to make it the email for your Arken account. This link expires in 24 hours:</p>
<p><a href="${link}">${link}</a></p>
<p>If you didn't request this change, you can safely ignore this email — your current email stays in place.</p>`,
  });
}

/** Re-send a signup verification link for the current (unverified) user. No-op
 * once the account is already verified. */
export async function resendVerification(userId: string, tenantId: string): Promise<void> {
  const user = await getUser(userId, tenantId);
  if (user.emailVerifiedAt) return;
  await sendSignupVerificationEmail(user);
}

/** Signup verification: stamps emailVerifiedAt and burns the token. */
export async function verifyEmail(token: string): Promise<User> {
  const entry = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash: sha256(token) },
  });
  // A signup token has newEmail === null; reject email-change tokens here.
  if (
    !entry ||
    entry.usedAt !== null ||
    entry.expiresAt <= new Date() ||
    entry.newEmail !== null
  ) {
    throw new HttpError(400, "INVALID_VERIFICATION_TOKEN", INVALID_VERIFICATION_TOKEN);
  }
  const claimed = await prisma.emailVerificationToken.updateMany({
    where: { id: entry.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count === 0) {
    throw new HttpError(400, "INVALID_VERIFICATION_TOKEN", INVALID_VERIFICATION_TOKEN);
  }
  return prisma.user.update({
    where: { id: entry.userId },
    data: { emailVerifiedAt: new Date() },
  });
}

/** Email-change confirmation: applies pendingEmail -> email (honoring the
 * unique constraint), clears pendingEmail, and burns the token. */
export async function verifyEmailChange(token: string): Promise<User> {
  const entry = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash: sha256(token) },
  });
  // An email-change token carries the target address in newEmail.
  if (
    !entry ||
    entry.usedAt !== null ||
    entry.expiresAt <= new Date() ||
    entry.newEmail === null
  ) {
    throw new HttpError(400, "INVALID_VERIFICATION_TOKEN", INVALID_VERIFICATION_TOKEN);
  }
  // The address may have been claimed by someone else since the change was
  // requested — check before burning the token so the user can retry.
  const existing = await prisma.user.findUnique({ where: { email: entry.newEmail } });
  if (existing && existing.id !== entry.userId) {
    throw new HttpError(409, "EMAIL_TAKEN", "That email address is already in use by another account.");
  }
  const claimed = await prisma.emailVerificationToken.updateMany({
    where: { id: entry.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count === 0) {
    throw new HttpError(400, "INVALID_VERIFICATION_TOKEN", INVALID_VERIFICATION_TOKEN);
  }
  try {
    return await prisma.user.update({
      where: { id: entry.userId },
      data: { email: entry.newEmail, pendingEmail: null, emailVerifiedAt: new Date() },
    });
  } catch (err) {
    // Lost a race for the same address (unique constraint).
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "EMAIL_TAKEN", "That email address is already in use by another account.");
    }
    throw err;
  }
}

/** Run gate: when EMAIL_VERIFICATION_ENFORCED is on, a tenant may only run
 * agents once its OWNER's email is verified. No-op by default. */
export async function assertTenantVerified(tenantId: string): Promise<void> {
  if (!config.EMAIL_VERIFICATION_ENFORCED) return;
  const owner = await prisma.user.findFirst({ where: { tenantId, role: Role.OWNER } });
  if (owner && owner.emailVerifiedAt === null) {
    throw new HttpError(403, "EMAIL_NOT_VERIFIED", "Verify your email before running agents.");
  }
}

/* ---------- Profile images ---------- */

export function deleteUploadFile(url: string | undefined): void {
  if (!url || !url.startsWith("/api/uploads/")) return;
  try {
    unlinkSync(join(config.UPLOADS_DIR, basename(url)));
  } catch {
    // Already gone.
  }
}

export async function setUserImage(
  userId: string,
  tenantId: string,
  field: "avatarUrl" | "coverUrl",
  url: string
): Promise<User> {
  const user = await getUser(userId, tenantId);
  deleteUploadFile(user[field]);
  return prisma.user.update({ where: { id: user.id }, data: { [field]: url } });
}

/* ---------- Account deletion ---------- */

export async function deleteAccount(userId: string, tenantId: string): Promise<void> {
  const user = await getUser(userId, tenantId);

  // A tenant with members must keep an OWNER: the last OWNER deleting their
  // own account would orphan the org, its members and any billing. Same
  // invariant as assertNotLastOwner in invitation.service (which guards the
  // remove-member path before calling this function).
  const memberCount = await prisma.user.count({ where: { tenantId } });
  if (user.role === Role.OWNER && memberCount > 1) {
    const otherOwners = await prisma.user.count({
      where: { tenantId, role: Role.OWNER, id: { not: user.id } },
    });
    if (otherOwners === 0) {
      throw new HttpError(
        400,
        "LAST_OWNER",
        "Transfer ownership before deleting your account — your organization has other members."
      );
    }
  }

  deleteUploadFile(user.avatarUrl);
  deleteUploadFile(user.coverUrl);

  // Tear down this user's workspaces (containers + volumes are best-effort).
  const workspaces = await prisma.workspace.findMany({
    where: { tenantId, userId: user.id },
  });
  for (const ws of workspaces) {
    if (ws.containerId) {
      await removeContainer(ws.containerId).catch((err) =>
        logger.warn({ err, workspaceId: ws.id }, "container cleanup failed")
      );
    }
    await removeVolume(ws.volumeName).catch(() => undefined);
  }
  await prisma.workspace.deleteMany({ where: { tenantId, userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });

  // The user was the tenant's only member: nothing in the schema cascades
  // from the last user to the tenant, so clean it up here (best-effort — the
  // account itself is already gone, a cleanup failure must not fail the request).
  if (memberCount === 1) {
    await cleanupEmptyTenant(tenantId);
  }
}

/**
 * Removes a now-empty tenant and its per-tenant resources. Subscription,
 * UsageRecord and Invitation rows cascade with the tenant; the automation
 * engine instance (TenantActivepieces) has no FK and is torn down explicitly.
 * If the tenant still has a live Stripe subscription we keep the row — Stripe
 * webhooks must stay resolvable and there is no cancellation helper yet.
 */
async function cleanupEmptyTenant(tenantId: string): Promise<void> {
  try {
    const subscription = await prisma.subscription.findUnique({ where: { tenantId } });
    if (subscription?.stripeSubscriptionId) {
      logger.warn(
        { tenantId, stripeSubscriptionId: subscription.stripeSubscriptionId },
        "tenant kept after last member deleted: live Stripe subscription needs manual cleanup"
      );
      return;
    }

    const ap = await prisma.tenantActivepieces.findUnique({ where: { tenantId } });
    if (ap) {
      if (ap.containerId) {
        await removeContainer(ap.containerId).catch((err) =>
          logger.warn({ err, tenantId }, "automation engine container cleanup failed")
        );
      }
      if (ap.volumeName) {
        await removeVolume(ap.volumeName).catch(() => undefined);
      }
      await prisma.tenantActivepieces.delete({ where: { id: ap.id } });
    }

    await prisma.tenant.delete({ where: { id: tenantId } });
  } catch (err) {
    logger.warn({ err, tenantId }, "tenant cleanup after last member deletion failed");
  }
}
