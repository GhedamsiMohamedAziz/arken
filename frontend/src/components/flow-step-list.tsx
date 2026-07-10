'use client'

import {
  ArrowUpIcon,
  ArrowDownIcon,
  PlusIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { FlowStepDef } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

// First-class native pieces (unknown slugs still run via the agent bridge).
export const PIECES = [
  'http', 'transform', 'condition', 'branch', 'loop', 'filter',
  'text', 'math', 'json', 'date', 'delay', 'log', 'agent',
] as const

/** Editable step: inputs are held as raw text so invalid JSON can be surfaced. */
export interface EditStep {
  id: string
  name: string
  piece: string
  inputsText: string
  inputsError?: string
  whenTrue?: EditStep[]
  whenFalse?: EditStep[]
  loop?: EditStep[]
  action?: string
}

function parseError(text: string): string | undefined {
  try {
    const v = JSON.parse(text)
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'Inputs must be a JSON object.'
  } catch {
    return 'Invalid JSON.'
  }
}

// crypto.randomUUID only exists in secure contexts (HTTPS/localhost); fall back
// so building a flow over plain http://<lan-ip> doesn't throw.
function shortId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 8)
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

export function blankStep(piece = 'log'): EditStep {
  return {
    id: `step-${shortId()}`,
    name: 'New step',
    piece,
    inputsText: piece === 'log' ? '{\n  "message": "hello"\n}' : '{}',
    inputsError: undefined,
  }
}

export function toEditSteps(steps: FlowStepDef[]): EditStep[] {
  return steps.map((s) => ({
    id: s.id,
    name: s.name ?? '',
    piece: s.piece,
    inputsText: JSON.stringify(s.inputs ?? {}, null, 2),
    inputsError: undefined,
    whenTrue: s.branches?.whenTrue ? toEditSteps(s.branches.whenTrue) : undefined,
    whenFalse: s.branches?.whenFalse ? toEditSteps(s.branches.whenFalse) : undefined,
    loop: s.loop ? toEditSteps(s.loop) : undefined,
    action: s.action,
  }))
}

export function toStepDefs(steps: EditStep[]): FlowStepDef[] {
  return steps.map((s) => {
    const def: FlowStepDef = { id: s.id, piece: s.piece, inputs: JSON.parse(s.inputsText) }
    if (s.name.trim()) def.name = s.name.trim()
    if (s.action) def.action = s.action
    if (s.piece === 'branch') {
      def.branches = {
        ...(s.whenTrue?.length ? { whenTrue: toStepDefs(s.whenTrue) } : {}),
        ...(s.whenFalse?.length ? { whenFalse: toStepDefs(s.whenFalse) } : {}),
      }
    }
    if (s.piece === 'loop' && s.loop?.length) def.loop = toStepDefs(s.loop)
    return def
  })
}

/** Recursively true if any step (or nested child) has an inputs JSON error. */
export function hasInputErrors(steps: EditStep[]): boolean {
  return steps.some(
    (s) =>
      !!s.inputsError ||
      hasInputErrors(s.whenTrue ?? []) ||
      hasInputErrors(s.whenFalse ?? []) ||
      hasInputErrors(s.loop ?? []),
  )
}

/** Collect every step id (including nested) — for uniqueness checks. */
export function allStepIds(steps: EditStep[]): string[] {
  return steps.flatMap((s) => [
    s.id,
    ...allStepIds(s.whenTrue ?? []),
    ...allStepIds(s.whenFalse ?? []),
    ...allStepIds(s.loop ?? []),
  ])
}

/**
 * Controlled, recursive step-list editor. Renders each step with piece/inputs
 * controls and, for branch/loop pieces, nested lanes that recurse into this
 * same component.
 */
