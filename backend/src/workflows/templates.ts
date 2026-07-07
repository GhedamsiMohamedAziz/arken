import { AgentType } from "@prisma/client";

export interface WorkflowTemplateStep {
  order: number;
  agentType: AgentType;
  inputTemplate: string;
}

export interface WorkflowTemplate {
  name: string;
  description: string;
  steps: WorkflowTemplateStep[];
}

/**
 * Seeded into every new workspace. `inputTemplate` supports exactly two
 * placeholders: {{input}} and {{previous.output}} (plain substitution).
 */
export const SHIP_FEATURE_TEMPLATE: WorkflowTemplate = {
  name: "Ship Feature",
  description:
    "Plan → implement → test → review a feature request, end to end, in this workspace.",
  steps: [
    {
      order: 1,
      agentType: AgentType.PLANNER,
      inputTemplate: [
        "Feature request:",
        "{{input}}",
        "",
        "Produce the implementation plan for this feature as described in your output contract.",
        "The developer, QA and reviewer agents that follow will work in this same /workspace.",
      ].join("\n"),
    },
    {
      order: 2,
      agentType: AgentType.DEVELOPER,
      inputTemplate: [
        "Implement the following plan in /workspace. Follow it step by step; if a step is",
        "impossible as written, adapt minimally and say so in your summary.",
        "",
        "Plan:",
        "{{previous.output}}",
      ].join("\n"),
    },
    {
      order: 3,
      agentType: AgentType.QA,
      inputTemplate: [
        "The developer just implemented a change in /workspace. Their summary:",
        "{{previous.output}}",
        "",
        "Write and execute tests that verify this work against its acceptance criteria.",
        "Report the pass/fail matrix and reproduction steps for any failure.",
      ].join("\n"),
    },
    {
      order: 4,
      agentType: AgentType.REVIEWER,
      inputTemplate: [
        "Review the change that was just implemented and tested in /workspace.",
        "",
        "QA report:",
        "{{previous.output}}",
        "",
        "Deliver your verdict (APPROVE or REQUEST CHANGES) with findings per your output contract.",
      ].join("\n"),
    },
  ],
};
