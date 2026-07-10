/**
 * One-command sales-demo tenant provisioner.
 *
 * `npm run seed:demo` creates (idempotently) a fully-populated "Acme Robotics
 * (Demo)" tenant so the dashboard looks ALIVE for a live pitch — populated
 * run history, a workflow with real executions, a pending approval, trigger
 * activity and cost data — without a single LLM call or Docker container.
 * Every row is synthetic and written directly with Prisma.
 *
 * Idempotency: the tenant + owner user are upserted (stable id/credentials
 * across runs); everything else under that tenant is deleted and recreated
 * on every run, strictly scoped to this tenant's id. No other tenant's rows
 * are ever touched.
 */
import { randomBytes } from "crypto";
import {
  AgentType,
  ApprovalKind,
  ApprovalStatus,
  HookProvider,
  Prisma,
  PrismaClient,
  Role,
  RunEventType,
  RunKind,
  RunStatus,
  TriggerRunStatus,
  TriggerType,
  WorkflowExecutionStatus,
  WorkspaceStatus,
} from "@prisma/client";
import { seedStarterCatalog } from "../src/marketplace/import";
import bcrypt from "bcryptjs";
import { AGENT_TEMPLATES } from "../src/agents/templates";
import { SHIP_FEATURE_TEMPLATE } from "../src/workflows/templates";

const prisma = new PrismaClient();

/* ---------- Identity ---------- */

const DEMO_TENANT_SLUG = "acme-robotics-demo";
const DEMO_TENANT_NAME = "Acme Robotics (Demo)";
const DEMO_EMAIL = "demo@arken.demo";
const DEMO_PASSWORD = "demo-arken-1";
const DEMO_OWNER_NAME = "Jordan Lee";
const WORKSPACE_NAME = "Product engineering";
const VOLUME_NAME = "demo-acme-robotics-vol";
// Matches DEFAULT_PRICING["claude-sonnet-5"] in src/llm/pricing.ts ($3/$15 per M).
const MODEL = "claude-sonnet-5";
const IN_PER_M = 3;
const OUT_PER_M = 15;

const DAY_MS = 24 * 60 * 60 * 1000;

