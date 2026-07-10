import {
  Agent,
  AgentType,
  Prisma,
  Workflow,
  WorkflowExecutionStatus,
  WorkflowStep,
} from "@prisma/client";
import { prisma } from "../prisma";
import { config } from "../config";
import { HttpError, notFound } from "../middleware/error";
import { getWorkspace } from "../services/workspace.service";
import { AGENT_TEMPLATES } from "../agents/templates";
import { findUnknownPlaceholders } from "./template";

export type StepOperator =
  | "contains"
  | "not_contains"
  | "equals"
  | "not_equals"
  | "is_empty"
  | "is_not_empty";

/** C4: skip predicate for a workflow step. */
export interface StepCondition {
  source: "previous" | "input";
  operator: StepOperator;
  value?: string;
}

export interface StepInput {
  order: number;
  agentType: AgentType;
  inputTemplate: string;
  /** B6: pause the execution on this step until an ADMIN+ approves. */
  requiresApproval?: boolean;
  /** C4: only run this step when the predicate holds; else skip it. */
  condition?: StepCondition | null;
}

export interface PublicWorkflow {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  createdAt: string;
  steps: Array<{
    order: number;
    agentType: AgentType;
    inputTemplate: string;
    requiresApproval: boolean;
    condition: StepCondition | null;
  }>;
}

type WorkflowWithSteps = Workflow & { steps: WorkflowStep[] };

export function toPublicWorkflow(wf: WorkflowWithSteps): PublicWorkflow {
  return {
    id: wf.id,
    workspaceId: wf.workspaceId,
    name: wf.name,
    description: wf.description,
    createdAt: wf.createdAt.toISOString(),
    steps: [...wf.steps]
      .sort((a, b) => a.order - b.order)
      .map((s) => ({
        order: s.order,
        agentType: s.agentType,
        inputTemplate: s.inputTemplate,
        requiresApproval: s.requiresApproval,
        condition: (s.condition as StepCondition | null) ?? null,
      })),
  };
}

export function validateSteps(steps: StepInput[]): void {
  if (steps.length < 1 || steps.length > config.WORKFLOW_MAX_STEPS) {
    throw new HttpError(
      422,
      "VALIDATION_ERROR",
      `A workflow needs 1 to ${config.WORKFLOW_MAX_STEPS} steps.`
    );
  }
  const orders = [...steps].map((s) => s.order).sort((a, b) => a - b);
  for (let i = 0; i < orders.length; i++) {
    if (orders[i] !== i + 1) {
      throw new HttpError(422, "VALIDATION_ERROR", "Step orders must be contiguous from 1.");
    }
  }
  for (const step of steps) {
    if (step.agentType === AgentType.CUSTOM) {
      throw new HttpError(
        422,
        "VALIDATION_ERROR",
        "Workflow steps must use a template agent type (not CUSTOM)."
      );
    }
    const unknown = findUnknownPlaceholders(step.inputTemplate);
    if (unknown.length > 0) {
      throw new HttpError(
        422,
        "VALIDATION_ERROR",
        `Unknown placeholder(s) ${unknown.join(", ")} — only {{input}} and {{previous.output}} are supported.`
      );
    }
  }
}

export async function createWorkflow(
  tenantId: string,
  workspaceId: string,
  input: { name: string; description?: string; steps: StepInput[] }
): Promise<PublicWorkflow> {
  await getWorkspace(tenantId, workspaceId); // 404 cross-tenant
  validateSteps(input.steps);

  try {
    const wf = await prisma.workflow.create({
      data: {
        tenantId,
        workspaceId,
        name: input.name,
        description: input.description ?? null,
        steps: {
          create: input.steps.map((s) => ({
            order: s.order,
            agentType: s.agentType,
            inputTemplate: s.inputTemplate,
            requiresApproval: s.requiresApproval ?? false,
            condition: s.condition ? (s.condition as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          })),
        },
      },
      include: { steps: true },
    });
    return toPublicWorkflow(wf);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "NAME_TAKEN", "A workflow with this name already exists.");
    }
    throw err;
  }
}

