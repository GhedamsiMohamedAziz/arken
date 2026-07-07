import { randomUUID } from "crypto";
import { unlinkSync } from "fs";
import { basename, join } from "path";
import bcrypt from "bcryptjs";
import { Prisma, Role, User } from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { logger } from "../logger";
import { HttpError } from "../middleware/error";
import { removeContainer, removeVolume } from "../lib/docker";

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

  return prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({ data: { name: orgName, slug } });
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
  if (fields.email !== undefined) {
    const email = fields.email.trim().toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing && existing.id !== user.id) {
      throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists.");
    }
    fields.email = email;
  }
  return prisma.user.update({
    where: { id: user.id },
    data: {
      ...(fields.name !== undefined ? { name: fields.name.trim() } : {}),
      ...(fields.email !== undefined ? { email: fields.email } : {}),
      ...(fields.title !== undefined ? { title: fields.title.trim() } : {}),
      ...(fields.bio !== undefined ? { bio: fields.bio.trim() } : {}),
    },
  });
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

/* ---------- Password reset (ephemeral, in-memory) ---------- */

const resetTokens = new Map<string, { email: string; expiresAt: number }>();

export function createResetToken(email: string): string {
  const token = randomUUID();
  resetTokens.set(token, {
    email: email.trim().toLowerCase(),
    expiresAt: Date.now() + 15 * 60 * 1000,
  });
  return token;
}

export async function resetPassword(token: string, password: string): Promise<void> {
  const entry = resetTokens.get(token);
  resetTokens.delete(token);
  const user =
    entry && entry.expiresAt > Date.now()
      ? await prisma.user.findUnique({ where: { email: entry.email } })
      : null;
  if (!user) {
    throw new HttpError(400, "INVALID_RESET_TOKEN", "This reset link is invalid or has expired.");
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(password, 10) },
  });
}

export async function findUserByEmail(email: string): Promise<User | null> {
  return prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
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
}
