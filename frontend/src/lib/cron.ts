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

export function cronMatches(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const [minute, hour, dom, month, dow] = fields
  const weekday = date.getDay()
  return (
    fieldMatches(minute, date.getMinutes(), 0, 59) &&
    fieldMatches(hour, date.getHours(), 0, 23) &&
    fieldMatches(dom, date.getDate(), 1, 31) &&
    fieldMatches(month, date.getMonth() + 1, 1, 12) &&
    (fieldMatches(dow, weekday, 0, 7) || (weekday === 0 && fieldMatches(dow, 7, 0, 7)))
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

/** Next N occurrences, scanning minute by minute (capped at 60 days). */
export function nextRuns(expr: string, count = 3): Date[] {
  if (!isValidCron(expr)) return []
  const results: Date[] = []
  const cursor = new Date()
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)
  const limit = 60 * 24 * 60 // 60 days of minutes
  for (let i = 0; i < limit && results.length < count; i++) {
    if (cronMatches(expr, cursor)) results.push(new Date(cursor))
    cursor.setMinutes(cursor.getMinutes() + 1)
  }
  return results
}

const DOW_NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche']

/** Friendly description for the common patterns; falls back to the raw expression. */
export function describeCron(expr: string): string {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return expr
  const [minute, hour, dom, month, dow] = fields
  const pad = (v: string) => v.padStart(2, '0')

  if (expr.trim() === '* * * * *') return 'chaque minute'
  if (/^\*\/(\d+)$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `toutes les ${minute.slice(2)} minutes`
  }
  if (/^\d+$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `chaque heure à :${pad(minute)}`
  }
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && dom === '*' && month === '*') {
    const time = `${pad(hour)}:${pad(minute)}`
    if (dow === '*') return `tous les jours à ${time}`
    if (dow === '1-5') return `en semaine à ${time}`
    if (/^\d+$/.test(dow)) return `chaque ${DOW_NAMES[Number(dow)]} à ${time}`
  }
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && month === '*' && dow === '*') {
    return `le ${dom} de chaque mois à ${pad(hour)}:${pad(minute)}`
  }
  return expr
}

export const CRON_PRESETS = [
  { label: 'Chaque minute', cron: '* * * * *' },
  { label: 'Toutes les 15 min', cron: '*/15 * * * *' },
  { label: 'Chaque heure', cron: '0 * * * *' },
  { label: 'Tous les jours à 9h', cron: '0 9 * * *' },
  { label: 'En semaine à 9h', cron: '0 9 * * 1-5' },
  { label: 'Chaque lundi à 9h', cron: '0 9 * * 1' },
]
