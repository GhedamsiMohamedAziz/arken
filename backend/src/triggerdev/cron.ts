// Minimal standard 5-field cron matcher (minute hour day-of-month month
// day-of-week) supporting "*", numbers, lists, ranges and step values
// ("*/n", "a-b/n"). Used by the local fallback scheduler; when Trigger.dev is
// configured, its schedules engine takes over with the same expressions.

function fieldMatches(expr: string, value: number, min: number, max: number): boolean {
  for (const part of expr.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1) return false;

    let lo: number;
    let hi: number;
    if (rangePart === "*" || rangePart === "") {
      lo = min;
      hi = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-").map(Number);
      lo = a;
      hi = b;
    } else {
      lo = hi = Number(rangePart);
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      continue;
    }
    if (value >= lo && value <= hi && (value - lo) % step === 0) return true;
  }
  return false;
}

export function isValidCron(expr: string): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const ranges: Array<[number, number]> = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];
  return fields.every((field, i) => {
    return field.split(",").every((part) => {
      const [rangePart, stepPart] = part.split("/");
      if (stepPart !== undefined && !/^\d+$/.test(stepPart)) return false;
      return (
        rangePart === "*" ||
        /^\d+$/.test(rangePart) ||
        /^\d+-\d+$/.test(rangePart)
      );
    });
  }) && fields.every((f, i) => f === "*" || cronFieldSane(f, ranges[i][0], ranges[i][1]));
}

function cronFieldSane(field: string, min: number, max: number): boolean {
  return field.split(",").every((part) => {
    const [rangePart] = part.split("/");
    if (rangePart === "*") return true;
    const nums = rangePart.includes("-") ? rangePart.split("-").map(Number) : [Number(rangePart)];
    return nums.every((n) => Number.isInteger(n) && n >= min && n <= max);
  });
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface WallClock {
  minute: number;
  hour: number;
  day: number;
  month: number;
  weekday: number;
}

/** The wall-clock fields of `date` as seen in the given IANA timezone. */
function partsInZone(date: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    minute: "2-digit",
    hour: "2-digit",
    day: "2-digit",
    month: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const get = (t: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === t)?.value ?? "";
  // Some engines render midnight as "24" under hour12:false — normalize to 0.
  const hour = Number(get("hour")) % 24;
  return {
    minute: Number(get("minute")),
    hour,
    day: Number(get("day")),
    month: Number(get("month")),
    weekday: WEEKDAY_INDEX[get("weekday")] ?? 0,
  };
}

/**
 * True when the expression matches the given date (minute granularity).
 * With `timeZone` (IANA), the cron fields are evaluated against that zone's
 * wall clock; without it, the server-local clock is used (legacy behavior).
 */
export function cronMatches(expr: string, date: Date, timeZone?: string): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, dom, month, dow] = fields;

  const wall: WallClock = timeZone
    ? partsInZone(date, timeZone)
    : {
        minute: date.getMinutes(),
        hour: date.getHours(),
        day: date.getDate(),
        month: date.getMonth() + 1,
        weekday: date.getDay(),
      };

  // Sunday can be 0 or 7.
  return (
    fieldMatches(minute, wall.minute, 0, 59) &&
    fieldMatches(hour, wall.hour, 0, 23) &&
    fieldMatches(dom, wall.day, 1, 31) &&
    fieldMatches(month, wall.month, 1, 12) &&
    (fieldMatches(dow, wall.weekday, 0, 7) ||
      (wall.weekday === 0 && fieldMatches(dow, 7, 0, 7)))
  );
}

/**
 * Most recent minute strictly inside `(after, before)` that matches the cron,
 * or null. Walks backward minute-by-minute (caller bounds the window), so a
 * schedule whose fire minute was missed while the process was down can be
 * detected and caught up. `after` is exclusive so an already-fired occurrence
 * isn't re-detected.
 */
export function mostRecentMatch(
  expr: string,
  after: Date,
  before: Date,
  timeZone?: string
): Date | null {
  const start = new Date(before);
  start.setSeconds(0, 0);
  for (let m = new Date(start.getTime() - 60_000); m > after; m = new Date(m.getTime() - 60_000)) {
    if (cronMatches(expr, m, timeZone)) return m;
  }
  return null;
}
