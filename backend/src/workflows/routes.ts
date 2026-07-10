import { Router, Response } from "express";
import { AgentType, Role } from "@prisma/client";
import { z } from "zod";
import { AuthedRequest, requireAuth, requireRole } from "../middleware/auth";
import { validateBody, validateQuery } from "../middleware/error";
import { config } from "../config";
import {
  createWorkflow,
  deleteWorkflow,
  getWorkflow,
  listWorkflows,
  toPublicWorkflow,
  updateWorkflow,
} from "./workflow.service";
import {
  cancelExecution,
  createExecution,
  getExecution,
  listExecutions,
  retryExecution,
} from "./execution.service";

/* ---------- /api/workspaces/:id/workflows ---------- */

export const workspaceWorkflowsRouter = Router();
workspaceWorkflowsRouter.use(requireAuth);

// C4: optional skip predicate for a step.
const StepConditionSchema = z
  .object({
    source: z.enum(["previous", "input"]),
    operator: z.enum([
      "contains",
      "not_contains",
      "equals",
      "not_equals",
      "is_empty",
      "is_not_empty",
    ]),
    value: z.string().max(2000).optional(),
  })
  .nullish();

const CreateWorkflowSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional(),
  steps: z
    .array(
      z.object({
        order: z.number().int().min(1).max(config.WORKFLOW_MAX_STEPS),
        agentType: z.enum(AgentType),
        inputTemplate: z.string().trim().min(1).max(20_000),
        // B6: human-in-the-loop gate. The current UI never sends it — default false.
        requiresApproval: z.boolean().optional().default(false),
        condition: StepConditionSchema,
      })
    )
    .min(1)
    .max(config.WORKFLOW_MAX_STEPS),
});

workspaceWorkflowsRouter.post(
  "/:id/workflows",
  requireRole(Role.ADMIN),
  validateBody(CreateWorkflowSchema),
  async (req: AuthedRequest, res: Response) => {
    const workflow = await createWorkflow(req.auth!.tenantId, String(req.params.id), req.body);
    res.status(201).json({ workflow });
  }
);

workspaceWorkflowsRouter.get(
  "/:id/workflows",
  async (req: AuthedRequest, res: Response) => {
    res.json({ workflows: await listWorkflows(req.auth!.tenantId, String(req.params.id)) });
  }
);

/* ---------- /api/workflows ---------- */

export const workflowsRouter = Router();
workflowsRouter.use(requireAuth);

workflowsRouter.get("/:id", async (req: AuthedRequest, res: Response) => {
  const wf = await getWorkflow(req.auth!.tenantId, String(req.params.id));
  res.json({ workflow: toPublicWorkflow(wf) });
});

const UpdateWorkflowSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  steps: z
    .array(
      z.object({
        order: z.number().int().min(1).max(config.WORKFLOW_MAX_STEPS),
        agentType: z.enum(AgentType),
        inputTemplate: z.string().trim().min(1).max(20_000),
        requiresApproval: z.boolean().optional().default(false),
        condition: StepConditionSchema,
      })
    )
    .min(1)
    .max(config.WORKFLOW_MAX_STEPS)
    .optional(),
});

workflowsRouter.patch(
  "/:id",
  requireRole(Role.ADMIN),
  validateBody(UpdateWorkflowSchema),
  async (req: AuthedRequest, res: Response) => {
    const workflow = await updateWorkflow(req.auth!.tenantId, String(req.params.id), req.body);
    res.json({ workflow });
  }
);

workflowsRouter.delete("/:id", requireRole(Role.ADMIN), async (req: AuthedRequest, res: Response) => {
  await deleteWorkflow(req.auth!.tenantId, String(req.params.id));
  res.json({ message: "Workflow deleted." });
});

const CreateExecutionSchema = z.object({
  input: z.string().trim().min(1).max(100_000),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

workflowsRouter.post(
  "/:id/executions",
  validateBody(CreateExecutionSchema),
  async (req: AuthedRequest, res: Response) => {
    const { execution, replayed } = await createExecution(
      req.auth!.tenantId,
      String(req.params.id),
      req.body
    );
    res
      .status(replayed ? 200 : 202)
      .json({ executionId: execution.id, status: execution.status });
  }
);

/* ---------- /api/workflow-executions ---------- */

export const workflowExecutionsRouter = Router();
workflowExecutionsRouter.use(requireAuth);

const ListExecutionsSchema = z.object({
  workspaceId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

workflowExecutionsRouter.get(
  "/",
  validateQuery(ListExecutionsSchema),
  async (req: AuthedRequest, res: Response) => {
    const query = res.locals.query as z.infer<typeof ListExecutionsSchema>;
    res.json(await listExecutions(req.auth!.tenantId, query));
  }
);

workflowExecutionsRouter.get("/:id", async (req: AuthedRequest, res: Response) => {
  res.json({ execution: await getExecution(req.auth!.tenantId, String(req.params.id)) });
});

workflowExecutionsRouter.post("/:id/cancel", async (req: AuthedRequest, res: Response) => {
  res.json({ execution: await cancelExecution(req.auth!.tenantId, String(req.params.id)) });
});

// Retry a FAILED execution from its failed step (ADMIN+, since it spends runs).
workflowExecutionsRouter.post(
  "/:id/retry",
  requireRole(Role.ADMIN),
  async (req: AuthedRequest, res: Response) => {
    res.json({ execution: await retryExecution(req.auth!.tenantId, String(req.params.id)) });
  }
);
