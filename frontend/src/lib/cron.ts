/**
 * Client-side cron helpers for the Automations UI: validation, a
 * human-readable description for common shapes, and next-run previews.
 * Mirrors the backend matcher (standard 5-field cron: * lists ranges steps).
 */

function fieldMatches(expr: string, value: number, min: number, max: number): boolean {
  for (const part of expr.split(',')) {
    const [rangePart, stepPart] = part.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step < 1) return false
    let lo: number
    let hi: number
    if (rangePart === '*' || rangePart === '') {
      lo = min
      hi = max
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-').map(Number)
      lo = a
      hi = b
    } else {
      lo = hi = Number(rangePart)
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) continue
    if (value >= lo && value <= hi && (value - lo) % step === 0) return true
  }
  return false
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

interface WallClock {
  minute: number
  hour: number
  day: number
  month: number
  weekday: number
}

/** The wall-clock fields of `date` as seen in the given IANA timezone. */
function partsInZone(date: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    minute: '2-digit',
    hour: '2-digit',
    day: '2-digit',
    month: '2-digit',
    weekday: 'short',
  }).formatToParts(date)
  const get = (t: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === t)?.value ?? ''
  // Some engines render midnight as "24" under hour12:false — normalize to 0.
  const hour = Number(get('hour')) % 24
  return {
    minute: Number(get('minute')),
    hour,
    day: Number(get('day')),
    month: Number(get('month')),
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
  }
}

/**
 * True when the expression matches the given date (minute granularity).
 * With `timeZone` (IANA) the cron fields are read against that zone's wall
 * clock; without it the browser-local clock is used (unchanged behavior).
 * Mirrors the backend matcher so display previews match real firing.
 */
export function cronMatches(expr: string, date: Date, timeZone?: string): boolean {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const [minute, hour, dom, month, dow] = fields
  const wall: WallClock = timeZone
    ? partsInZone(date, timeZone)
    : {
        minute: date.getMinutes(),
        hour: date.getHours(),
        day: date.getDate(),
        month: date.getMonth() + 1,
        weekday: date.getDay(),
      }
  return (
    fieldMatches(minute, wall.minute, 0, 59) &&
    fieldMatches(hour, wall.hour, 0, 23) &&
    fieldMatches(dom, wall.day, 1, 31) &&
    fieldMatches(month, wall.month, 1, 12) &&
    (fieldMatches(dow, wall.weekday, 0, 7) || (wall.weekday === 0 && fieldMatches(dow, 7, 0, 7)))
  )
}

export function isValidCron(expr: string): boolean {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const probe = new Date()
  probe.setSeconds(0, 0)
  // Structural check: every part must parse as *, number, range, or step.
  const shape = /^(\*|\d+|\d+-\d+)(\/\d+)?$/
  return fields.every((f) => f.split(',').every((p) => shape.test(p)))
}

/**
 * Next N occurrences, scanning minute by minute (capped at 60 days). With
 * `timeZone` (IANA) the cron is evaluated in that zone; the returned values are
 * still absolute Date instants (format them with the same zone for display).
 */
export function nextRuns(expr: string, count = 3, timeZone?: string): Date[] {
  if (!isValidCron(expr)) return []
  const results: Date[] = []
  const cursor = new Date()
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)
  const limit = 60 * 24 * 60 // 60 days of minutes
  for (let i = 0; i < limit && results.length < count; i++) {
    if (cronMatches(expr, cursor, timeZone)) results.push(new Date(cursor))
    cursor.setMinutes(cursor.getMinutes() + 1)
  }
  return results
}

const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`
}

/**
 * Friendly description for the common patterns; falls back to the raw
 * expression. Cron time fields are wall-clock in the schedule's own zone, so
 * the phrasing (e.g. "daily at 09:00") already reads in `timeZone` when given;
 * the parameter keeps the display API aligned with {@link nextRuns} and lets
 * callers append the zone label. The no-arg behavior is unchanged.
 */
export function describeCron(expr: string, timeZone?: string): string {
  void timeZone
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return expr
  const [minute, hour, dom, month, dow] = fields
  const pad = (v: string) => v.padStart(2, '0')

  if (expr.trim() === '* * * * *') return 'every minute'
  if (/^\*\/(\d+)$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `every ${minute.slice(2)} minutes`
  }
  if (/^\d+$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `hourly at :${pad(minute)}`
  }
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && dom === '*' && month === '*') {
    const time = `${pad(hour)}:${pad(minute)}`
    if (dow === '*') return `daily at ${time}`
    if (dow === '1-5') return `on weekdays at ${time}`
    if (/^\d+$/.test(dow)) return `every ${DOW_NAMES[Number(dow)]} at ${time}`
  }
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && month === '*' && dow === '*') {
    return `on the ${ordinal(Number(dom))} of each month at ${pad(hour)}:${pad(minute)}`
  }
  return expr
}

export const CRON_PRESETS = [
  { label: 'Every minute', cron: '* * * * *' },
  { label: 'Every 15 min', cron: '*/15 * * * *' },
  { label: 'Hourly', cron: '0 * * * *' },
  { label: 'Daily at 9am', cron: '0 9 * * *' },
  { label: 'Weekdays at 9am', cron: '0 9 * * 1-5' },
  { label: 'Every Monday at 9am', cron: '0 9 * * 1' },
]
