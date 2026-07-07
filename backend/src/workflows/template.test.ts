/**
 * Unit tests for workflow step templating: plain string substitution of
 * {{input}} and {{previous.output}}, plus rejection of unknown placeholders.
 */
import { describe, expect, it } from "vitest";
import { findUnknownPlaceholders, renderTemplate } from "./template";

describe("renderTemplate", () => {
  it("substitutes {{input}}", () => {
    expect(renderTemplate("Say: {{input}}", { input: "hello", previousOutput: "" })).toBe("Say: hello");
  });

  it("substitutes {{previous.output}}", () => {
    expect(
      renderTemplate("Summarize: {{previous.output}}", { input: "", previousOutput: "step1 result" })
    ).toBe("Summarize: step1 result");
  });

  it("substitutes both placeholders, every occurrence", () => {
    expect(
      renderTemplate("{{input}} + {{previous.output}} + {{input}}", {
        input: "A",
        previousOutput: "B",
      })
    ).toBe("A + B + A");
  });

  it("leaves templates without placeholders untouched", () => {
    expect(renderTemplate("no placeholders here", { input: "x", previousOutput: "y" })).toBe(
      "no placeholders here"
    );
  });

  it("substitution is sequential: {{input}} first, then {{previous.output}}", () => {
    // Documents current behavior: because {{input}} is expanded BEFORE
    // {{previous.output}}, an input value that itself contains the literal
    // string "{{previous.output}}" gets re-substituted in the second pass.
    // Flagged to the team as a potential placeholder-injection quirk.
    expect(
      renderTemplate("{{input}}", { input: "{{previous.output}}", previousOutput: "SECRET" })
    ).toBe("SECRET");
    // The reverse direction is safe: previousOutput containing "{{input}}"
    // stays literal since the {{input}} pass already ran.
    expect(
      renderTemplate("{{previous.output}}", { input: "SAFE", previousOutput: "{{input}}" })
    ).toBe("{{input}}");
  });

  it("handles empty vars", () => {
    expect(renderTemplate("[{{input}}][{{previous.output}}]", { input: "", previousOutput: "" })).toBe(
      "[][]"
    );
  });
});

describe("findUnknownPlaceholders", () => {
  it("returns [] for templates using only known placeholders", () => {
    expect(findUnknownPlaceholders("{{input}} then {{previous.output}}")).toEqual([]);
    expect(findUnknownPlaceholders("plain text")).toEqual([]);
  });

  it("reports unknown placeholders", () => {
    expect(findUnknownPlaceholders("hello {{name}}")).toEqual(["{{name}}"]);
    expect(findUnknownPlaceholders("{{foo}} and {{bar}}")).toEqual(["{{foo}}", "{{bar}}"]);
  });

  it("rejects near-misses of the known placeholders", () => {
    expect(findUnknownPlaceholders("{{ input }}")).toEqual(["{{ input }}"]); // spaces not allowed
    expect(findUnknownPlaceholders("{{previous_output}}")).toEqual(["{{previous_output}}"]);
    expect(findUnknownPlaceholders("{{INPUT}}")).toEqual(["{{INPUT}}"]); // case-sensitive
    expect(findUnknownPlaceholders("{{}}")).toEqual(["{{}}"]);
  });

  it("mixes known and unknown correctly", () => {
    expect(findUnknownPlaceholders("{{input}} {{oops}} {{previous.output}}")).toEqual(["{{oops}}"]);
  });
});
