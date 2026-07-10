'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  CircleNotchIcon,
  FloppyDiskIcon,
  LightningIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import {
  FlowStepList,
  allStepIds,
  hasInputErrors,
  toEditSteps,
  toStepDefs,
  type EditStep,
} from '@/components/flow-step-list'
import { marketplaceApi, type FlowDefinition } from '@/lib/platform-api'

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
        setSteps(toEditSteps(flow.definition.steps))
        setLoaded(true)
      })
      .catch(() => active && setNotFound(true))
    return () => {
      active = false
    }
  }, [flowId])

  async function save() {
    setError(null)
    if (steps.length === 0) return setError('A flow needs at least one step.')
    if (hasInputErrors(steps)) return setError('Fix the highlighted step inputs before saving.')
    const ids = allStepIds(steps)
    if (new Set(ids).size !== ids.length) return setError('Step ids must be unique.')

    const definition: FlowDefinition = { trigger: trigger ?? { type: 'webhook' }, steps: toStepDefs(steps) }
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

          <div data-reveal className="space-y-2">
            <h2 className="text-sm font-semibold">Steps</h2>
            <FlowStepList steps={steps} onChange={setSteps} />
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
            <Button onClick={save} disabled={saving || hasInputErrors(steps)}>
              {saving ? <CircleNotchIcon className="animate-spin" /> : <FloppyDiskIcon />}
              Save flow
            </Button>
          </div>
        </>
      )}
    </Reveal>
  )
}
