import { Agent, AgentType, WorkspaceStatus } from "@prisma/client";
import { prisma } from "../prisma";
import { HttpError, notFound } from "../middleware/error";
import { getEnabledModels } from "../llm/pricing";
import { AGENT_TEMPLATES } from "../agents/templates";
import { getWorkspace } from "./workspace.service";

/** The seeded default prompt for a template-backed agent type ('' for CUSTOM). */
function defaultPromptFor(type: AgentType): string {
  return AGENT_TEMPLATES.find((t) => t.type === type)?.systemPrompt ?? "";
}

/**
 * An agent's model must exist AND be enabled in the ModelPricing catalog —
 * otherwise its runs would hit the gateway's UNKNOWN_MODEL gate (or a
 * disabled, unpriced model). 422 lists the valid options.
 */
async function assertValidModel(model: string): Promise<void> {
  const validModels = await getEnabledModels();
  if (!validModels.includes(model)) {
    throw new HttpError(
      422,
      "UNKNOWN_MODEL",
      `Model "${model}" is not available. Valid models: ${validModels.join(", ")}.`
    );
  }
}

export interface PublicAgent {
  id: string;
  workspaceId: string;
  /** Set only by the tenant-wide list (listAllAgents) so the UI can show the
   *  owning workspace; omitted on per-workspace endpoints. */
  workspaceName?: string;
  type: AgentType;
  name: string;
  model: string;
  systemPrompt: string;
  /** Seeded default prompt for this agent's type ('' for CUSTOM) — enables
   *  "Reset to default" without ever auto-overwriting a customer's edits. */
  defaultSystemPrompt: string;
  createdAt: string;
}

export function toPublicAgent(agent: Agent): PublicAgent {
  return {
    id: agent.id,
    workspaceId: agent.workspaceId,
    type: agent.type,
    name: agent.name,
    model: agent.model,
    systemPrompt: agent.systemPrompt,
    defaultSystemPrompt: defaultPromptFor(agent.type),
    createdAt: agent.createdAt.toISOString(),
  };
}

export async function listAgents(
  tenantId: string,
  workspaceId: string
): Promise<PublicAgent[]> {
  await getWorkspace(tenantId, workspaceId); // 404 on cross-tenant access
  const rows = await prisma.agent.findMany({
    where: { tenantId, workspaceId },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(toPublicAgent);
}

/**
 * Every agent across all of the tenant's (non-deleted) workspaces, each carrying
 * its owning workspace's name. Powers the "All workspaces" agents view.
 */
export async function listAllAgents(tenantId: string): Promise<PublicAgent[]> {
  const rows = await prisma.agent.findMany({
    where: { tenantId, workspace: { status: { not: WorkspaceStatus.DELETED } } },
    orderBy: { createdAt: "asc" },
    include: { workspace: { select: { name: true } } },
  });
  return rows.map((agent) => ({
    ...toPublicAgent(agent),
    workspaceName: agent.workspace.name,
  }));
}

export async function getAgent(tenantId: string, agentId: string): Promise<Agent> {
  const agent = await prisma.agent.findFirst({ where: { id: agentId, tenantId } });
  if (!agent) throw notFound();
  return agent;
}

export async function updateAgent(
  tenantId: string,
  agentId: string,
  fields: { name?: string; model?: string; systemPrompt?: string }
): Promise<PublicAgent> {
  const agent = await getAgent(tenantId, agentId);
  if (fields.model !== undefined) await assertValidModel(fields.model.trim());
  const updated = await prisma.agent.update({
    where: { id: agent.id },
    data: {
      ...(fields.name !== undefined ? { name: fields.name.trim() } : {}),
      ...(fields.model !== undefined ? { model: fields.model.trim() } : {}),
      ...(fields.systemPrompt !== undefined ? { systemPrompt: fields.systemPrompt } : {}),
    },
  });
  return toPublicAgent(updated);
}

export async function deleteAgent(tenantId: string, agentId: string): Promise<void> {
  const agent = await getAgent(tenantId, agentId);
  const runCount = await prisma.run.count({ where: { agentId: agent.id } });
  if (runCount > 0) {
    throw new HttpError(
      409,
      "CONFLICT",
      "This agent has run history and cannot be deleted (kept for traceability). Disable it by removing its workflow steps instead."
    );
  }
  await prisma.agent.delete({ where: { id: agent.id } });
}

export async function createAgent(
  tenantId: string,
  workspaceId: string,
  input: { name: string; model: string; systemPrompt: string; type?: AgentType }
): Promise<PublicAgent> {
  await getWorkspace(tenantId, workspaceId);
  await assertValidModel(input.model);
  const agent = await prisma.agent.create({
    data: {
      tenantId,
      workspaceId,
      type: input.type ?? AgentType.CUSTOM,
      name: input.name,
      model: input.model,
      systemPrompt: input.systemPrompt,
    },
  });
  return toPublicAgent(agent);
}
