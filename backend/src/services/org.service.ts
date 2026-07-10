import { prisma } from "../prisma";
import { notFound } from "../middleware/error";

/**
 * Organization (tenant) settings — the org-level counterpart to the personal
 * account. Read by anyone in the tenant; only the OWNER may rename it (enforced
 * by requireRole at the route).
 */

export interface PublicOrg {
  id: string;
  name: string;
  slug: string;
  plan: string;
  seats: number;
  memberCount: number;
  workspaceCount: number;
  createdAt: string;
}

export async function getOrg(tenantId: string): Promise<PublicOrg> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    include: {
      subscription: true,
      _count: { select: { users: true, workspaces: true } },
    },
  });
  if (!tenant) throw notFound();
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    plan: tenant.subscription?.plan ?? "FREE",
    seats: tenant.subscription?.seats ?? 1,
    memberCount: tenant._count.users,
    workspaceCount: tenant._count.workspaces,
    createdAt: tenant.createdAt.toISOString(),
  };
}

export async function updateOrg(tenantId: string, input: { name: string }): Promise<PublicOrg> {
  await prisma.tenant.update({ where: { id: tenantId }, data: { name: input.name } });
  return getOrg(tenantId);
}
