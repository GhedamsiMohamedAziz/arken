import { Agent, AgentType } from "@prisma/client";
import { prisma } from "../prisma";
import { HttpError, notFound } from "../middleware/error";
import { getEnabledModels } from "../llm/pricing";
import { getWorkspace } from "./workspace.service";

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
  type: AgentType;
  name: string;
  model: string;
  systemPrompt: string;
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
