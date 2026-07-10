import { describe, it, expect } from "vitest";
import { classifyEvent, classifyEvents } from "./classify";

describe("classifyEvent (GATHER semantic class + priority)", () => {
  it("routes incidents high", () => {
    const c = classifyEvent({ text: "Sentry: NullPointer exception — checkout failed (500)" });
    expect(c.category).toBe("incident");
    expect(c.priority).toBeGreaterThanOrEqual(75);
  });

  it("routes security events highest", () => {
    const c = classifyEvent({ text: "Unauthorized access attempt — invalid token, permission denied" });
    expect(c.category).toBe("security");
    expect(c.priority).toBeGreaterThanOrEqual(80);
  });

  it("classifies commerce", () => {
    expect(classifyEvent({ text: "New Stripe payment — order #1042 checkout complete" }).category).toBe("commerce");
  });

  it("classifies deployments", () => {
    expect(classifyEvent({ text: "GitHub: pull request merged, CI pipeline deploy started" }).category).toBe("deployment");
  });

  it("classifies customer signals", () => {
    expect(classifyEvent({ text: "New signup from a lead; support ticket opened" }).category).toBe("customer");
  });

  it("falls back to routine for unmatched text", () => {
    const c = classifyEvent({ text: "the quick brown fox" });
    expect(c.category).toBe("routine");
    expect(c.confidence).toBeLessThan(0.4);
  });

  it("urgency keywords raise priority; calm keywords lower it", () => {
    const urgent = classifyEvent({ text: "CRITICAL incident: production outage, sev1 emergency" });
    const calm = classifyEvent({ text: "Nightly scheduled backup completed successfully — healthy" });
    expect(urgent.priority).toBeGreaterThan(calm.priority);
  });

  it("batch classify preserves ids", () => {
    const out = classifyEvents([
      { id: "a", text: "deploy released" },
      { id: "b", text: "payment refund" },
    ]);
    expect(out.map((o) => o.id)).toEqual(["a", "b"]);
    expect(out[0].category).toBe("deployment");
    expect(out[1].category).toBe("commerce");
  });
});
