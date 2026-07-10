/**
 * Unit tests for the 5-field cron matcher used by the local fallback
 * scheduler. Pure logic — no DB, no Trigger.dev.
 */
import { describe, expect, it } from "vitest";
import { cronMatches, isValidCron, mostRecentMatch } from "./cron";

// Local-time date helper: cronMatches uses getMinutes()/getHours()/getDay().
// 2026-07-05 is a Sunday.
const at = (y: number, mo: number, d: number, h: number, mi: number) =>
  new Date(y, mo - 1, d, h, mi, 0, 0);

describe("mostRecentMatch (missed-schedule catch-up)", () => {
  // A weekday 08:45 digest (local time).
  const cron = "45 8 * * 1-5"; // 2026-07-06 is a Monday

  it("finds a missed occurrence when the process was down at fire time", () => {
    // lastFired 08:00, now 08:50 → the 08:45 fire was missed.
    const missed = mostRecentMatch(cron, at(2026, 7, 6, 8, 0), at(2026, 7, 6, 8, 50));
    expect(missed?.getTime()).toBe(at(2026, 7, 6, 8, 45).getTime());
  });

  it("returns null when the occurrence already fired (after >= fire minute)", () => {
    expect(mostRecentMatch(cron, at(2026, 7, 6, 8, 46), at(2026, 7, 6, 8, 50))).toBeNull();
  });

  it("returns null when no occurrence falls in the window", () => {
    expect(mostRecentMatch(cron, at(2026, 7, 6, 9, 0), at(2026, 7, 6, 9, 30))).toBeNull();
  });

  it("does not fire on a weekend (cron respects the day-of-week field)", () => {
    // 2026-07-05 is Sunday.
    expect(mostRecentMatch(cron, at(2026, 7, 5, 8, 0), at(2026, 7, 5, 9, 0))).toBeNull();
  });
});

describe("isValidCron", () => {
  it("accepts common valid expressions", () => {
    expect(isValidCron("* * * * *")).toBe(true);
    expect(isValidCron("*/5 * * * *")).toBe(true);
    expect(isValidCron("0 0 1 1 0")).toBe(true);
    expect(isValidCron("30 9 * * 1-5")).toBe(true);
    expect(isValidCron("0,15,30,45 * * * *")).toBe(true);
    expect(isValidCron("10-20/2 * * * *")).toBe(true);
    expect(isValidCron("59 23 31 12 7")).toBe(true); // sunday as 7 is legal
  });

  it("tolerates surrounding whitespace", () => {
    expect(isValidCron("  */5 * * * *  ")).toBe(true);
  });

  it("rejects the wrong number of fields", () => {
    expect(isValidCron("* * * *")).toBe(false); // 4 fields
    expect(isValidCron("* * * * * *")).toBe(false); // 6 fields
    expect(isValidCron("")).toBe(false);
  });

  it("rejects out-of-range values per field", () => {
    expect(isValidCron("60 * * * *")).toBe(false); // minute > 59
    expect(isValidCron("* 24 * * *")).toBe(false); // hour > 23
    expect(isValidCron("* * 0 * *")).toBe(false); // day-of-month < 1
    expect(isValidCron("* * 32 * *")).toBe(false); // day-of-month > 31
    expect(isValidCron("* * * 13 *")).toBe(false); // month > 12
    expect(isValidCron("* * * * 8")).toBe(false); // day-of-week > 7
  });

  it("rejects malformed syntax", () => {
    expect(isValidCron("a * * * *")).toBe(false);
    expect(isValidCron("*/x * * * *")).toBe(false);
    expect(isValidCron("1--5 * * * *")).toBe(false);
    expect(isValidCron("@hourly")).toBe(false); // macros unsupported
  });
});

