'use client'

import { Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  CheckIcon,
  CircleNotchIcon,
  CopyIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  PlusIcon,
  TimerIcon,
  TrashIcon,
  WarningCircleIcon,
  WebhooksLogoIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { Reveal } from '@/components/reveal'
import { StatusBadge, formatCost, formatRelative } from '@/components/status-badge'
import { CRON_PRESETS, describeCron, isValidCron, nextRuns } from '@/lib/cron'
import {
  automationsApi,
  phase2Api,
  platformApi,
  type Agent,
  type TenantTriggerRun,
  type TriggerHook,
  type TriggerSchedule,
  type TriggerType,
  type Workflow,
  type Workspace,
} from '@/lib/platform-api'
import { useWorkspaceSelection } from '@/lib/use-workspace-selection'
import { cn } from '@/lib/utils'

const SOURCES: TriggerType[] = ['WEBHOOK', 'GMAIL', 'SLACK', 'GITHUB', 'CALENDAR', 'NOTION']

// A curated set of common IANA zones for the schedule picker. The browser's own
// zone is merged in (and pre-selected) at render time, so this stays short.
const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Moscow',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
]

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function AutomationsPageInner() {
  const router = useRouter()
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  // Selection is driven globally by the top-bar WorkspaceSwitcher (shared hook).
  const [workspaceId] = useWorkspaceSelection(workspaces)
  const [agents, setAgents] = useState<Agent[]>([])
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [hooks, setHooks] = useState<TriggerHook[] | null>(null)
  const [schedules, setSchedules] = useState<TriggerSchedule[] | null>(null)
  const [activity, setActivity] = useState<TenantTriggerRun[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [deleteHookTarget, setDeleteHookTarget] = useState<TriggerHook | null>(null)
  const [deleteSchedTarget, setDeleteSchedTarget] = useState<TriggerSchedule | null>(null)

  const defaultZone = useMemo(() => browserTimeZone(), [])

  // Create / edit hook dialog (editHookId !== null → edit mode)
  const [hookOpen, setHookOpen] = useState(false)
  const [editHookId, setEditHookId] = useState<string | null>(null)
  const [hookName, setHookName] = useState('')
  const [hookSource, setHookSource] = useState<TriggerType>('WEBHOOK')
  const [hookTargetKind, setHookTargetKind] = useState<'agent' | 'workflow'>('agent')
  const [hookAgentId, setHookAgentId] = useState('')
  const [hookWorkflowId, setHookWorkflowId] = useState('')
  const [hookTemplate, setHookTemplate] = useState(
    'Event received ({{source}}):\n{{payload}}',
  )
  // Optional HMAC signing secret. On edit the value is never returned, so we
  // only track whether one is already set (`hookHadSecret`) and treat a blank
  // field as "keep the existing secret".
  const [hookSecret, setHookSecret] = useState('')
  const [hookHadSecret, setHookHadSecret] = useState(false)
  const [hookError, setHookError] = useState<string | null>(null)

  // Create / edit schedule dialog (editSchedId !== null → edit mode)
  const [schedOpen, setSchedOpen] = useState(false)
  const [editSchedId, setEditSchedId] = useState<string | null>(null)
  const [schedName, setSchedName] = useState('')
  const [schedTargetKind, setSchedTargetKind] = useState<'agent' | 'workflow'>('agent')
  const [schedAgentId, setSchedAgentId] = useState('')
  const [schedWorkflowId, setSchedWorkflowId] = useState('')
  const [schedCron, setSchedCron] = useState('0 9 * * 1-5')
  const [schedTimezone, setSchedTimezone] = useState(defaultZone)
  const [schedInput, setSchedInput] = useState('')
  const [schedError, setSchedError] = useState<string | null>(null)

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Unable to load workspaces.'),
      )
  }, [])

  const load = useCallback(async () => {
    if (!workspaceId) return
    try {
      const [h, s, a, ag, wf] = await Promise.all([
        automationsApi.listHooks(workspaceId),
        automationsApi.listSchedules(workspaceId),
        automationsApi.listTriggerRuns(workspaceId),
        platformApi.listAgents(workspaceId),
        phase2Api.listWorkflows(workspaceId),
      ])
      setHooks(h.hooks)
      setSchedules(s.schedules)
      setActivity(a.triggerRuns)
      setAgents(ag.agents)
      setWorkflows(wf.workflows)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load automations.')
    }
  }, [workspaceId])

  // Reset the skeletons synchronously (during render) whenever the workspace
  // changes, then fetch inside the effect below so setState there always
  // lands after an await — see recipe in the fix for react-hooks/set-state-in-effect.
  const queryKey = workspaceId ?? ''
  const [loadedKey, setLoadedKey] = useState(queryKey)
  if (loadedKey !== queryKey) {
    setLoadedKey(queryKey)
    setHooks(null)
    setSchedules(null)
    setActivity(null)
  }

  useEffect(() => {
    if (!workspaceId) return
    let active = true
    ;(async () => {
      try {
        const [h, s, a, ag, wf] = await Promise.all([
          automationsApi.listHooks(workspaceId),
          automationsApi.listSchedules(workspaceId),
          automationsApi.listTriggerRuns(workspaceId),
          platformApi.listAgents(workspaceId),
          phase2Api.listWorkflows(workspaceId),
        ])
        if (!active) return
        setHooks(h.hooks)
        setSchedules(s.schedules)
        setActivity(a.triggerRuns)
        setAgents(ag.agents)
        setWorkflows(wf.workflows)
        setError(null)
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load automations.')
      }
    })()
    return () => {
      active = false
    }
  }, [workspaceId])

  // Poll faster while a delivery is in flight.
  useEffect(() => {
    const active = activity?.some((t) => t.status === 'PENDING' || t.status === 'RUNNING')
    const timer = setInterval(load, active ? 3_000 : 15_000)
    return () => clearInterval(timer)
  }, [activity, load])

  const agentName = useMemo(() => {
    const map = new Map(agents.map((a) => [a.id, a.name]))
    return (id: string) => map.get(id) ?? '—'
  }, [agents])

  const workflowName = useMemo(() => {
    const map = new Map(workflows.map((w) => [w.id, w.name]))
    return (id: string) => map.get(id) ?? '—'
  }, [workflows])

  const targetLabel = (t: { agentId: string | null; workflowId: string | null }) =>
    t.workflowId ? (
      <span className="flex items-center gap-1.5">
        <Badge variant="secondary">workflow</Badge>
        {workflowName(t.workflowId)}
      </span>
    ) : (
      <span>{t.agentId ? agentName(t.agentId) : '—'}</span>
    )

  const lastDeliveryByHook = useMemo(() => {
    const map = new Map<string, TenantTriggerRun>()
    for (const run of activity ?? []) {
      if (run.hookId && !map.has(run.hookId)) map.set(run.hookId, run)
    }
    return map
  }, [activity])

  async function copyUrl(hook: TriggerHook) {
    const url = `${window.location.origin}/api/hooks/${hook.token}`
    await navigator.clipboard.writeText(url)
    setCopied(hook.id)
    setTimeout(() => setCopied(null), 2000)
  }

  async function testHook(hook: TriggerHook) {
    setPending(`test:${hook.id}`)
    setError(null)
    try {
      await automationsApi.testHook(hook.token, {
        test: true,
        source: hook.source.toLowerCase(),
        subject: `Test delivery from the Automations page`,
        sentAt: new Date().toISOString(),
      })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test delivery failed.')
    } finally {
      setPending(null)
    }
  }

  async function confirmDeleteHook() {
    if (!deleteHookTarget) return
    setPending(`delete:${deleteHookTarget.id}`)
    setError(null)
    try {
      await automationsApi.deleteHook(deleteHookTarget.id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete webhook.')
    } finally {
      setDeleteHookTarget(null)
      setPending(null)
    }
  }

  async function confirmDeleteSchedule() {
    if (!deleteSchedTarget) return
    setPending(`delete:${deleteSchedTarget.id}`)
    setError(null)
    try {
      await automationsApi.deleteSchedule(deleteSchedTarget.id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete schedule.')
    } finally {
      setDeleteSchedTarget(null)
      setPending(null)
    }
  }

  function openNewHook() {
    setEditHookId(null)
    setHookName('')
    setHookSource('WEBHOOK')
    setHookTargetKind('agent')
    setHookAgentId('')
    setHookWorkflowId('')
    setHookTemplate('Event received ({{source}}):\n{{payload}}')
    setHookSecret('')
    setHookHadSecret(false)
    setHookError(null)
    setHookOpen(true)
  }

  function openEditHook(hook: TriggerHook) {
    setEditHookId(hook.id)
    setHookName(hook.name)
    setHookSource(hook.source)
    setHookTargetKind(hook.workflowId ? 'workflow' : 'agent')
    setHookAgentId(hook.agentId ?? '')
    setHookWorkflowId(hook.workflowId ?? '')
    setHookTemplate(hook.inputTemplate)
    setHookSecret('')
    setHookHadSecret(hook.hasSecret)
    setHookError(null)
    setHookOpen(true)
  }

  async function submitHook(e: FormEvent) {
    e.preventDefault()
    setHookError(null)
    setPending('save-hook')
    const target =
      hookTargetKind === 'agent'
        ? { agentId: hookAgentId, workflowId: undefined }
        : { agentId: undefined, workflowId: hookWorkflowId }
    try {
      const secret = hookSecret.trim()
      if (editHookId) {
        await automationsApi.updateHook(workspaceId, editHookId, {
          name: hookName.trim(),
          ...target,
          source: hookSource,
          inputTemplate: hookTemplate,
          // Only send when the user typed a new value — blank keeps the current secret.
          ...(secret ? { secret } : {}),
        })
      } else {
        await automationsApi.createHook(workspaceId, {
          name: hookName.trim(),
          ...(hookTargetKind === 'agent'
            ? { agentId: hookAgentId }
            : { workflowId: hookWorkflowId }),
          source: hookSource,
          inputTemplate: hookTemplate,
          ...(secret ? { secret } : {}),
        })
      }
      setHookOpen(false)
      await load()
    } catch (err) {
      setHookError(
        err instanceof Error
          ? err.message
          : `Unable to ${editHookId ? 'update' : 'create'} hook.`,
      )
    } finally {
      setPending(null)
    }
  }

  function openNewSchedule() {
    setEditSchedId(null)
    setSchedName('')
    setSchedTargetKind('agent')
    setSchedAgentId('')
    setSchedWorkflowId('')
    setSchedCron('0 9 * * 1-5')
    setSchedTimezone(defaultZone)
    setSchedInput('')
    setSchedError(null)
    setSchedOpen(true)
  }

  function openEditSchedule(schedule: TriggerSchedule) {
    setEditSchedId(schedule.id)
    setSchedName(schedule.name)
    setSchedTargetKind(schedule.workflowId ? 'workflow' : 'agent')
    setSchedAgentId(schedule.agentId ?? '')
    setSchedWorkflowId(schedule.workflowId ?? '')
    setSchedCron(schedule.cron)
    setSchedTimezone(schedule.timezone || 'UTC')
    setSchedInput(schedule.input)
    setSchedError(null)
    setSchedOpen(true)
  }

  async function submitSchedule(e: FormEvent) {
    e.preventDefault()
    setSchedError(null)
    if (!isValidCron(schedCron)) {
      setSchedError('Invalid cron expression (5 fields: minute hour day month weekday).')
      return
    }
    setPending('save-schedule')
    const target =
      schedTargetKind === 'agent'
        ? { agentId: schedAgentId, workflowId: undefined }
        : { agentId: undefined, workflowId: schedWorkflowId }
    try {
      if (editSchedId) {
        await automationsApi.updateSchedule(workspaceId, editSchedId, {
          name: schedName.trim(),
          ...target,
          cron: schedCron.trim(),
          timezone: schedTimezone,
          input: schedInput.trim(),
        })
      } else {
        await automationsApi.createSchedule(workspaceId, {
          name: schedName.trim(),
          ...(schedTargetKind === 'agent'
            ? { agentId: schedAgentId }
            : { workflowId: schedWorkflowId }),
          cron: schedCron.trim(),
          timezone: schedTimezone,
          input: schedInput.trim(),
        })
      }
      setSchedOpen(false)
      await load()
    } catch (err) {
      setSchedError(
        err instanceof Error
          ? err.message
          : `Unable to ${editSchedId ? 'update' : 'create'} schedule.`,
      )
    } finally {
      setPending(null)
    }
  }

  const preview = useMemo(
    () => (isValidCron(schedCron) ? nextRuns(schedCron, 2, schedTimezone) : []),
    [schedCron, schedTimezone],
  )

  // Dialog timezone options: browser zone + the schedule's own zone (in edit
  // mode) merged with the curated list, deduped, browser zone first.
  const zoneOptions = useMemo(
    () => Array.from(new Set([defaultZone, schedTimezone, ...COMMON_TIMEZONES])),
    [defaultZone, schedTimezone],
  )

  const shortDate = (d: Date, timeZone?: string) =>
    d.toLocaleDateString('en-US', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone,
    }) +
    ' ' +
    d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone })

  const firstRun =
    hooks !== null &&
    schedules !== null &&
    activity !== null &&
    hooks.length === 0 &&
    schedules.length === 0 &&
    activity.length === 0

  return (
    <Reveal className="space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Automations</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Incoming webhooks and cron schedules that trigger your agents
        </p>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {firstRun ? (
        /* ---------- First-run hero ---------- */
        <Card data-reveal>
          <CardContent>
            <div className="flex min-h-72 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <WebhooksLogoIcon className="size-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">Set up your first automation</h2>
              <p className="text-muted-foreground max-w-sm text-sm">
                Webhooks trigger agents from outside events; schedules run them on a cron.
                Deliveries appear here once things start flowing.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button onClick={openNewHook} disabled={!workspaceId}>
                  <PlusIcon />
                  New webhook
                </Button>
                <Button
                  variant="outline"
                  onClick={openNewSchedule}
                  disabled={!workspaceId}
                >
                  <TimerIcon />
                  New schedule
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* ---------- Webhooks ---------- */}
          <Card data-reveal>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <WebhooksLogoIcon className="text-primary size-4.5" />
                    Webhooks
                  </CardTitle>
                  <CardDescription>
                    Copy a hook&apos;s URL into Gmail, Slack, GitHub… every POST triggers
                    the agent.
                  </CardDescription>
                </div>
                <Button size="sm" onClick={openNewHook} disabled={!workspaceId}>
                  <PlusIcon />
                  New webhook
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {hooks === null ? (
                <Skeleton className="h-20 w-full" />
              ) : hooks.length === 0 ? (
                <p className="text-muted-foreground py-8 text-center text-sm">
                  No webhooks yet — create one and paste its URL into the source service.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Target</TableHead>
                      <TableHead>Last delivery</TableHead>
                      <TableHead>Enabled</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {hooks.map((hook) => {
                      const last = lastDeliveryByHook.get(hook.id)
                      return (
                        <TableRow key={hook.id}>
                          <TableCell className="font-medium">{hook.name}</TableCell>
                          <TableCell>
                            <Badge variant="secondary">{hook.source.toLowerCase()}</Badge>
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {targetLabel(hook)}
                          </TableCell>
                          <TableCell>
                            {last ? (
                              <span className="flex items-center gap-1.5 text-sm">
                                <StatusBadge status={last.status} />
                                <span className="text-muted-foreground text-xs">
                                  {formatRelative(last.createdAt)}
                                </span>
                              </span>
                            ) : (
                              <span className="text-muted-foreground text-sm">—</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Switch
                              checked={hook.enabled}
                              disabled={pending !== null}
                              onCheckedChange={async (v: boolean) => {
                                setPending(hook.id)
                                await automationsApi.setHookEnabled(hook.id, v).catch(() => null)
                                await load()
                                setPending(null)
                              }}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => copyUrl(hook)}
                              >
                                {copied === hook.id ? <CheckIcon /> : <CopyIcon />}
                                {copied === hook.id ? 'Copied!' : 'Copy URL'}
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={pending !== null || !hook.enabled}
                                onClick={() => testHook(hook)}
                              >
                                {pending === `test:${hook.id}` ? (
                                  <CircleNotchIcon className="animate-spin" />
                                ) : (
                                  <PaperPlaneTiltIcon />
                                )}
                                Test
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Edit"
                                disabled={pending !== null}
                                onClick={() => openEditHook(hook)}
                              >
                                <PencilSimpleIcon />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Delete"
                                className="text-destructive hover:text-destructive"
                                disabled={pending !== null}
                                onClick={() => setDeleteHookTarget(hook)}
                              >
                                <TrashIcon />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* ---------- Schedules ---------- */}
          <Card data-reveal>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <TimerIcon className="text-primary size-4.5" />
                    Schedules (cron)
                  </CardTitle>
                  <CardDescription>
                    Recurring runs on a cron schedule, executed by the built-in scheduler.
                  </CardDescription>
                </div>
                <Button size="sm" onClick={openNewSchedule} disabled={!workspaceId}>
                  <PlusIcon />
                  New schedule
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {schedules === null ? (
                <Skeleton className="h-20 w-full" />
              ) : schedules.length === 0 ? (
                <p className="text-muted-foreground py-8 text-center text-sm">
                  No schedules yet — set up a recurring task for an agent.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Frequency</TableHead>
                      <TableHead>Next run</TableHead>
                      <TableHead>Target</TableHead>
                      <TableHead>Last tick</TableHead>
                      <TableHead>Enabled</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {schedules.map((schedule) => {
                      const zone = schedule.timezone || 'UTC'
                      const next = nextRuns(schedule.cron, 1, zone)[0]
                      return (
                        <TableRow key={schedule.id}>
                          <TableCell className="font-medium">{schedule.name}</TableCell>
                          <TableCell>
                            <span className="text-sm">{describeCron(schedule.cron, zone)}</span>
                            <p className="text-muted-foreground font-mono text-xs">
                              {schedule.cron}
                            </p>
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm">
                            {schedule.enabled && next ? (
                              <>
                                {next.toLocaleString('en-US', {
                                  weekday: 'short',
                                  day: 'numeric',
                                  month: 'short',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  timeZone: zone,
                                })}
                                <span className="text-muted-foreground/70 ml-1 text-xs">
                                  ({zone})
                                </span>
                              </>
                            ) : (
                              '—'
                            )}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {targetLabel(schedule)}
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm">
                            {schedule.lastFiredAt ? formatRelative(schedule.lastFiredAt) : '—'}
                          </TableCell>
                          <TableCell>
                            <Switch
                              checked={schedule.enabled}
                              disabled={pending !== null}
                              onCheckedChange={async (v: boolean) => {
                                setPending(schedule.id)
                                await automationsApi
                                  .setScheduleEnabled(schedule.id, v)
                                  .catch(() => null)
                                await load()
                                setPending(null)
                              }}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Edit"
                                disabled={pending !== null}
                                onClick={() => openEditSchedule(schedule)}
                              >
                                <PencilSimpleIcon />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Delete"
                                className="text-destructive hover:text-destructive"
                                disabled={pending !== null}
                                onClick={() => setDeleteSchedTarget(schedule)}
                              >
                                <TrashIcon />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* ---------- Activity ---------- */}
          <Card data-reveal>
            <CardHeader>
              <CardTitle className="text-base">Recent activity</CardTitle>
              <CardDescription>The latest deliveries for this workspace.</CardDescription>
            </CardHeader>
            <CardContent>
              {activity === null ? (
                <Skeleton className="h-20 w-full" />
              ) : activity.length === 0 ? (
                <p className="text-muted-foreground py-8 text-center text-sm">
                  No deliveries yet — test a webhook or wait for a cron tick.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Trigger</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Retries</TableHead>
                      <TableHead>Cost</TableHead>
                      <TableHead>When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activity.map((run) => {
                      const href =
                        run.executionIds.length > 0
                          ? `/dashboard/workflows/executions/${run.executionIds[0]}`
                          : run.runIds.length > 0
                            ? `/dashboard/runs/${run.runIds[0]}`
                            : null
                      return (
                        <TableRow
                          key={run.id}
                          role={href ? 'link' : undefined}
                          tabIndex={href ? 0 : undefined}
                          aria-label={
                            href
                              ? `Open ${run.triggerType.toLowerCase()} delivery from ${run.source}`
                              : undefined
                          }
                          className={cn(
                            (run.runIds.length > 0 || run.executionIds.length > 0) &&
                              'cursor-pointer',
                            href &&
                              'focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                          )}
                          onClick={() => {
                            if (run.executionIds.length > 0) {
                              router.push(`/dashboard/workflows/executions/${run.executionIds[0]}`)
                            } else if (run.runIds.length > 0) {
                              router.push(`/dashboard/runs/${run.runIds[0]}`)
                            }
                          }}
                          onKeyDown={(e) => {
                            if (href && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault()
                              router.push(href)
                            }
                          }}
                        >
                          <TableCell>
                            <span className="font-medium">{run.triggerType.toLowerCase()}</span>
                            <p className="text-muted-foreground max-w-52 truncate text-xs">
                              {run.source}
                            </p>
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={run.status} />
                          </TableCell>
                          <TableCell className="tabular-nums">{run.retryCount}</TableCell>
                          <TableCell className="tabular-nums">{formatCost(run.costUsd)}</TableCell>
                          <TableCell className="text-muted-foreground">
                            {formatRelative(run.createdAt)}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {/* ---------- Create hook dialog ---------- */}
      <Dialog open={hookOpen} onOpenChange={setHookOpen}>
        <DialogContent>
          <form onSubmit={submitHook}>
            <DialogHeader>
              <DialogTitle>{editHookId ? 'Edit webhook' : 'New webhook'}</DialogTitle>
              <DialogDescription>
                {editHookId
                  ? 'Update this webhook. Its URL stays the same — deliveries keep flowing.'
                  : 'A unique URL will be generated — every POST to it triggers the selected agent.'}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {hookError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{hookError}</AlertDescription>
                </Alert>
              )}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="hk-name">Name</Label>
                  <Input
                    id="hk-name"
                    value={hookName}
                    onChange={(e) => setHookName(e.target.value)}
                    placeholder="e.g. gmail-inbox"
                    required
                    minLength={2}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Source</Label>
                  <Select
                    value={hookSource}
                    onValueChange={(v) => setHookSource(v as TriggerType)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SOURCES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s.toLowerCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Target</Label>
                  <Select
                    value={hookTargetKind}
                    onValueChange={(v) => setHookTargetKind(v as 'agent' | 'workflow')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent">An agent</SelectItem>
                      <SelectItem value="workflow">A full workflow</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{hookTargetKind === 'agent' ? 'Agent' : 'Workflow'}</Label>
                  {hookTargetKind === 'agent' ? (
                    <Select value={hookAgentId} onValueChange={setHookAgentId}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Choose an agent" />
                      </SelectTrigger>
                      <SelectContent>
                        {agents.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name} · {a.model}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Select value={hookWorkflowId} onValueChange={setHookWorkflowId}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Choose a workflow" />
                      </SelectTrigger>
                      <SelectContent>
                        {workflows.map((w) => (
                          <SelectItem key={w.id} value={w.id}>
                            {w.name} ({w.steps.length} steps)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="hk-template">Input template</Label>
                <Textarea
                  id="hk-template"
                  rows={4}
                  value={hookTemplate}
                  onChange={(e) => setHookTemplate(e.target.value)}
                  required
                />
                <p className="text-muted-foreground text-xs">
                  {'{{payload}}'} = the received JSON body · {'{{source}}'} = the hook source
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="hk-secret">
                  Signing secret{' '}
                  <span className="text-muted-foreground font-normal">(optional)</span>
                </Label>
                <Input
                  id="hk-secret"
                  value={hookSecret}
                  onChange={(e) => setHookSecret(e.target.value)}
                  placeholder={
                    hookHadSecret ? 'Set — type a new value to rotate' : 'e.g. a GitHub webhook secret'
                  }
                  minLength={8}
                  className="font-mono text-sm"
                />
                <p className="text-muted-foreground text-xs">
                  {hookHadSecret
                    ? 'A secret is set. Enter a new value to rotate it, or leave blank to keep it.'
                    : 'When set, deliveries must carry a valid signature (GitHub X-Hub-Signature-256, Slack v0, or X-Hook-Signature).'}
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setHookOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  pending === 'save-hook' ||
                  hookName.trim().length < 2 ||
                  (hookTargetKind === 'agent' ? !hookAgentId : !hookWorkflowId)
                }
              >
                {pending === 'save-hook' && <CircleNotchIcon className="animate-spin" />}
                {editHookId ? 'Save changes' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ---------- Create schedule dialog ---------- */}
      <Dialog open={schedOpen} onOpenChange={setSchedOpen}>
        <DialogContent>
          <form onSubmit={submitSchedule}>
            <DialogHeader>
              <DialogTitle>{editSchedId ? 'Edit schedule' : 'New schedule'}</DialogTitle>
              <DialogDescription>
                The target (agent or workflow) runs on the cron expression, evaluated in the
                timezone you choose below.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {schedError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{schedError}</AlertDescription>
                </Alert>
              )}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="sc-name">Name</Label>
                  <Input
                    id="sc-name"
                    value={schedName}
                    onChange={(e) => setSchedName(e.target.value)}
                    placeholder="e.g. daily-digest"
                    required
                    minLength={2}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Target</Label>
                  <Select
                    value={schedTargetKind}
                    onValueChange={(v) => setSchedTargetKind(v as 'agent' | 'workflow')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent">An agent</SelectItem>
                      <SelectItem value="workflow">A full workflow</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label>{schedTargetKind === 'agent' ? 'Agent' : 'Workflow'}</Label>
                {schedTargetKind === 'agent' ? (
                  <Select value={schedAgentId} onValueChange={setSchedAgentId}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Choose an agent" />
                    </SelectTrigger>
                    <SelectContent>
                      {agents.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.name} · {a.model}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Select value={schedWorkflowId} onValueChange={setSchedWorkflowId}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Choose a workflow" />
                    </SelectTrigger>
                    <SelectContent>
                      {workflows.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {w.name} ({w.steps.length} steps)
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div className="space-y-2">
                <Label>Frequency</Label>
                <div className="flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map((preset) => (
                    <Button
                      key={preset.cron}
                      type="button"
                      size="xs"
                      variant={schedCron === preset.cron ? 'default' : 'outline'}
                      onClick={() => setSchedCron(preset.cron)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <Input
                  value={schedCron}
                  onChange={(e) => setSchedCron(e.target.value)}
                  className={cn('font-mono', !isValidCron(schedCron) && 'border-destructive')}
                  required
                />
                {isValidCron(schedCron) ? (
                  <p className="text-muted-foreground text-xs">
                    {describeCron(schedCron, schedTimezone)} — next:{' '}
                    {preview.map((d) => shortDate(d, schedTimezone)).join(' · ') || '—'} (
                    {schedTimezone})
                  </p>
                ) : (
                  <p className="text-destructive text-xs">Invalid expression</p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="sc-timezone">Timezone</Label>
                <Select value={schedTimezone} onValueChange={setSchedTimezone}>
                  <SelectTrigger id="sc-timezone" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {zoneOptions.map((tz) => (
                      <SelectItem key={tz} value={tz}>
                        {tz === defaultZone ? `${tz} (browser)` : tz}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-xs">
                  The cron expression is evaluated against this zone&apos;s wall clock.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="sc-input">Task sent to the target</Label>
                <Textarea
                  id="sc-input"
                  rows={3}
                  value={schedInput}
                  onChange={(e) => setSchedInput(e.target.value)}
                  placeholder="e.g. Summarize the workspace activity and write the report to reports/"
                  required
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setSchedOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  pending === 'save-schedule' ||
                  schedName.trim().length < 2 ||
                  !isValidCron(schedCron) ||
                  (schedTargetKind === 'agent' ? !schedAgentId : !schedWorkflowId)
                }
              >
                {pending === 'save-schedule' && <CircleNotchIcon className="animate-spin" />}
                {editSchedId ? 'Save changes' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ---------- Delete webhook confirmation ---------- */}
      <AlertDialog
        open={deleteHookTarget !== null}
        onOpenChange={(o) => !o && setDeleteHookTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteHookTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the webhook. Its URL stops working immediately, so
              any service still posting to it will fail. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteHook}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ---------- Delete schedule confirmation ---------- */}
      <AlertDialog
        open={deleteSchedTarget !== null}
        onOpenChange={(o) => !o && setDeleteSchedTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteSchedTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the schedule — its target will no longer run on
              this cron. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteSchedule}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Reveal>
  )
}

export default function AutomationsPage() {
  return (
    <Suspense>
      <AutomationsPageInner />
    </Suspense>
  )
}
