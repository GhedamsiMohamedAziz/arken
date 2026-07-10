'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  CircleNotchIcon,
  FloppyDiskIcon,
  LightningIcon,
  PlusIcon,
  TrashIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { marketplaceApi, type FlowDefinition, type FlowStepDef } from '@/lib/platform-api'

// The native pieces the engine implements. Unknown slugs still run via the
// agent bridge, but the picker offers the first-class set.
const PIECES = [
  'http', 'transform', 'condition', 'branch', 'loop', 'filter',
  'text', 'math', 'json', 'date', 'delay', 'log', 'agent',
] as const

interface EditStep {
  id: string
  name: string
  piece: string
  inputsText: string
  inputsError?: string
  // Preserved verbatim — nested branch/loop steps aren't edited in this view.
  branches?: FlowStepDef['branches']
  loop?: FlowStepDef['loop']
  action?: string
}

function toEditStep(s: FlowStepDef): EditStep {
  return {
    id: s.id,
    name: s.name ?? '',
    piece: s.piece,
    inputsText: JSON.stringify(s.inputs ?? {}, null, 2),
    branches: s.branches,
    loop: s.loop,
    action: s.action,
  }
}

export default function FlowEditPage() {
  const flowId = useParams<{ id: string }>().id
  const router = useRouter()
  const [trigger, setTrigger] = useState<FlowDefinition['trigger'] | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [steps, setSteps] = useState<EditStep[]>([])
  const [loaded, setLoaded] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    marketplaceApi
      .getFlow(flowId)
      .then(({ flow }) => {
        if (!active) return
        setName(flow.name)
        setDescription(flow.description ?? '')
        setTrigger(flow.definition.trigger)
        setSteps(flow.definition.steps.map(toEditStep))
        setLoaded(true)
      })
      .catch(() => active && setNotFound(true))
    return () => {
      active = false
    }
  }, [flowId])

  function patchStep(idx: number, patch: Partial<EditStep>) {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)))
  }
  function setInputs(idx: number, text: string) {
    let inputsError: string | undefined
    try {
      const v = JSON.parse(text)
      if (typeof v !== 'object' || v === null || Array.isArray(v)) inputsError = 'Inputs must be a JSON object.'
    } catch {
      inputsError = 'Invalid JSON.'
    }
    patchStep(idx, { inputsText: text, inputsError })
  }
  function move(idx: number, dir: -1 | 1) {
    setSteps((prev) => {
      const next = [...prev]
      const j = idx + dir
      if (j < 0 || j >= next.length) return prev
      ;[next[idx], next[j]] = [next[j], next[idx]]
      return next
    })
  }
  function remove(idx: number) {
    setSteps((prev) => prev.filter((_, i) => i !== idx))
  }
  function addStep() {
    const id = `step-${crypto.randomUUID().slice(0, 8)}`
    setSteps((prev) => [...prev, { id, name: 'New step', piece: 'log', inputsText: '{\n  "message": "hello"\n}' }])
  }

  async function save() {
    setError(null)
    if (steps.length === 0) {
      setError('A flow needs at least one step.')
      return
    }
    if (steps.some((s) => s.inputsError)) {
      setError('Fix the highlighted step inputs before saving.')
      return
    }
    const ids = steps.map((s) => s.id)
    if (new Set(ids).size !== ids.length) {
      setError('Step ids must be unique.')
      return
    }
    const definition: FlowDefinition = {
      trigger: trigger ?? { type: 'webhook' },
      steps: steps.map((s) => {
        const step: FlowStepDef = { id: s.id, piece: s.piece, inputs: JSON.parse(s.inputsText) }
        if (s.name.trim()) step.name = s.name.trim()
        if (s.action) step.action = s.action
        if (s.branches) step.branches = s.branches
        if (s.loop) step.loop = s.loop
        return step
      }),
    }
    setSaving(true)
    try {
      await marketplaceApi.updateFlow(flowId, {
        name: name.trim() || undefined,
        description: description.trim() ? description.trim() : null,
        definition,
      })
      router.push(`/dashboard/flows/${flowId}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the flow.')
      setSaving(false)
    }
  }

  if (notFound) {
    return (
      <div className="text-muted-foreground py-16 text-center text-sm">
        Flow not found.{' '}
        <Link href="/dashboard/flows" className="text-primary underline">
          Back to Flows
        </Link>
      </div>
    )
  }

  return (
    <Reveal className="mx-auto w-full max-w-3xl space-y-6">
      <div data-reveal>
        <Link
          href={`/dashboard/flows/${flowId}`}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          Back to flow
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Edit flow</h1>
      </div>

      {!loaded ? (
        <div className="space-y-3">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : (
        <>
          {/* Meta */}
          <Card data-reveal>
            <CardContent className="space-y-4 pt-6">
              <div className="space-y-1.5">
                <Label htmlFor="flow-name">Name</Label>
                <Input id="flow-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="flow-desc">Description</Label>
                <Input id="flow-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
              <div className="text-muted-foreground flex items-center gap-2 text-xs font-medium">
                <LightningIcon className="text-primary size-3.5" weight="fill" />
                {trigger?.type === 'cron' ? 'Runs on a schedule' : `Triggered by ${trigger?.piece ?? 'webhook'}`}
                <span className="text-muted-foreground/70">· trigger is not editable here</span>
              </div>
            </CardContent>
          </Card>

          {/* Steps */}
          <div data-reveal className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Steps</h2>
              <Button variant="outline" size="sm" onClick={addStep}>
                <PlusIcon />
                Add step
              </Button>
            </div>

            {steps.map((s, i) => (
              <Card key={s.id}>
                <CardContent className="space-y-3 pt-4">
                  <div className="flex items-center gap-2">
                    <span className="bg-muted text-muted-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums">
                      {i + 1}
                    </span>
                    <Input
                      value={s.name}
                      placeholder="Step name"
                      onChange={(e) => patchStep(i, { name: e.target.value })}
                      className="h-9 flex-1"
                    />
                    <Select value={s.piece} onValueChange={(v) => patchStep(i, { piece: v })}>
                      <SelectTrigger className="h-9 w-36 font-mono text-xs">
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
                      className="min-h-24 font-mono text-xs"
                    />
                    {s.inputsError && <p className="text-destructive text-xs">{s.inputsError}</p>}
                  </div>

                  {(s.branches || s.loop) && (
                    <Badge variant="secondary" className="text-[10px]">
                      contains nested {s.branches ? 'branch' : 'loop'} steps — preserved on save
                    </Badge>
                  )}
                </CardContent>
              </Card>
            ))}

            {steps.length === 0 && (
              <Card className="border-dashed">
                <CardContent className="text-muted-foreground py-8 text-center text-sm">
                  No steps. Add one to get started.
                </CardContent>
              </Card>
            )}
          </div>

          {error && (
            <Alert variant="destructive" data-reveal>
              <WarningCircleIcon className="size-4 shrink-0" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div data-reveal className="flex justify-end gap-2">
            <Button variant="outline" asChild>
              <Link href={`/dashboard/flows/${flowId}`}>Cancel</Link>
            </Button>
            <Button onClick={save} disabled={saving || steps.some((s) => !!s.inputsError)}>
              {saving ? <CircleNotchIcon className="animate-spin" /> : <FloppyDiskIcon />}
              Save flow
            </Button>
          </div>
        </>
      )}
    </Reveal>
  )
}
