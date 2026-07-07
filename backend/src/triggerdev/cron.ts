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

/** True when the expression matches the given date (minute granularity). */
export function cronMatches(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, dom, month, dow] = fields;
  // Sunday can be 0 or 7.
  const weekday = date.getDay();
  return (
    fieldMatches(minute, date.getMinutes(), 0, 59) &&
    fieldMatches(hour, date.getHours(), 0, 23) &&
    fieldMatches(dom, date.getDate(), 1, 31) &&
    fieldMatches(month, date.getMonth() + 1, 1, 12) &&
    (fieldMatches(dow, weekday, 0, 7) || (weekday === 0 && fieldMatches(dow, 7, 0, 7)))
  );
}