describe("cronMatches", () => {
  it("* * * * * matches any minute", () => {
    expect(cronMatches("* * * * *", at(2026, 7, 6, 14, 37))).toBe(true);
  });

  it("step values (*/5) match multiples only", () => {
    expect(cronMatches("*/5 * * * *", at(2026, 7, 6, 10, 0))).toBe(true);
    expect(cronMatches("*/5 * * * *", at(2026, 7, 6, 10, 25))).toBe(true);
    expect(cronMatches("*/5 * * * *", at(2026, 7, 6, 10, 7))).toBe(false);
  });

  it("ranges match inclusively and steps apply within a range", () => {
    expect(cronMatches("* 9-17 * * *", at(2026, 7, 6, 9, 0))).toBe(true);
    expect(cronMatches("* 9-17 * * *", at(2026, 7, 6, 17, 59))).toBe(true);
    expect(cronMatches("* 9-17 * * *", at(2026, 7, 6, 18, 0))).toBe(false);
    expect(cronMatches("10-20/5 * * * *", at(2026, 7, 6, 8, 15))).toBe(true); // 10,15,20
    expect(cronMatches("10-20/5 * * * *", at(2026, 7, 6, 8, 16))).toBe(false);
  });

  it("lists match any element", () => {
    expect(cronMatches("0,30 * * * *", at(2026, 7, 6, 8, 30))).toBe(true);
    expect(cronMatches("0,30 * * * *", at(2026, 7, 6, 8, 15))).toBe(false);
  });

  it("exact minute/hour/day/month combination", () => {
    expect(cronMatches("30 9 6 7 *", at(2026, 7, 6, 9, 30))).toBe(true);
    expect(cronMatches("30 9 6 7 *", at(2026, 7, 6, 9, 31))).toBe(false);
    expect(cronMatches("30 9 6 8 *", at(2026, 7, 6, 9, 30))).toBe(false); // wrong month
  });

  it("sunday matches as both 0 and 7", () => {
    const sunday = at(2026, 7, 5, 12, 0);
    expect(sunday.getDay()).toBe(0);
    expect(cronMatches("* * * * 0", sunday)).toBe(true);
    expect(cronMatches("* * * * 7", sunday)).toBe(true);
    expect(cronMatches("* * * * 1", sunday)).toBe(false);
    const monday = at(2026, 7, 6, 12, 0);
    expect(cronMatches("* * * * 0", monday)).toBe(false);
    expect(cronMatches("* * * * 7", monday)).toBe(false);
    expect(cronMatches("* * * * 1", monday)).toBe(true);
  });

  it("weekday ranges (1-5) exclude the weekend", () => {
    expect(cronMatches("* * * * 1-5", at(2026, 7, 6, 12, 0))).toBe(true); // monday
    expect(cronMatches("* * * * 1-5", at(2026, 7, 5, 12, 0))).toBe(false); // sunday
    expect(cronMatches("* * * * 1-5", at(2026, 7, 4, 12, 0))).toBe(false); // saturday
  });

  it("never matches malformed expressions", () => {
    expect(cronMatches("* * * *", at(2026, 7, 6, 12, 0))).toBe(false); // 4 fields
    expect(cronMatches("61 * * * *", at(2026, 7, 6, 12, 0))).toBe(false); // out of range
    expect(cronMatches("*/0 * * * *", at(2026, 7, 6, 12, 0))).toBe(false); // step 0
  });

  it("evaluates cron fields in the given IANA timezone", () => {
    // 2026-07-06 13:00 UTC == 09:00 America/New_York (EDT, UTC-4).
    const instant = new Date("2026-07-06T13:00:00Z");
    expect(cronMatches("0 9 * * *", instant, "America/New_York")).toBe(true);
    // The same instant is 13:00 UTC, so "0 9" must NOT match under UTC.
    expect(cronMatches("0 9 * * *", instant, "UTC")).toBe(false);
    expect(cronMatches("0 13 * * *", instant, "UTC")).toBe(true);
    // Midnight rollover: 2026-07-07 01:00 UTC is still 2026-07-06 (Mon, 21:00)
    // in New York — the weekday/day must reflect the zone, not UTC.
    const rollover = new Date("2026-07-07T01:00:00Z");
    expect(cronMatches("0 21 6 7 1", rollover, "America/New_York")).toBe(true); // Mon Jul 6, 21:00 NY
    expect(cronMatches("0 21 6 7 1", rollover, "UTC")).toBe(false); // Tue Jul 7, 01:00 UTC
  });
});
