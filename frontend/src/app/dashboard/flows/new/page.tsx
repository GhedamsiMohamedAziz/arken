'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  CircleNotchIcon,
  FloppyDiskIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Reveal } from '@/components/reveal'
import {
  FlowStepList,
  allStepIds,
  blankStep,
  hasInputErrors,
  toStepDefs,
  type EditStep,
} from '@/components/flow-step-list'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { marketplaceApi, platformApi, type FlowDefinition, type Workspace } from '@/lib/platform-api'

function NewFlowInner() {
  const router = useRouter()
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useWorkspaceSelection(workspaces)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [triggerType, setTriggerType] = useState<'webhook' | 'cron'>('webhook')
  const [cron, setCron] = useState('0 9 * * *')
  const [steps, setSteps] = useState<EditStep[]>([blankStep()])
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch(() => setWorkspaces([]))
  }, [])

  async function create() {
    setError(null)
    if (!name.trim()) return setError('Give the flow a name.')
    if (!workspaceId) return setError('Pick a workspace.')
    if (steps.length === 0) return setError('Add at least one step.')
    if (hasInputErrors(steps)) return setError('Fix the highlighted step inputs.')
    const ids = allStepIds(steps)
    if (new Set(ids).size !== ids.length) return setError('Step ids must be unique.')

    const definition: FlowDefinition = {
      trigger:
        triggerType === 'cron'
          ? { type: 'cron', settings: { cron, timezone: 'UTC' } }
          : { type: 'webhook' },
      steps: toStepDefs(steps),
    }
    setCreating(true)
    try {
      const { flow } = await marketplaceApi.createFlow({
        workspaceId,
        name: name.trim(),
        description: description.trim() ? description.trim() : null,
        definition,
      })
      router.push(`/dashboard/flows/${flow.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the flow.')
      setCreating(false)
    }
  }

  return (
    <Reveal className="mx-auto w-full max-w-3xl space-y-6">
      <div data-reveal>
        <Link
          href="/dashboard/flows"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          Flows
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">New flow</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Build a native automation from scratch. Test it with “Run test”, then wire a trigger from Automations.
        </p>
      </div>

      <Card data-reveal>
        <CardContent className="space-y-4 pt-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="name">Name</Label>
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="My flow" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ws">Workspace</Label>
              <Select value={workspaceId} onValueChange={setWorkspaceId}>
                <SelectTrigger id="ws">
                  <SelectValue placeholder="Choose a workspace" />
                </SelectTrigger>
                <SelectContent>
                  {(workspaces ?? []).map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="desc">Description</Label>
            <Input id="desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Trigger</Label>
              <Select value={triggerType} onValueChange={(v) => setTriggerType(v as 'webhook' | 'cron')}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="webhook">Webhook / manual</SelectItem>
                  <SelectItem value="cron">Schedule (cron)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {triggerType === 'cron' && (
              <div className="space-y-1.5">
                <Label htmlFor="cron">Cron expression (UTC)</Label>
                <Input id="cron" value={cron} onChange={(e) => setCron(e.target.value)} className="font-mono text-xs" />
              </div>
            )}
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
          <Link href="/dashboard/flows">Cancel</Link>
        </Button>
        <Button onClick={create} disabled={creating || hasInputErrors(steps)}>
          {creating ? <CircleNotchIcon className="animate-spin" /> : <FloppyDiskIcon />}
          Create flow
        </Button>
      </div>
    </Reveal>
  )
}

export default function NewFlowPage() {
  return (
    <Suspense>
      <NewFlowInner />
    </Suspense>
  )
}
