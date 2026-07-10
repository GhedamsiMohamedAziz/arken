import { describe, it, expect } from "vitest";
import { clampMaxRounds } from "./limits";

describe("clampMaxRounds — task-scoped agent budget", () => {
  it("returns the plan cap when there's no override", () => {
    expect(clampMaxRounds(100, undefined)).toBe(100);
    expect(clampMaxRounds(100, null)).toBe(100);
  });

  it("tightens to the override when it's below the plan cap", () => {
    expect(clampMaxRounds(100, 12)).toBe(12);
    expect(clampMaxRounds(100, 1)).toBe(1);
  });

  it("never loosens past the plan cap", () => {
    expect(clampMaxRounds(24, 100)).toBe(24);
    expect(clampMaxRounds(8, 50)).toBe(8);
  });

  it("floors to at least 1 and ignores garbage", () => {
    expect(clampMaxRounds(100, 0)).toBe(1);
    expect(clampMaxRounds(100, -5)).toBe(1);
    expect(clampMaxRounds(100, 3.9)).toBe(3);
    expect(clampMaxRounds(100, NaN)).toBe(100);
    expect(clampMaxRounds(100, Infinity)).toBe(100);
  });
});
