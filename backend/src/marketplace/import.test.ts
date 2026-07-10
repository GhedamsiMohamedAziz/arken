import { describe, it, expect } from "vitest";
import { normalizeApTemplate } from "./import";

describe("normalizeApTemplate", () => {
  it("flattens an Activepieces trigger→nextAction chain into ordered Arken steps", () => {
    const ap = {
      id: "tpl_123",
      name: "Gmail to Sheets",
      description: "Log new emails",
      tags: ["Productivity"],
      template: {
        trigger: {
          name: "trigger",
          type: "PIECE_TRIGGER",
          settings: { pieceName: "@activepieces/piece-gmail", triggerName: "new_email", input: { label: "INBOX" } },
          nextAction: {
            name: "step_1",
            displayName: "Insert row",
            type: "PIECE",
            settings: { pieceName: "@activepieces/piece-google-sheets", actionName: "insert_row", input: { values: "x" } },
            nextAction: {
              name: "step_2",
              displayName: "Branch",
              type: "BRANCH",
              settings: { input: { condition: "y" } },
            },
          },
        },
      },
    };

    const norm = normalizeApTemplate(ap);
    expect(norm.externalId).toBe("ap:tpl_123");
    expect(norm.name).toBe("Gmail to Sheets");
    expect(norm.category).toBe("Productivity");
    // Trigger: gmail piece → webhook
    expect(norm.definition.trigger).toMatchObject({ type: "webhook", piece: "gmail" });
    // Steps: piece slugs shortened; BRANCH → native condition
    expect(norm.definition.steps).toHaveLength(2);
    expect(norm.definition.steps[0]).toMatchObject({ id: "step_1", piece: "google-sheets", action: "insert_row" });
    expect(norm.definition.steps[1]).toMatchObject({ id: "step_2", piece: "branch" });
  });

  it("maps a github custom_api_call to a native http step with connection auth (no AP at runtime)", () => {
    const ap = {
      id: "tpl_gh",
      name: "List repos",
      template: {
        trigger: {
          name: "trigger",
          type: "PIECE_TRIGGER",
          settings: { pieceName: "@activepieces/piece-schedule", triggerName: "cron", input: {} },
          nextAction: {
            name: "call",
            displayName: "List repositories",
            type: "PIECE",
            settings: {
              pieceName: "@activepieces/piece-github",
              actionName: "custom_api_call",
              input: { url: "/user/repos", method: "GET" },
            },
          },
        },
      },
    }
    const norm = normalizeApTemplate(ap)
    expect(norm.definition.steps).toHaveLength(1)
    // The auth'd REST call became a NATIVE http step with a connection ref —
    // it runs on the flow engine with the workspace's stored token, no AP.
    expect(norm.definition.steps[0]).toMatchObject({
      id: "call",
      piece: "http",
      inputs: {
        url: "https://api.github.com/user/repos",
        method: "GET",
        connection: "github",
      },
    })
    // No leftover AP piece slug / action on the step.
    expect(norm.definition.steps[0].action).toBeUndefined()
  })

  it("maps an AP BRANCH into a native branch with whenTrue/whenFalse sub-chains", () => {
    const ap = {
      id: "tpl_branch",
      name: "Router",
      template: {
        trigger: {
          settings: { pieceName: "@activepieces/piece-webhook" },
          nextAction: {
            name: "cond",
            type: "BRANCH",
            settings: { conditions: [[{ firstValue: "{{trigger.kind}}", operator: "TEXT_EXACTLY_MATCHES", secondValue: "issue" }]] },
            onSuccessAction: { name: "yes", type: "CODE", settings: { input: {} } },
            onFailureAction: { name: "no", type: "PIECE", settings: { pieceName: "@activepieces/piece-slack", actionName: "send" } },
          },
        },
      },
    };
    const norm = normalizeApTemplate(ap);
    const branch = norm.definition.steps[0];
    expect(branch).toMatchObject({ id: "cond", piece: "branch" });
    expect(branch.inputs).toMatchObject({ first: "{{trigger.kind}}", operator: "text_exactly_matches", second: "issue" });
    expect(branch.branches?.whenTrue?.[0]).toMatchObject({ id: "yes", piece: "transform" });
    expect(branch.branches?.whenFalse?.[0]).toMatchObject({ id: "no", piece: "slack", action: "send" });
  });

  it("maps an AP LOOP_ON_ITEMS into a native loop with its body", () => {
    const ap = {
      id: "tpl_loop",
      name: "Fanout",
      template: {
        trigger: {
          settings: { pieceName: "@activepieces/piece-webhook" },
          nextAction: {
            name: "each",
            type: "LOOP_ON_ITEMS",
            settings: { items: "{{trigger.rows}}" },
            firstLoopAction: { name: "send", type: "PIECE", settings: { pieceName: "@activepieces/piece-gmail", actionName: "send_email" } },
          },
        },
      },
    };
    const norm = normalizeApTemplate(ap);
    const loop = norm.definition.steps[0];
    expect(loop).toMatchObject({ id: "each", piece: "loop" });
    expect(loop.inputs).toEqual({ items: "{{trigger.rows}}" });
    expect(loop.loop?.[0]).toMatchObject({ id: "send", piece: "gmail", action: "send_email" });
  });

  it("maps a schedule trigger to a cron flow and CODE steps to transform", () => {
    const ap = {
      id: "tpl_cron",
      name: "Nightly job",
      tags: ["Engineering"],
      template: {
        trigger: {
          settings: { pieceName: "@activepieces/piece-schedule", triggerName: "cron_expression" },
          nextAction: { name: "code_1", type: "CODE", settings: { input: { code: "return 1" } } },
        },
      },
    };
    const norm = normalizeApTemplate(ap);
    expect(norm.definition.trigger.type).toBe("cron");
    expect(norm.definition.steps[0]).toMatchObject({ id: "code_1", piece: "transform" });
  });
});
