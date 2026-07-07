'use client'

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  CheckIcon,
  CircleNotchIcon,
  CopyIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  TimerIcon,
  TrashIcon,
  WarningCircleIcon,
  WebhooksLogoIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { formatCost, formatRelative } from '@/components/status-badge'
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
import { cn } from '@/lib/utils'

const SOURCES: TriggerType[] = ['WEBHOOK', 'GMAIL', 'SLACK', 'GITHUB', 'CALENDAR', 'NOTION']

const STATUS_STYLE: Record<string, string> = {
  PENDING: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  RUNNING: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  SUCCESS: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  FAILED: 'bg-red-500/10 text-red-700 dark:text-red-400',
  CANCELLED: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
}

export default function AutomationsPage() {
  const router = useRouter()
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceId] = useState('')
  const [agents, setAgents] = useState<Agent[]>([])
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [hooks, setHooks] = useState<TriggerHook[] | null>(null)
  const [schedules, setSchedules] = useState<TriggerSchedule[] | null>(null)
  const [activity, setActivity] = useState<TenantTriggerRun[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  // Create hook dialog
  const [hookOpen, setHookOpen] = useState(false)
  const [hookName, setHookName] = useState('')
  const [hookSource, setHookSource] = useState<TriggerType>('WEBHOOK')
  const [hookTargetKind, setHookTargetKind] = useState<'agent' | 'workflow'>('agent')
  const [hookAgentId, setHookAgentId] = useState('')
  const [hookWorkflowId, setHookWorkflowId] = useState('')
  const [hookTemplate, setHookTemplate] = useState(
    'Event received ({{source}}):\n{{payload}}',
  )
  const [hookError, setHookError] = useState<string | null>(null)

  // Create schedule dialog
  const [schedOpen, setSchedOpen] = useState(false)
  const [schedName, setSchedName] = useState('')
  const [schedTargetKind, setSchedTargetKind] = useState<'agent' | 'workflow'>('agent')
  const [schedAgentId, setSchedAgentId] = useState('')
  const [schedWorkflowId, setSchedWorkflowId] = useState('')
  const [schedCron, setSchedCron] = useState('0 9 * * 1-5')
  const [schedInput, setSchedInput] = useState('')
  const [schedError, setSchedError] = useState<string | null>(null)

  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => {
        setWorkspaces(workspaces)
        if (workspaces.length > 0) setWorkspaceId((prev) => prev || workspaces[0].id)
      })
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

  useEffect(() => {
    setHooks(null)
    setSchedules(null)
    setActivity(null)
    load()
  }, [load])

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

  async function createHook(e: FormEvent) {
    e.preventDefault()
    setHookError(null)
    setPending('create-hook')
    try {
      await automationsApi.createHook(workspaceId, {
        name: hookName.trim(),
        ...(hookTargetKind === 'agent'
          ? { agentId: hookAgentId }
          : { workflowId: hookWorkflowId }),
        source: hookSource,
        inputTemplate: hookTemplate,
      })
      setHookOpen(false)
      setHookName('')
      await load()
    } catch (err) {
      setHookError(err instanceof Error ? err.message : 'Unable to create hook.')
    } finally {
      setPending(null)
    }
  }

  async function createSchedule(e: FormEvent) {
    e.preventDefault()
    setSchedError(null)
    if (!isValidCron(schedCron)) {
      setSchedError('Expression cron invalide (5 champs : min heure jour mois jour-semaine).')
      return
    }
    setPending('create-schedule')
    try {
      await automationsApi.createSchedule(workspaceId, {
        name: schedName.trim(),
        ...(schedTargetKind === 'agent'
          ? { agentId: schedAgentId }
          : { workflowId: schedWorkflowId }),
        cron: schedCron.trim(),
        input: schedInput.trim(),
      })
      setSchedOpen(false)
      setSchedName('')
      setSchedInput('')
      await load()
    } catch (err) {
      setSchedError(err instanceof Error ? err.message : 'Unable to create schedule.')
    } finally {
      setPending(null)
    }
  }

  const preview = useMemo(
    () => (isValidCron(schedCron) ? nextRuns(schedCron, 2) : []),
    [schedCron],
  )

  const shortDate = (d: Date) =>
    d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }) +
    ' ' +
    d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Automations</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Webhooks entrants et crons qui déclenchent vos agents via Trigger.dev
          </p>
        </div>
        <Select value={workspaceId} onValueChange={setWorkspaceId}>
          <SelectTrigger className="w-48">
            <SelectValue placeholder="Workspace" />
          </SelectTrigger>
          <SelectContent>
            {(workspaces ?? []).map((ws) => (
              <SelectItem key={ws.id} value={ws.id}>
                {ws.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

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
                Copiez l&apos;URL d&apos;un hook dans Gmail, Slack, GitHub… chaque POST déclenche
                l&apos;agent.
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setHookOpen(true)} disabled={!workspaceId}>
              <PlusIcon />
              Nouveau webhook
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {hooks === null ? (
            <Skeleton className="h-20 w-full" />
          ) : hooks.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm">
              Aucun webhook — créez-en un et collez son URL dans le service source.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nom</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Cible</TableHead>
                  <TableHead>Dernière livraison</TableHead>
                  <TableHead>Actif</TableHead>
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
                            <Badge className={cn('border-0', STATUS_STYLE[last.status])}>
                              {last.status.toLowerCase()}
                            </Badge>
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
                            {copied === hook.id ? 'Copiée !' : "Copier l'URL"}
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
                            Tester
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Supprimer"
                            className="text-destructive hover:text-destructive"
                            disabled={pending !== null}
                            onClick={async () => {
                              await automationsApi.deleteHook(hook.id).catch(() => null)
                              await load()
                            }}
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
                Exécutions planifiées — via Trigger.dev, ou le scheduler local en dev.
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setSchedOpen(true)} disabled={!workspaceId}>
              <PlusIcon />
              Nouveau schedule
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {schedules === null ? (
            <Skeleton className="h-20 w-full" />
          ) : schedules.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm">
              Aucun schedule — planifiez une tâche récurrente pour un agent.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nom</TableHead>
                  <TableHead>Fréquence</TableHead>
                  <TableHead>Prochaine exécution</TableHead>
                  <TableHead>Cible</TableHead>
                  <TableHead>Dernier tick</TableHead>
                  <TableHead>Actif</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {schedules.map((schedule) => {
                  const next = nextRuns(schedule.cron, 1)[0]
                  return (
                    <TableRow key={schedule.id}>
                      <TableCell className="font-medium">{schedule.name}</TableCell>
                      <TableCell>
                        <span className="text-sm">{describeCron(schedule.cron)}</span>
                        <p className="text-muted-foreground font-mono text-xs">
                          {schedule.cron}
                        </p>
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {schedule.enabled && next ? next.toLocaleString() : '—'}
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
                        <div className="flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Supprimer"
                            className="text-destructive hover:text-destructive"
                            disabled={pending !== null}
                            onClick={async () => {
                              await automationsApi.deleteSchedule(schedule.id).catch(() => null)
                              await load()
                            }}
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
          <CardTitle className="text-base">Activité récente</CardTitle>
          <CardDescription>Les dernières livraisons de ce workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          {activity === null ? (
            <Skeleton className="h-20 w-full" />
          ) : activity.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm">
              Aucune livraison — testez un webhook ou attendez un tick de cron.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Déclencheur</TableHead>
                  <TableHead>Statut</TableHead>
                  <TableHead>Retries</TableHead>
                  <TableHead>Coût</TableHead>
                  <TableHead>Quand</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activity.map((run) => (
                  <TableRow
                    key={run.id}
                    className={cn(
                      (run.runIds.length > 0 || run.executionIds.length > 0) && 'cursor-pointer',
                    )}
                    onClick={() => {
                      if (run.executionIds.length > 0) {
                        router.push(`/dashboard/workflows/executions/${run.executionIds[0]}`)
                      } else if (run.runIds.length > 0) {
                        router.push(`/dashboard/runs/${run.runIds[0]}`)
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
                      <Badge className={cn('border-0', STATUS_STYLE[run.status])}>
                        {run.status.toLowerCase()}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular-nums">{run.retryCount}</TableCell>
                    <TableCell className="tabular-nums">{formatCost(run.costUsd)}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRelative(run.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* ---------- Create hook dialog ---------- */}
      <Dialog open={hookOpen} onOpenChange={setHookOpen}>
        <DialogContent>
          <form onSubmit={createHook}>
            <DialogHeader>
              <DialogTitle>Nouveau webhook</DialogTitle>
              <DialogDescription>
                Une URL unique sera générée — chaque POST dessus déclenche l&apos;agent choisi.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {hookError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{hookError}</AlertDescription>
                </Alert>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="hk-name">Nom</Label>
                  <Input
                    id="hk-name"
                    value={hookName}
                    onChange={(e) => setHookName(e.target.value)}
                    placeholder="ex. gmail-inbox"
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
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Cible</Label>
                  <Select
                    value={hookTargetKind}
                    onValueChange={(v) => setHookTargetKind(v as 'agent' | 'workflow')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent">Un agent</SelectItem>
                      <SelectItem value="workflow">Un workflow complet</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{hookTargetKind === 'agent' ? 'Agent' : 'Workflow'}</Label>
                  {hookTargetKind === 'agent' ? (
                    <Select value={hookAgentId} onValueChange={setHookAgentId}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Choisir l'agent" />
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
                        <SelectValue placeholder="Choisir le workflow" />
                      </SelectTrigger>
                      <SelectContent>
                        {workflows.map((w) => (
                          <SelectItem key={w.id} value={w.id}>
                            {w.name} ({w.steps.length} étapes)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="hk-template">Template d&apos;input</Label>
                <Textarea
                  id="hk-template"
                  rows={4}
                  value={hookTemplate}
                  onChange={(e) => setHookTemplate(e.target.value)}
                  required
                />
                <p className="text-muted-foreground text-xs">
                  {'{{payload}}'} = le corps JSON reçu · {'{{source}}'} = la source du hook
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setHookOpen(false)}>
                Annuler
              </Button>
              <Button
                type="submit"
                disabled={
                  pending === 'create-hook' ||
                  hookName.trim().length < 2 ||
                  (hookTargetKind === 'agent' ? !hookAgentId : !hookWorkflowId)
                }
              >
                {pending === 'create-hook' && <CircleNotchIcon className="animate-spin" />}
                Créer
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ---------- Create schedule dialog ---------- */}
      <Dialog open={schedOpen} onOpenChange={setSchedOpen}>
        <DialogContent>
          <form onSubmit={createSchedule}>
            <DialogHeader>
              <DialogTitle>Nouveau schedule</DialogTitle>
              <DialogDescription>
                La cible (agent ou workflow) sera exécutée selon l&apos;expression cron, en heure locale du serveur.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {schedError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{schedError}</AlertDescription>
                </Alert>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="sc-name">Nom</Label>
                  <Input
                    id="sc-name"
                    value={schedName}
                    onChange={(e) => setSchedName(e.target.value)}
                    placeholder="ex. daily-digest"
                    required
                    minLength={2}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Cible</Label>
                  <Select
                    value={schedTargetKind}
                    onValueChange={(v) => setSchedTargetKind(v as 'agent' | 'workflow')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent">Un agent</SelectItem>
                      <SelectItem value="workflow">Un workflow complet</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label>{schedTargetKind === 'agent' ? 'Agent' : 'Workflow'}</Label>
                {schedTargetKind === 'agent' ? (
                  <Select value={schedAgentId} onValueChange={setSchedAgentId}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Choisir l'agent" />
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
                      <SelectValue placeholder="Choisir le workflow" />
                    </SelectTrigger>
                    <SelectContent>
                      {workflows.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {w.name} ({w.steps.length} étapes)
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div className="space-y-2">
                <Label>Fréquence</Label>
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
                    {describeCron(schedCron)} — prochaines : {preview.map(shortDate).join(' · ') || '—'}
                  </p>
                ) : (
                  <p className="text-destructive text-xs">Expression invalide</p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="sc-input">Tâche envoyée à la cible</Label>
                <Textarea
                  id="sc-input"
                  rows={3}
                  value={schedInput}
                  onChange={(e) => setSchedInput(e.target.value)}
                  placeholder="ex. Résume l'activité du workspace et écris le rapport dans reports/"
                  required
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setSchedOpen(false)}>
                Annuler
              </Button>
              <Button
                type="submit"
                disabled={
                  pending === 'create-schedule' ||
                  schedName.trim().length < 2 ||
                  !isValidCron(schedCron) ||
                  (schedTargetKind === 'agent' ? !schedAgentId : !schedWorkflowId)
                }
              >
                {pending === 'create-schedule' && <CircleNotchIcon className="animate-spin" />}
                Créer
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Reveal>
  )
}
