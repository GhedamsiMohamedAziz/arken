import { describe, it, expect } from "vitest";
import { evalStepCondition } from "./execution.service";

describe("evalStepCondition (C4 workflow step skip predicate)", () => {
  const ctx = { input: "Ship the login feature", previousOutput: "PLAN: build auth, then DEPLOY" };

  it("contains / not_contains against the previous output", () => {
    expect(evalStepCondition({ source: "previous", operator: "contains", value: "DEPLOY" }, ctx)).toBe(true);
    expect(evalStepCondition({ source: "previous", operator: "contains", value: "ROLLBACK" }, ctx)).toBe(false);
    expect(evalStepCondition({ source: "previous", operator: "not_contains", value: "ROLLBACK" }, ctx)).toBe(true);
  });

  it("is case-insensitive for contains", () => {
    expect(evalStepCondition({ source: "previous", operator: "contains", value: "deploy" }, ctx)).toBe(true);
  });

  it("reads the workflow input when source is 'input'", () => {
    expect(evalStepCondition({ source: "input", operator: "contains", value: "login" }, ctx)).toBe(true);
    expect(evalStepCondition({ source: "input", operator: "contains", value: "DEPLOY" }, ctx)).toBe(false);
  });

  it("equals / not_equals trim and compare exactly", () => {
    expect(evalStepCondition({ source: "input", operator: "equals", value: "  Ship the login feature  " }, ctx)).toBe(true);
    expect(evalStepCondition({ source: "input", operator: "not_equals", value: "other" }, ctx)).toBe(true);
  });

  it("is_empty / is_not_empty", () => {
    expect(evalStepCondition({ source: "previous", operator: "is_not_empty" }, ctx)).toBe(true);
    expect(evalStepCondition({ source: "previous", operator: "is_empty" }, ctx)).toBe(false);
    expect(evalStepCondition({ source: "previous", operator: "is_empty" }, { input: "x", previousOutput: "  " })).toBe(true);
  });

  it("defaults to 'run' (true) for missing/malformed conditions — never silently drops a step", () => {
    expect(evalStepCondition(null, ctx)).toBe(true);
    expect(evalStepCondition(undefined, ctx)).toBe(true);
    expect(evalStepCondition({}, ctx)).toBe(true);
    expect(evalStepCondition({ source: "previous", operator: "bogus" }, ctx)).toBe(true);
  });
});