function costUsdFor(inputTokens: number, outputTokens: number): number {
  const cost = (inputTokens * IN_PER_M) / 1e6 + (outputTokens * OUT_PER_M) / 1e6;
  return Math.round(cost * 1e6) / 1e6;
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick<T>(arr: readonly T[]): T {
  return arr[randomInt(0, arr.length - 1)];
}

/** A timestamp `daysAgo` days back, jittered within that day, always safely in the past. */
function pastTimestamp(daysAgo: number): Date {
  const base = Date.now() - daysAgo * DAY_MS;
  const jitter = randomInt(5 * 60_000, DAY_MS - 5 * 60_000);
  return new Date(base - jitter);
}

/* ---------- Content pools (varies run-to-run; row COUNTS never do) ---------- */

const INPUTS: Record<AgentType, string[]> = {
  [AgentType.PLANNER]: [
    "Feature request: let workspace owners export their run history as CSV from the Billing & Usage page.",
    "Feature request: add a 'retry' action on FAILED runs that re-submits the same input to the same agent.",
    "Feature request: surface per-agent success rate and median duration on the workspace overview.",
    "Feature request: allow a workflow step to branch on the previous step's exit code.",
    "Feature request: add Slack notifications when a workflow execution fails.",
  ],
  [AgentType.DEVELOPER]: [
    "Implement the CSV export endpoint (GET /api/runs/export) and wire the download button on the Runs page.",
    "Add a 'Retry' button to the run detail drawer that re-submits the same input to the same agent via POST /api/runs.",
    "Build the per-agent stats panel on the workspace overview using the existing /api/costs/summary data.",
    "Fix the workflow step branching bug: {{previous.exitCode}} is not substituted in inputTemplate.",
    "Wire Slack webhook notifications into notification.service.ts for failed workflow executions.",
    "Migrate the legacy /api/team endpoint to use the same pagination cursor pattern as /api/runs.",
    "Add rate limiting to the public webhook ingress in triggerdev/routes.ts (currently unbounded per token).",
  ],
  [AgentType.QA]: [
    "Write and run tests for the new CSV export endpoint: empty history, 10k+ rows, concurrent export requests.",
    "Test the run retry flow: idempotency key reuse, cancelled-run retry, retry of a run mid-flight.",
    "Verify the per-agent stats panel against known fixture data for rounding and timezone edge cases.",
    "Regression-test workflow step branching across all four Ship Feature template steps.",
    "Load-test the webhook ingress at 200 req/min and confirm the 60/min rate limit returns 429 cleanly.",
  ],
  [AgentType.REVIEWER]: [
    "Review the CSV export endpoint change against the acceptance criteria in the plan.",
    "Review the run retry implementation for idempotency-key correctness and cross-tenant isolation.",
    "Review the per-agent stats panel for N+1 queries against the CostLog table.",
    "Review the webhook rate-limiting change for correctness under concurrent bursts.",
  ],
  [AgentType.MARKETING]: [
    "Write a launch email announcing CSV export for the Billing & Usage page, aimed at existing Pro customers.",
    "Draft three variants of in-app copy for the new 'Retry run' button (concise, one sentence each).",
    "Write a one-page product brief on workflow branching for the sales deck, no invented metrics.",
    "Draft a changelog entry for the workspace overview stats panel.",
  ],
  [AgentType.CUSTOM]: ["Ad-hoc task."],
};

const OUTPUTS: Record<AgentType, string[]> = {
  [AgentType.PLANNER]: [
    "Plan: 4 steps — add the export query, stream CSV via a new route, add the download button, cache the last 24h. Risk: large exports may need pagination.",
    "Plan: 3 steps — add a retry endpoint, reuse the existing run-creation path, thread a new idempotency key. Risk: retries of workflow-step runs need special-casing.",
    "Plan: 3 steps — add an aggregate endpoint, a stats panel component, wire it into the overview grid. Risk: cost aggregation must stay tenant-scoped.",
  ],
  [AgentType.DEVELOPER]: [
    "Implemented GET /api/runs/export streaming CSV with tenant scoping; added the download button in RunsPage.tsx. Build is green.",
    "Added POST /api/runs/:id/retry, reusing createRun with a fresh idempotency key. Updated the run detail drawer.",
    "Added the per-agent stats panel sourced from /api/costs/summary?groupBy=agent; memoized on the client.",
    "Fixed the {{previous.exitCode}} substitution in template.ts; added a regression test.",
    "Wired Slack webhook delivery into notification.service.ts behind a new SLACK_WEBHOOK_URL env var.",
  ],
  [AgentType.QA]: [
    "12/12 tests passed: empty export, 10k-row export, concurrent requests, and CSV escaping for commas/quotes.",
    "9/9 tests passed for the retry flow, including idempotency-key reuse and mid-flight retry rejection (409).",
    "7/7 tests passed for the stats panel against fixture data, including a DST boundary case.",
  ],
  [AgentType.REVIEWER]: [
    "APPROVE. Implementation matches the plan; tenant scoping verified; no blockers found.",
    "APPROVE. One should-fix: extract the CSV writer into a shared helper for future reuse.",
    "APPROVE. Idempotency handling is correct under the concurrent-retry test; no blockers.",
  ],
  [AgentType.MARKETING]: [
    "Created launch-email-csv-export.md: subject line, 120-word body, single CTA to the Billing & Usage page.",
    "Created retry-button-copy.md with three concise variants ready for the design team to A/B test.",
    "Created workflow-branching-brief.md: goal, audience, key message, and a realistic 2-week rollout timeline.",
  ],
  [AgentType.CUSTOM]: ["Done."],
};

const FAILED_ERRORS = [
  "TypeError: Cannot read properties of undefined (reading 'workspaceId')\n    at exportRuns (src/services/run.service.ts:142:19)\n    at Layer.handle [as handle_request] (node_modules/express/lib/router/layer.js:95:5)",
  "3 of 15 tests failed:\n  ✗ retry > rejects retry of a QUEUED run (expected 409, got 500)\n  ✗ retry > preserves the original agentId\n  ✗ retry > new run gets a fresh idempotencyKey\nSee reproduction steps above.",
];

const TIMEOUT_MESSAGE =
  "Run exceeded the 10-minute execution timeout while running `npm test` in /workspace — the process did not exit before the deadline.";

const CANCELLED_MESSAGE = "Cancelled by user.";

const TRIGGER_ERRORS = [
  "Gmail API returned 401: token expired mid-poll.",
  "GitHub webhook signature verification failed (stale secret).",
  "Downstream workflow execution failed at step 3 — see execution history.",
];

const TOKEN_RANGES: Record<AgentType, { in: [number, number]; out: [number, number] }> = {
  [AgentType.PLANNER]: { in: [2_000, 15_000], out: [400, 2_500] },
  [AgentType.DEVELOPER]: { in: [15_000, 90_000], out: [800, 4_000] },
  [AgentType.QA]: { in: [8_000, 60_000], out: [300, 3_000] },
  [AgentType.REVIEWER]: { in: [10_000, 70_000], out: [200, 1_800] },
  [AgentType.MARKETING]: { in: [2_000, 10_000], out: [100, 1_500] },
  [AgentType.CUSTOM]: { in: [2_000, 10_000], out: [100, 1_000] },
};

const AGENT_WEIGHTED: AgentType[] = [
  AgentType.DEVELOPER,
  AgentType.DEVELOPER,
  AgentType.DEVELOPER,
  AgentType.QA,
  AgentType.QA,
  AgentType.PLANNER,
  AgentType.REVIEWER,
  AgentType.MARKETING,
];

/* ---------- Shared state populated by main() ---------- */

let tenantId: string;
let userId: string;
let workspaceId: string;
let agentByType: Map<AgentType, { id: string }>;

interface RunRecord {
  id: string;
  createdAt: Date;
  status: RunStatus;
  agentType: AgentType;
  agentId: string;
  kind: RunKind;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  errorMessage: string | null;
}

const allRuns: RunRecord[] = [];

/* ---------- Teardown (strictly scoped to this tenant's id) ---------- */

async function wipeDemoTenantData(id: string): Promise<void> {
  // Run must go first: RunEvent + CostLog cascade from it, and Agent cannot be
  // deleted while a Run still references it (required relation, no cascade).
  await prisma.run.deleteMany({ where: { tenantId: id } });
  // WorkflowExecution must go before Workflow (required relation, no cascade).
  await prisma.workflowExecution.deleteMany({ where: { tenantId: id } });
  await prisma.approval.deleteMany({ where: { tenantId: id } });
  await prisma.triggerRun.deleteMany({ where: { tenantId: id } });
  await prisma.workflow.deleteMany({ where: { tenantId: id } }); // cascades WorkflowStep
  await prisma.triggerHook.deleteMany({ where: { tenantId: id } });
  await prisma.triggerSchedule.deleteMany({ where: { tenantId: id } });
  await prisma.flow.deleteMany({ where: { tenantId: id } }); // cascades FlowRun
  await prisma.auditLog.deleteMany({ where: { tenantId: id } });
  await prisma.ssoConnection.deleteMany({ where: { tenantId: id } });
  await prisma.agent.deleteMany({ where: { tenantId: id } });
  await prisma.workspace.deleteMany({ where: { tenantId: id } });
}

/* ---------- Standalone runs ---------- */

interface RunSpec {
  agentType: AgentType;
  status: RunStatus;
  daysAgo: number;
}

function buildRunSpecs(): RunSpec[] {
  const specs: RunSpec[] = [
    // Deliberately placed near the top of the recency window so the demo's
    // "visible failure state" actually shows up without digging.
    { agentType: AgentType.DEVELOPER, status: RunStatus.FAILED, daysAgo: 0 },
    { agentType: AgentType.QA, status: RunStatus.FAILED, daysAgo: 5 },
    { agentType: AgentType.DEVELOPER, status: RunStatus.TIMEOUT, daysAgo: 1 },
    { agentType: AgentType.QA, status: RunStatus.TIMEOUT, daysAgo: 8 },
    { agentType: AgentType.DEVELOPER, status: RunStatus.CANCELLED, daysAgo: 2 },
  ];

  for (let i = 0; i < 25; i++) {
    specs.push({ agentType: pick(AGENT_WEIGHTED), status: RunStatus.SUCCEEDED, daysAgo: i % 14 });
  }

  return specs;
}

async function createStandaloneRun(spec: RunSpec): Promise<void> {
  const agent = agentByType.get(spec.agentType)!;
  const range = TOKEN_RANGES[spec.agentType];
  const inputTokens = randomInt(range.in[0], range.in[1]);
  let outputTokens = randomInt(range.out[0], range.out[1]);
  if (spec.status === RunStatus.TIMEOUT) outputTokens = randomInt(50, 500);
  if (spec.status === RunStatus.CANCELLED) outputTokens = randomInt(0, 200);

  const costUsd = costUsdFor(inputTokens, outputTokens);
  const createdAt = pastTimestamp(spec.daysAgo);
  const startedAt = new Date(createdAt.getTime() + randomInt(0, 3_000));
  const finishedAt = new Date(startedAt.getTime() + randomInt(5_000, 240_000));

  let output: string | null = null;
  let errorMessage: string | null = null;
  let exitCode: number | null = null;

  if (spec.status === RunStatus.SUCCEEDED) {
    output = pick(OUTPUTS[spec.agentType]);
    exitCode = 0;
  } else if (spec.status === RunStatus.FAILED) {
    errorMessage = pick(FAILED_ERRORS);
    exitCode = 1;
  } else if (spec.status === RunStatus.TIMEOUT) {
    errorMessage = TIMEOUT_MESSAGE;
  } else if (spec.status === RunStatus.CANCELLED) {
    errorMessage = CANCELLED_MESSAGE;
  }

  const run = await prisma.run.create({
    data: {
      tenantId,
      workspaceId,
      agentId: agent.id,
      status: spec.status,
      input: pick(INPUTS[spec.agentType]),
      output,
      errorMessage,
      exitCode,
      inputTokens,
      outputTokens,
      costUsd: new Prisma.Decimal(costUsd),
      kind: RunKind.SINGLE,
      startedAt,
      finishedAt,
      createdAt,
    },
  });

  await prisma.costLog.create({
    data: {
      tenantId,
      workspaceId,
      agentId: agent.id,
      runId: run.id,
      provider: "anthropic",
      model: MODEL,
      inputTokens,
      outputTokens,
      costUsd: new Prisma.Decimal(costUsd),
      createdAt: finishedAt,
    },
  });

  allRuns.push({
    id: run.id,
    createdAt,
    status: spec.status,
    agentType: spec.agentType,
    agentId: agent.id,
    kind: RunKind.SINGLE,
    inputTokens,
    outputTokens,
    costUsd,
    errorMessage,
  });
}

/* ---------- Workflow executions (reuses the SHIP_FEATURE_TEMPLATE steps seeded onto the workspace) ---------- */

const SHIP_FEATURE_INPUT =
  "Add a CSV export button to the Runs page, reusing the existing /api/runs endpoint and streaming the response so large histories don't need to be held in memory.";

async function createWorkflowExecutions(
  workflowId: string,
  steps: { order: number; agentType: AgentType }[]
): Promise<void> {
  const specs: Array<{ failAtStep: number | null; daysAgo: number }> = [
    { failAtStep: null, daysAgo: 3 },
    { failAtStep: null, daysAgo: 7 },
    { failAtStep: 3, daysAgo: 1 },
  ];

  for (const spec of specs) {
    const execCreatedAt = pastTimestamp(spec.daysAgo);

    const execution = await prisma.workflowExecution.create({
      data: {
        tenantId,
        workspaceId,
        workflowId,
        status: WorkflowExecutionStatus.RUNNING,
        input: SHIP_FEATURE_INPUT,
        startedAt: execCreatedAt,
        createdAt: execCreatedAt,
      },
    });

    let cursor = execCreatedAt;
    let totalIn = 0;
    let totalOut = 0;
    let totalCost = 0;
    let failedStepOrder: number | null = null;
    let errorMessage: string | null = null;
    let lastOutput: string | null = null;

    for (const step of steps) {
      const isFailingStep = spec.failAtStep === step.order;
      const agent = agentByType.get(step.agentType)!;
      const range = TOKEN_RANGES[step.agentType];
      const inputTokens = randomInt(range.in[0], range.in[1]);
      const outputTokens = isFailingStep
        ? randomInt(50, 400)
        : randomInt(range.out[0], range.out[1]);
      const costUsd = costUsdFor(inputTokens, outputTokens);
      const startedAt = new Date(cursor.getTime() + randomInt(1_000, 5_000));
      const finishedAt = new Date(startedAt.getTime() + randomInt(5_000, 180_000));
      cursor = finishedAt;

      const status = isFailingStep ? RunStatus.FAILED : RunStatus.SUCCEEDED;
      const output = isFailingStep ? null : pick(OUTPUTS[step.agentType]);
      const stepError = isFailingStep ? pick(FAILED_ERRORS) : null;

      const run = await prisma.run.create({
        data: {
          tenantId,
          workspaceId,
          agentId: agent.id,
          status,
          input: pick(INPUTS[step.agentType]),
          output,
          errorMessage: stepError,
          exitCode: isFailingStep ? 1 : 0,
          inputTokens,
          outputTokens,
          costUsd: new Prisma.Decimal(costUsd),
          kind: RunKind.WORKFLOW_STEP,
          workflowExecutionId: execution.id,
          stepOrder: step.order,
          startedAt,
          finishedAt,
          createdAt: startedAt,
        },
      });

      await prisma.costLog.create({
        data: {
          tenantId,
          workspaceId,
          agentId: agent.id,
          runId: run.id,
          provider: "anthropic",
          model: MODEL,
          inputTokens,
          outputTokens,
          costUsd: new Prisma.Decimal(costUsd),
          createdAt: finishedAt,
        },
      });

      allRuns.push({
        id: run.id,
        createdAt: startedAt,
        status,
        agentType: step.agentType,
        agentId: agent.id,
        kind: RunKind.WORKFLOW_STEP,
        inputTokens,
        outputTokens,
        costUsd,
        errorMessage: stepError,
      });

      totalIn += inputTokens;
      totalOut += outputTokens;
      totalCost += costUsd;

      if (isFailingStep) {
        failedStepOrder = step.order;
        errorMessage = stepError;
        break; // fail-fast, matching the real engine — later steps never run
      }
      lastOutput = output;
    }

    const finalStatus =
      failedStepOrder !== null ? WorkflowExecutionStatus.FAILED : WorkflowExecutionStatus.SUCCEEDED;

    await prisma.workflowExecution.update({
      where: { id: execution.id },
      data: {
        status: finalStatus,
        output: finalStatus === WorkflowExecutionStatus.SUCCEEDED ? lastOutput : null,
        errorMessage,
        failedStepOrder,
        currentStepOrder: null,
        totalInputTokens: totalIn,
        totalOutputTokens: totalOut,
        totalCostUsd: new Prisma.Decimal(Math.round(totalCost * 1e6) / 1e6),
        finishedAt: cursor,
      },
    });
  }
}

/* ---------- Approvals ---------- */

async function createApprovals(workflowId: string, workflowName: string): Promise<void> {
  const now = Date.now();

  const context = (stepOrder: number, agentType: AgentType, preview: string) => ({
    workflowId,
    workflowName,
    stepOrder,
    agentType,
    inputPreview: preview.slice(0, 500),
  });

  // PENDING — created 4h ago, expires in 20h (24h TTL matching the real engine).
  await prisma.approval.create({
    data: {
      tenantId,
      workspaceId,
      kind: ApprovalKind.WORKFLOW_STEP,
      status: ApprovalStatus.PENDING,
      title: `Approve step 3 of workflow "${workflowName}"`,
      context: context(3, AgentType.QA, "The developer just implemented the CSV export endpoint. Write and execute tests against it."),
      expiresAt: new Date(now + 20 * 60 * 60 * 1000),
      createdAt: new Date(now - 4 * 60 * 60 * 1000),
    },
  });

  // Decided — APPROVED 5 days ago, resolved well inside its 24h window.
  const approvedCreatedAt = new Date(now - 5 * DAY_MS);
  await prisma.approval.create({
    data: {
      tenantId,
      workspaceId,
      kind: ApprovalKind.WORKFLOW_STEP,
      status: ApprovalStatus.APPROVED,
      title: `Approve step 3 of workflow "${workflowName}"`,
      context: context(3, AgentType.QA, "Verify the retry endpoint against the plan before it ships."),
      decidedById: userId,
      decidedAt: new Date(approvedCreatedAt.getTime() + 2 * 60 * 60 * 1000),
      expiresAt: new Date(approvedCreatedAt.getTime() + 24 * 60 * 60 * 1000),
      createdAt: approvedCreatedAt,
    },
  });

  // Decided — REJECTED 9 days ago.
  const rejectedCreatedAt = new Date(now - 9 * DAY_MS);
  await prisma.approval.create({
    data: {
      tenantId,
      workspaceId,
      kind: ApprovalKind.WORKFLOW_STEP,
      status: ApprovalStatus.REJECTED,
      title: `Approve step 3 of workflow "${workflowName}"`,
      context: context(3, AgentType.MARKETING, "Ship the marketing copy without legal review of the pricing claims."),
      decidedById: userId,
      decidedAt: new Date(rejectedCreatedAt.getTime() + 6 * 60 * 60 * 1000),
      expiresAt: new Date(rejectedCreatedAt.getTime() + 24 * 60 * 60 * 1000),
      createdAt: rejectedCreatedAt,
    },
  });
}

/* ---------- Trigger hooks, schedule, and delivery history ---------- */

async function createTriggers(
  workflowId: string
): Promise<{ gmailHookId: string; githubHookId: string; scheduleId: string }> {
  const gmailHook = await prisma.triggerHook.create({
    data: {
      tenantId,
      workspaceId,
      agentId: agentByType.get(AgentType.PLANNER)!.id,
      name: "gmail-inbox",
      source: TriggerType.GMAIL,
      provider: HookProvider.GMAIL,
      token: `wht_demo_${randomBytes(24).toString("base64url")}`,
      inputTemplate: "Triage this inbound email and turn it into an implementation plan:\n\n{{payload}}",
    },
  });

  const githubHook = await prisma.triggerHook.create({
    data: {
      tenantId,
      workspaceId,
      workflowId,
      name: "github-issues",
      source: TriggerType.GITHUB,
      provider: HookProvider.GITHUB,
      token: `wht_demo_${randomBytes(24).toString("base64url")}`,
      inputTemplate: "{{payload}}",
    },
  });

  const schedule = await prisma.triggerSchedule.create({
    data: {
      tenantId,
      workspaceId,
      workflowId,
      name: "weekday-planning",
      cron: "0 9 * * 1-5",
      input: "Daily backlog grooming: review open feature requests and refresh the implementation plan.",
    },
  });

  return { gmailHookId: gmailHook.id, githubHookId: githubHook.id, scheduleId: schedule.id };
}

/**
 * Installs a couple of Marketplace templates as native Flows so the demo's
 * Flows/Marketplace surfaces are populated. Mirrors the install service but
 * writes directly (clean names, no random suffix). Seeds the starter catalog
 * first so the marketplace gallery + these flows both exist.
 */
async function createFlows(): Promise<number> {
  await seedStarterCatalog();
  const picks = ["starter:github-issue-triage", "starter:daily-standup-digest"];
  let count = 0;
  for (const externalId of picks) {
    const tpl = await prisma.marketplaceTemplate.findUnique({ where: { externalId } });
    if (!tpl) continue;
    const def = tpl.definition as unknown as {
      trigger?: { type?: string; piece?: string; settings?: { cron?: string; timezone?: string } };
    };
    const flow = await prisma.flow.create({
      data: {
        tenantId,
        workspaceId,
        name: tpl.name,
        description: tpl.description,
        definition: tpl.definition as object,
        templateId: tpl.id,
      },
    });
    const name = tpl.name.slice(0, 50);
    if (def.trigger?.type === "cron") {
      await prisma.triggerSchedule.create({
        data: {
          tenantId,
          workspaceId,
          flowId: flow.id,
          name,
          cron: def.trigger.settings?.cron ?? "0 9 * * *",
          timezone: def.trigger.settings?.timezone ?? "UTC",
          input: "{{payload}}",
        },
      });
    } else {
      const source = def.trigger?.piece === "github" ? TriggerType.GITHUB : TriggerType.WEBHOOK;
      await prisma.triggerHook.create({
        data: {
          tenantId,
          workspaceId,
          flowId: flow.id,
          name,
          source,
          provider: source === TriggerType.GITHUB ? HookProvider.GITHUB : HookProvider.GENERIC,
          token: `wht_demo_${randomBytes(24).toString("base64url")}`,
          inputTemplate: "{{payload}}",
        },
      });
    }
    count++;
  }
  return count;
}

/** Seeds a realistic governance history for the Organization → Audit log. */
async function createAuditLog(actorUserId: string): Promise<number> {
  const now = Date.now();
  const H = 3_600_000;
  const entries: Array<{
    action: string;
    targetType: string;
    targetLabel: string | null;
    metadata: Prisma.InputJsonValue | undefined;
    ago: number;
  }> = [
    { action: "org.renamed", targetType: "org", targetLabel: "Acme Robotics (Demo)", metadata: { from: "Acme Robotics", to: "Acme Robotics (Demo)" }, ago: 120 * H },
    { action: "workspace.created", targetType: "workspace", targetLabel: "Product engineering", metadata: undefined, ago: 96 * H },
    { action: "member.invited", targetType: "invitation", targetLabel: "sam@acme.co", metadata: { role: "ADMIN" }, ago: 72 * H },
    { action: "member.role_changed", targetType: "user", targetLabel: "sam@acme.co", metadata: { role: "MEMBER" }, ago: 30 * H },
    { action: "invitation.revoked", targetType: "invitation", targetLabel: null, metadata: undefined, ago: 6 * H },
  ];
  for (const e of entries) {
    await prisma.auditLog.create({
      data: {
        tenantId,
        actorUserId,
        actorEmail: DEMO_EMAIL,
        action: e.action,
        targetType: e.targetType,
        targetLabel: e.targetLabel,
        metadata: e.metadata,
        createdAt: new Date(now - e.ago),
      },
    });
  }
  return entries.length;
}

function samplePayloadFor(type: TriggerType): Prisma.InputJsonValue {
  if (type === TriggerType.GMAIL) {
    return { from: "sales@partner.example.com", subject: "Re: integration timeline", snippet: "Can we get an ETA on the CSV export feature?" };
  }
  if (type === TriggerType.GITHUB) {
    return { action: "opened", issue: { number: randomInt(100, 999), title: "Runs page: allow exporting history as CSV" } };
  }
  return { scheduledFor: new Date().toISOString(), reason: "weekday 9am cron" };
}

async function createTriggerRuns(ids: {
  gmailHookId: string;
  githubHookId: string;
  scheduleId: string;
}): Promise<void> {
  const sources: Array<{ type: TriggerType; source: string; hookId: string | null; scheduleId: string | null }> = [
    { type: TriggerType.GMAIL, source: "gmail:gmail-inbox", hookId: ids.gmailHookId, scheduleId: null },
    { type: TriggerType.GITHUB, source: "github:github-issues", hookId: ids.githubHookId, scheduleId: null },
    { type: TriggerType.CRON, source: "cron:weekday-planning", hookId: null, scheduleId: ids.scheduleId },
  ];

  // 7 successes, 3 failures — "mixed success/failed" per the demo spec.
  const statuses: TriggerRunStatus[] = [
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.SUCCESS,
    TriggerRunStatus.FAILED,
    TriggerRunStatus.FAILED,
    TriggerRunStatus.FAILED,
  ];

  for (let i = 0; i < statuses.length; i++) {
    const src = sources[i % sources.length];
    const status = statuses[i];
    const createdAt = new Date(Date.now() - randomInt(0, 7 * DAY_MS));
    const startedAt = new Date(createdAt.getTime() + randomInt(200, 2_000));
    const finishedAt = new Date(startedAt.getTime() + randomInt(1_000, 15_000));

    await prisma.triggerRun.create({
      data: {
        tenantId,
        workspaceId,
        triggerType: src.type,
        source: src.source,
        status,
        dispatchKey: `demo-${i}-${createdAt.getTime()}-${randomBytes(4).toString("hex")}`,
        payloadSummary: samplePayloadFor(src.type),
        hookId: src.hookId,
        scheduleId: src.scheduleId,
        errorMessage: status === TriggerRunStatus.FAILED ? pick(TRIGGER_ERRORS) : null,
        startedAt,
        finishedAt,
        createdAt,
      },
    });
  }
}

/* ---------- RunEvents for the most recent runs ---------- */

async function createRunEventsForRecent(runs: RunRecord[]): Promise<void> {
  const recent = [...runs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 8);

  for (const r of recent) {
    const base = r.createdAt.getTime();
    let seq = 1;
    const rows: Prisma.RunEventCreateManyInput[] = [];

    const push = (type: RunEventType, payload: Record<string, unknown>, offsetMs: number) => {
      rows.push({
        tenantId,
        workspaceId,
        runId: r.id,
        seq: seq++,
        type,
        payload: payload as Prisma.InputJsonValue,
        createdAt: new Date(base + offsetMs),
      });
    };

    push(
      RunEventType.RUN_STARTED,
      { agentId: r.agentId, agentType: r.agentType, model: MODEL, kind: r.kind },
      0
    );
    push(RunEventType.RUN_PROGRESS, { message: "Reading /workspace to understand the existing code before making changes." }, 400);
    push(
      RunEventType.TOOL_CALL,
      {
        server: "filesystem",
        tool: "read_file",
        argsSummary: "path=/workspace/src",
        success: true,
        durationMs: randomInt(20, 300),
        resultBytes: randomInt(200, 20_000),
      },
      900
    );
    if (r.agentType === AgentType.DEVELOPER) {
      push(RunEventType.FILE_WRITE, { path: "/workspace/src/routes/runs.ts", bytes: randomInt(500, 6_000) }, 1_500);
    }
    push(
      RunEventType.LLM_CALL,
      {
        provider: "anthropic",
        model: MODEL,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd: r.costUsd,
        durationMs: randomInt(2_000, 60_000),
      },
      2_200
    );

    if (r.status === RunStatus.SUCCEEDED) {
      push(
        RunEventType.RUN_COMPLETED,
        {
          exitCode: 0,
          outputChars: randomInt(200, 4_000),
          totals: { inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd },
        },
        3_000
      );
    } else {
      const reason = r.status === RunStatus.TIMEOUT ? "TIMEOUT" : r.status === RunStatus.CANCELLED ? "CANCELLED" : "ERROR";
      push(RunEventType.RUN_FAILED, { reason, errorMessage: r.errorMessage ?? "Run failed." }, 3_000);
    }

    await prisma.runEvent.createMany({ data: rows });
  }
}

/* ---------- Main ---------- */

async function main(): Promise<void> {
  for (const t of AGENT_TEMPLATES) {
    if (!t.name || !t.model || t.systemPrompt.split("\n").length < 10) {
      throw new Error(`Agent template ${t.type} is incomplete`);
    }
  }

  const tenant = await prisma.tenant.upsert({
    where: { slug: DEMO_TENANT_SLUG },
    update: { name: DEMO_TENANT_NAME },
    create: { name: DEMO_TENANT_NAME, slug: DEMO_TENANT_SLUG },
  });
  tenantId = tenant.id;

  // Put the demo on a TEAM plan so entitlement gates (audit, rbac, remoteMcp)
  // pass — the demo showcases the governance surface, and TEAM includes audit.
  // Without an explicit subscription the tenant falls back to implicit FREE and
  // its own seeded audit log would 402 once enforcement is on.
  await prisma.subscription.upsert({
    where: { tenantId: tenant.id },
    update: { plan: "TEAM", status: "ACTIVE" },
    create: { tenantId: tenant.id, plan: "TEAM", status: "ACTIVE", currentPeriodStart: new Date() },
  });

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    // Verified so the demo tenant is never gated by EMAIL_VERIFICATION_ENFORCED.
    update: {
      passwordHash,
      tenantId: tenant.id,
      role: Role.OWNER,
      name: DEMO_OWNER_NAME,
      emailVerifiedAt: new Date(),
    },
    create: {
      tenantId: tenant.id,
      email: DEMO_EMAIL,
      passwordHash,
      role: Role.OWNER,
      name: DEMO_OWNER_NAME,
      emailVerifiedAt: new Date(),
    },
  });
  userId = user.id;

  console.log(`Tenant "${tenant.slug}" (${tenant.id}) — wiping previous demo data...`);
  await wipeDemoTenantData(tenant.id);

  const workspace = await prisma.workspace.create({
    data: {
      tenantId: tenant.id,
      userId: user.id,
      name: WORKSPACE_NAME,
      status: WorkspaceStatus.STOPPED, // no real container — hard rule: no Docker
      volumeName: VOLUME_NAME,
      lastActiveAt: new Date(Date.now() - randomInt(1, 6) * 60 * 60 * 1000),
      agents: {
        create: AGENT_TEMPLATES.map((t) => ({
          tenantId: tenant.id,
          type: t.type,
          name: t.name,
          model: t.model,
          systemPrompt: t.systemPrompt,
        })),
      },
      workflows: {
        create: [
          {
            tenantId: tenant.id,
            name: SHIP_FEATURE_TEMPLATE.name,
            description: SHIP_FEATURE_TEMPLATE.description,
            steps: {
              create: SHIP_FEATURE_TEMPLATE.steps.map((s) => ({
                order: s.order,
                agentType: s.agentType,
                inputTemplate: s.inputTemplate,
              })),
            },
          },
        ],
      },
    },
    include: { agents: true, workflows: { include: { steps: true } } },
  });
  workspaceId = workspace.id;
  agentByType = new Map(workspace.agents.map((a) => [a.type, { id: a.id }]));

  const workflow = workspace.workflows[0];
  const steps = [...workflow.steps].sort((a, b) => a.order - b.order);

  console.log(`Workspace "${workspace.name}" (${workspace.id}) with ${workspace.agents.length} agents.`);

  console.log("Seeding ~30 standalone runs across the past 14 days...");
  for (const spec of buildRunSpecs()) {
    await createStandaloneRun(spec);
  }

  console.log(`Seeding 3 executions of workflow "${workflow.name}"...`);
  await createWorkflowExecutions(
    workflow.id,
    steps.map((s) => ({ order: s.order, agentType: s.agentType }))
  );

  console.log("Seeding approvals (1 pending, 2 decided)...");
  await createApprovals(workflow.id, workflow.name);

  console.log("Seeding trigger hooks, schedule, and delivery history...");
  const triggerIds = await createTriggers(workflow.id);
  await createTriggerRuns(triggerIds);

  console.log(`Seeding RunEvents for the ${Math.min(8, allRuns.length)} most recent runs...`);
  await createRunEventsForRecent(allRuns);

  console.log("Seeding Marketplace catalog + installing demo showcase flows...");
  const flowCount = await createFlows();

  console.log("Seeding audit log (governance history)...");
  const auditCount = await createAuditLog(user.id);

  const [runCount, execCount, approvalCount, hookCount, scheduleCount, triggerRunCount, costLogCount, eventCount] =
    await Promise.all([
      prisma.run.count({ where: { tenantId: tenant.id } }),
      prisma.workflowExecution.count({ where: { tenantId: tenant.id } }),
      prisma.approval.count({ where: { tenantId: tenant.id } }),
      prisma.triggerHook.count({ where: { tenantId: tenant.id } }),
      prisma.triggerSchedule.count({ where: { tenantId: tenant.id } }),
      prisma.triggerRun.count({ where: { tenantId: tenant.id } }),
      prisma.costLog.count({ where: { tenantId: tenant.id } }),
      prisma.runEvent.count({ where: { tenantId: tenant.id } }),
    ]);

  console.log("");
  console.log("Demo tenant provisioned:");
  console.log(`  tenant:      ${tenant.name} (${tenant.id})`);
  console.log(`  workspace:   ${workspace.name} (${workspace.id})`);
  console.log(`  runs:        ${runCount}`);
  console.log(`  executions:  ${execCount}`);
  console.log(`  approvals:   ${approvalCount}`);
  console.log(`  hooks:       ${hookCount}`);
  console.log(`  schedules:   ${scheduleCount}`);
  console.log(`  flows:       ${flowCount}`);
  console.log(`  auditLog:    ${auditCount}`);
  console.log(`  triggerRuns: ${triggerRunCount}`);
  console.log(`  costLogs:    ${costLogCount}`);
  console.log(`  runEvents:   ${eventCount}`);
  console.log("");
  console.log("Login:");
  console.log(`  email:    ${DEMO_EMAIL}`);
  console.log(`  password: ${DEMO_PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
