import { Notification } from "@prisma/client";
import { prisma } from "../prisma";

export interface PublicNotification {
  id: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}

function toPublic(n: Notification): PublicNotification {
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    read: n.read,
    createdAt: n.createdAt.toISOString(),
  };
}

export async function listNotifications(
  userId: string,
  tenantId: string
): Promise<{ notifications: PublicNotification[]; unread: number }> {
  const rows = await prisma.notification.findMany({
    where: { userId, tenantId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return {
    notifications: rows.map(toPublic),
    unread: rows.filter((n) => !n.read).length,
  };
}

export async function markAllRead(userId: string, tenantId: string): Promise<void> {
  await prisma.notification.updateMany({
    where: { userId, tenantId, read: false },
    data: { read: true },
  });
}

export async function notifyUser(
  userId: string,
  tenantId: string,
  title: string,
  body: string
): Promise<void> {
  await prisma.notification.create({
    data: { userId, tenantId, title, body },
  });
}

/** Notifies the owner of a workspace — used for background run/workflow/trigger events. */
export async function notifyWorkspaceOwner(
  workspaceId: string,
  title: string,
  body: string
): Promise<void> {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { userId: true, tenantId: true },
  });
  if (!ws) return;
  await prisma.notification
    .create({ data: { userId: ws.userId, tenantId: ws.tenantId, title, body: body.slice(0, 500) } })
    .catch(() => undefined);
}
