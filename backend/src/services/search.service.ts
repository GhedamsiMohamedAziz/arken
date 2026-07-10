import { WorkspaceStatus } from "@prisma/client";
import { prisma } from "../prisma";

/**
 * Cross-entity quick search for the ⌘K palette. Tenant-scoped, name-matched,
 * capped per type. Returns a small, typed, ready-to-link result set — never raw
 * rows — so the palette can render + navigate directly.
 */

export interface SearchResult {
  type: "workspace" | "agent" | "workflow" | "flow";
  id: string;
  label: string;
  href: string;
}

export async function searchEntities(tenantId: string, q: string): Promise<SearchResult[]> {
  const query = q.trim();
  if (query.length < 2) return [];
  const like = { contains: query, mode: "insensitive" as const };

  const [workspaces, agents, workflows, flows] = await Promise.all([
    prisma.workspace.findMany({
      where: { tenantId, name: like, status: { not: WorkspaceStatus.DELETED } },
      take: 5,
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.agent.findMany({
      where: { tenantId, name: like },
      take: 5,
      select: { id: true, name: true, workspaceId: true },
      orderBy: { name: "asc" },
    }),
    prisma.workflow.findMany({
      where: { tenantId, name: like },
      take: 5,
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.flow.findMany({
      where: { tenantId, name: like },
      take: 5,
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const results: SearchResult[] = [];
  for (const w of workspaces)
    results.push({ type: "workspace", id: w.id, label: w.name, href: `/dashboard/workspaces/${w.id}` });
  for (const a of agents)
    results.push({ type: "agent", id: a.id, label: a.name, href: `/dashboard/agents?workspace=${a.workspaceId}` });
  for (const wf of workflows)
    results.push({ type: "workflow", id: wf.id, label: wf.name, href: `/dashboard/workflows` });
  for (const f of flows)
    results.push({ type: "flow", id: f.id, label: f.name, href: `/dashboard/flows/${f.id}` });
  return results;
}