export async function listWorkflows(
  tenantId: string,
  workspaceId: string
): Promise<PublicWorkflow[]> {
  await getWorkspace(tenantId, workspaceId);
  const rows = await prisma.workflow.findMany({
    where: { tenantId, workspaceId },
    include: { steps: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(toPublicWorkflow);
}

export async function getWorkflow(
  tenantId: string,
  id: string
): Promise<WorkflowWithSteps> {
  const wf = await prisma.workflow.findFirst({
    where: { id, tenantId },
    include: { steps: true },
  });
  if (!wf) throw notFound();
  return wf;
}

export async function updateWorkflow(
  tenantId: string,
  id: string,
  input: { name?: string; description?: string; steps?: StepInput[] }
): Promise<PublicWorkflow> {
  const wf = await getWorkflow(tenantId, id); // 404 cross-tenant

  if (input.steps) validateSteps(input.steps); // pure — outside the transaction

  try {
    const updated = await prisma.$transaction(async (tx) => {
      // Executions read the workflow's steps live (incl. on resume), so replacing
      // them while a run is in flight would corrupt it. The active-execution
      // check is INSIDE the transaction with the step swap so they can't
      // interleave (a fully race-free guard would also row-lock the workflow on
      // the execution-create path — noted as a follow-up).
      if (input.steps) {
        const active = await tx.workflowExecution.count({
          where: {
            workflowId: wf.id,
            status: {
              in: [
                WorkflowExecutionStatus.PENDING,
                WorkflowExecutionStatus.RUNNING,
                WorkflowExecutionStatus.WAITING_APPROVAL,
              ],
            },
          },
        });
        if (active > 0) {
          throw new HttpError(
            409,
            "CONFLICT",
            "This workflow has a run in progress — wait for it to finish before editing its steps."
          );
        }
      }
      await tx.workflow.update({
        where: { id: wf.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description || null } : {}),
        },
      });
      if (input.steps) {
        // Replace the step set wholesale (orders are validated contiguous from 1).
        await tx.workflowStep.deleteMany({ where: { workflowId: wf.id } });
        await tx.workflowStep.createMany({
          data: input.steps.map((s) => ({
            workflowId: wf.id,
            order: s.order,
            agentType: s.agentType,
            inputTemplate: s.inputTemplate,
            requiresApproval: s.requiresApproval ?? false,
            condition: s.condition ? (s.condition as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          })),
        });
      }
      return tx.workflow.findFirstOrThrow({ where: { id: wf.id }, include: { steps: true } });
    });
    return toPublicWorkflow(updated);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "NAME_TAKEN", "A workflow with this name already exists.");
    }
    throw err;
  }
}

export async function deleteWorkflow(tenantId: string, id: string): Promise<void> {
  const wf = await getWorkflow(tenantId, id);
  const executions = await prisma.workflowExecution.count({ where: { workflowId: wf.id } });
  if (executions > 0) {
    throw new HttpError(
      409,
      "CONFLICT",
      "This workflow has executions and cannot be deleted (history is kept)."
    );
  }
  await prisma.workflow.delete({ where: { id: wf.id } });
}

/**
 * Resolves the workspace agent for a template agent type, lazily creating it
 * from the code templates for workspaces older than the type.
 */
export async function ensureAgentForType(
  tenantId: string,
  workspaceId: string,
  type: AgentType
): Promise<Agent> {
  const existing = await prisma.agent.findFirst({
    where: { tenantId, workspaceId, type },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  const template = AGENT_TEMPLATES.find((t) => t.type === type);
  if (!template) {
    throw new HttpError(422, "VALIDATION_ERROR", `No template exists for agent type ${type}.`);
  }
  return prisma.agent.create({
    data: {
      tenantId,
      workspaceId,
      type: template.type,
      name: template.name,
      model: template.model,
      systemPrompt: template.systemPrompt,
    },
  });
}
