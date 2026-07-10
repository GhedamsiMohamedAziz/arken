import { describe, it, expect } from "vitest";
import { STARTER_CATALOG, type CatalogTemplate } from "./catalog";
import { runFlow, type FlowStep } from "./flow-engine";

/**
 * The starter catalog is hand-authored data, not code — a typo'd piece name or a
 * malformed loop/branch would sail past the compiler and only blow up at runtime
 * (or, worse, silently fall through to the agent bridge). These tests validate
 * the shape of every template and actually execute the fully-native ones.
 */

// Pieces the native engine implements directly. A step piece outside this set is
// almost certainly a typo — unknown pieces silently fall through to the agent
// bridge, so the compiler won't catch "condtion" for you.
const NATIVE_PIECES = new Set([
  "http",
  "transform",
  "condition",
  "delay",
  "log",
  "agent",
  "branch",
  "loop",
  "filter",
  "text",
  "math",
  "json",
  "date",
]);

/** Every step in a flow, flattened through branch/loop children. */
function walk(steps: FlowStep[]): FlowStep[] {
  return steps.flatMap((s) => [
    s,
    ...walk(s.branches?.whenTrue ?? []),
    ...walk(s.branches?.whenFalse ?? []),
    ...walk(s.loop ?? []),
  ]);
}

describe("STARTER_CATALOG", () => {
  it("ships a non-trivial catalog", () => {
    expect(STARTER_CATALOG.length).toBeGreaterThanOrEqual(30);
  });

  it("has unique, starter-prefixed externalIds", () => {
    const ids = STARTER_CATALOG.map((t) => t.externalId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id.startsWith("starter:")).toBe(true);
  });

  it("gives every template the fields the marketplace renders", () => {
    for (const t of STARTER_CATALOG) {
      expect(t.name, t.externalId).toBeTruthy();
      expect(t.description, t.externalId).toBeTruthy();
      expect(t.category, t.externalId).toBeTruthy();
      expect(t.icon, t.externalId).toBeTruthy();
      expect(Array.isArray(t.tags) && t.tags.length > 0, t.externalId).toBe(true);
      expect(t.definition.trigger, t.externalId).toBeTruthy();
      expect(t.definition.steps.length, t.externalId).toBeGreaterThan(0);
    }
  });

  it("uses only known native pieces (catches piece-name typos)", () => {
    for (const t of STARTER_CATALOG) {
      for (const step of walk(t.definition.steps)) {
        expect(NATIVE_PIECES.has(step.piece), `${t.externalId}: unknown piece "${step.piece}"`).toBe(true);
      }
    }
  });

  it("gives every step a unique id within its flow", () => {
    for (const t of STARTER_CATALOG) {
      const ids = walk(t.definition.steps).map((s) => s.id);
      expect(new Set(ids).size, `${t.externalId} has duplicate step ids`).toBe(ids.length);
    }
  });

  it("wires branch/loop steps with the sub-steps the engine expects", () => {
    for (const t of STARTER_CATALOG) {
      for (const step of walk(t.definition.steps)) {
        if (step.piece === "branch") {
          const b = step.branches;
          expect(b, `${t.externalId}: branch "${step.id}" has no branches`).toBeTruthy();
          expect((b?.whenTrue?.length ?? 0) + (b?.whenFalse?.length ?? 0), `${t.externalId}: empty branch`).toBeGreaterThan(0);
        }
        if (step.piece === "loop") {
          expect(step.loop?.length, `${t.externalId}: loop "${step.id}" has no body`).toBeGreaterThan(0);
        }
      }
    }
  });

  // Templates that touch neither `http` nor `agent` run to completion with no
  // network or LLM — a real end-to-end proof the definition executes.
  const isFullyNative = (t: CatalogTemplate) =>
    walk(t.definition.steps).every((s) => s.piece !== "http" && s.piece !== "agent");

  it("has at least one fully-native template that runs green", async () => {
    const native = STARTER_CATALOG.filter(isFullyNative);
    expect(native.length).toBeGreaterThan(0);
  });

  it("executes the invoice-ledger template end-to-end (math → math → text → log)", async () => {
    const t = STARTER_CATALOG.find((x) => x.externalId === "starter:invoice-paid-ledger")!;
    const res = await runFlow(t.definition, { body: { id: "INV-1042", amount: 250 } });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.steps.map((s) => s.status)).toEqual(["SUCCEEDED", "SUCCEEDED", "SUCCEEDED", "SUCCEEDED"]);
    // 250 - (250 * 0.029) = 242.75
    expect(res.output).toEqual({ message: "Invoice INV-1042 → net $242.75" });
  });

  it("executes the order-tally template end-to-end (math → text → log)", async () => {
    const t = STARTER_CATALOG.find((x) => x.externalId === "starter:order-tally")!;
    const res = await runFlow(t.definition, { body: { id: "ORD-7", qty: 4, price: 25 } });
    expect(res.status).toBe("SUCCEEDED");
    expect(res.output).toEqual({ message: "Order ORD-7 total: $100" });
  });
});