export function FlowStepList({
  steps,
  onChange,
  depth = 0,
}: {
  steps: EditStep[]
  onChange: (steps: EditStep[]) => void
  depth?: number
}) {
  const patch = (idx: number, p: Partial<EditStep>) =>
    onChange(steps.map((s, i) => (i === idx ? { ...s, ...p } : s)))
  const setInputs = (idx: number, text: string) =>
    patch(idx, { inputsText: text, inputsError: parseError(text) })
  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir
    if (j < 0 || j >= steps.length) return
    const next = [...steps]
    ;[next[idx], next[j]] = [next[j], next[idx]]
    onChange(next)
  }
  const remove = (idx: number) => onChange(steps.filter((_, i) => i !== idx))
  const add = () => onChange([...steps, blankStep()])

  return (
    <div className="space-y-2">
      {steps.map((s, i) => (
        <Card key={s.id} className={cn(depth > 0 && 'bg-muted/20')}>
          <CardContent className="space-y-3 pt-4">
            <div className="flex items-center gap-2">
              <span className="bg-muted text-muted-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums">
                {i + 1}
              </span>
              <Input
                value={s.name}
                placeholder="Step name"
                onChange={(e) => patch(i, { name: e.target.value })}
                className="h-9 flex-1"
              />
              <Select value={s.piece} onValueChange={(v) => patch(i, { piece: v })}>
                <SelectTrigger className="h-9 w-32 font-mono text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(PIECES.includes(s.piece as (typeof PIECES)[number]) ? PIECES : [s.piece, ...PIECES]).map((p) => (
                    <SelectItem key={p} value={p} className="font-mono text-xs">
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex shrink-0">
                <Button variant="ghost" size="icon" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUpIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Move down"
                  disabled={i === steps.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button variant="ghost" size="icon" aria-label="Remove step" onClick={() => remove(i)}>
                  <TrashIcon className="text-destructive" />
                </Button>
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-muted-foreground text-xs">Inputs (JSON)</Label>
              <Textarea
                value={s.inputsText}
                onChange={(e) => setInputs(i, e.target.value)}
                spellCheck={false}
                className="min-h-20 font-mono text-xs"
              />
              {s.inputsError && <p className="text-destructive text-xs">{s.inputsError}</p>}
            </div>

            {/* Nested lanes */}
            {s.piece === 'branch' && (
              <div className="border-primary/30 space-y-3 border-l-2 pl-3">
                <NestedLane
                  label="When true"
                  tone="emerald"
                  steps={s.whenTrue ?? []}
                  onChange={(t) => patch(i, { whenTrue: t })}
                  depth={depth}
                />
                <NestedLane
                  label="When false"
                  tone="rose"
                  steps={s.whenFalse ?? []}
                  onChange={(f) => patch(i, { whenFalse: f })}
                  depth={depth}
                />
              </div>
            )}
            {s.piece === 'loop' && (
              <div className="border-primary/30 space-y-2 border-l-2 pl-3">
                <NestedLane
                  label="Loop body — runs per {{item}}"
                  tone="violet"
                  steps={s.loop ?? []}
                  onChange={(l) => patch(i, { loop: l })}
                  depth={depth}
                />
              </div>
            )}
          </CardContent>
        </Card>
      ))}

      <Button variant="outline" size="sm" onClick={add} className={cn(depth > 0 && 'w-full')}>
        <PlusIcon />
        Add step
      </Button>
    </div>
  )
}

const TONE: Record<string, string> = {
  emerald: 'text-emerald-600 dark:text-emerald-400',
  rose: 'text-rose-600 dark:text-rose-400',
  violet: 'text-violet-600 dark:text-violet-400',
}

function NestedLane({
  label,
  tone,
  steps,
  onChange,
  depth,
}: {
  label: string
  tone: string
  steps: EditStep[]
  onChange: (s: EditStep[]) => void
  depth: number
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Badge variant="secondary" className={cn('text-[10px] font-medium', TONE[tone])}>
          {label}
        </Badge>
        {steps.length === 0 && <span className="text-muted-foreground text-xs">no steps yet</span>}
      </div>
      <FlowStepList steps={steps} onChange={onChange} depth={depth + 1} />
    </div>
  )
}
