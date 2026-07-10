'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  CaretDownIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  LightningIcon,
  MinusCircleIcon,
  PencilSimpleIcon,
  PlayIcon,
  TrashIcon,
  WarningCircleIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Reveal } from '@/components/reveal'
import { cn } from '@/lib/utils'
import {
  marketplaceApi,
  type FlowDetail,
  type FlowRun,
  type FlowStepResult,
} from '@/lib/platform-api'

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const s = Math.round(diff / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

const STEP_STYLE: Record<
  FlowStepResult['status'],
  { icon: typeof CheckCircleIcon; className: string }
> = {
  SUCCEEDED: { icon: CheckCircleIcon, className: 'text-emerald-600 dark:text-emerald-400' },
  FAILED: { icon: XCircleIcon, className: 'text-destructive' },
  SKIPPED: { icon: MinusCircleIcon, className: 'text-muted-foreground' },
}

function RunStatusPill({ status }: { status: FlowRun['status'] }) {
  const map: Record<FlowRun['status'], string> = {
    SUCCEEDED: 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10',
    FAILED: 'border-destructive/30 text-destructive bg-destructive/10',
    RUNNING: 'border-blue-500/30 text-blue-700 dark:text-blue-400 bg-blue-500/10',
    PENDING: 'border-border text-muted-foreground bg-muted',
    CANCELLED: 'border-border text-muted-foreground bg-muted',
  }
  return (
    <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', map[status])}>
      {status.toLowerCase()}
    </span>
  )
}

function StepTrace({ step }: { step: FlowStepResult }) {
  const style = STEP_STYLE[step.status]
  const Icon = style.icon
  const detail =
    step.status === 'FAILED'
      ? step.error
      : step.output !== undefined
        ? JSON.stringify(step.output, null, 2)
        : null
  return (
    <div className="flex gap-2.5">
      <Icon weight="fill" className={cn('mt-0.5 size-4 shrink-0', style.className)} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{step.id}</span>
          <Badge variant="secondary" className="font-mono text-[10px]">
            {step.piece}
          </Badge>
        </div>
        {detail && (
          <pre className="text-muted-foreground mt-1 max-h-40 overflow-auto rounded-md bg-muted/50 p-2 text-xs">
            {detail}
          </pre>
        )}
        {/* Nested branch/loop sub-steps. */}
        {step.children && step.children.length > 0 && (
          <div className="border-muted mt-2 space-y-2 border-l pl-3">
            {step.children.map((child, i) => (
              <StepTrace key={`${child.id}-${i}`} step={child} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function RunRow({ run }: { run: FlowRun }) {
  const [open, setOpen] = useState(false)
  const steps = run.steps ?? []
  return (
    <Card>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <RunStatusPill status={run.status} />
        <span className="text-muted-foreground text-sm">{timeAgo(run.createdAt)}</span>
        <span className="text-muted-foreground ml-auto text-xs">
          {steps.filter((s) => s.status === 'SUCCEEDED').length}/{steps.length} steps
        </span>
        <CaretDownIcon className={cn('text-muted-foreground size-4 transition-transform', open && 'rotate-180')} />
      </button>
      {open && steps.length > 0 && (
        <CardContent className="space-y-3 border-t pt-3">
          {steps.map((s) => (
            <StepTrace key={s.id} step={s} />
          ))}
          {run.error && (
            <p className="text-destructive text-xs">Run error: {run.error}</p>
          )}
        </CardContent>
      )}
    </Card>
  )
}

const TERMINAL: FlowRun['status'][] = ['SUCCEEDED', 'FAILED', 'CANCELLED']

function fmtDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

/**
 * Per-flow health (hardening #5): success rate, avg duration, and a run strip
 * over the recent terminal runs — the "is this flow healthy" trust surface.
 * Only real values from the fetched runs; nothing fabricated.
 */
function FlowHealth({ runs }: { runs: FlowRun[] }) {
  const terminal = runs.filter((r) => TERMINAL.includes(r.status))
  if (terminal.length === 0) return null
  const ok = terminal.filter((r) => r.status === 'SUCCEEDED').length
  const rate = ok / terminal.length
  const durations = terminal
    .map((r) => (r.startedAt && r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null))
    .filter((d): d is number => d !== null && d >= 0)
  const avgMs = durations.length ? durations.reduce((a, d) => a + d, 0) / durations.length : null
  const tone =
    rate >= 0.95
      ? 'text-emerald-600 dark:text-emerald-400'
      : rate >= 0.8
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-destructive'

  return (
    <Card data-reveal>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Health</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <div>
            <p className={cn('text-xl font-semibold tabular-nums', tone)}>{Math.round(rate * 100)}%</p>
            <p className="text-muted-foreground text-xs">Success ({ok}/{terminal.length})</p>
          </div>
          <div>
            <p className="text-xl font-semibold tabular-nums">{avgMs != null ? fmtDuration(avgMs) : '—'}</p>
            <p className="text-muted-foreground text-xs">Avg duration</p>
          </div>
          <div>
            <p className="text-xl font-semibold tabular-nums">{timeAgo(runs[0].createdAt)}</p>
            <p className="text-muted-foreground text-xs">Last run</p>
          </div>
        </div>
        {/* Recent-run strip: oldest → newest, coloured by status. */}
        <div className="flex gap-1">
          {runs
            .slice(0, 24)
            .reverse()
            .map((r) => (
              <span
                key={r.id}
                title={`${r.status.toLowerCase()} · ${timeAgo(r.createdAt)}`}
                className={cn(
                  'h-4 flex-1 rounded-sm',
                  r.status === 'SUCCEEDED'
                    ? 'bg-emerald-500/70'
                    : r.status === 'FAILED'
                      ? 'bg-destructive/70'
                      : r.status === 'RUNNING' || r.status === 'PENDING'
                        ? 'bg-blue-500/50'
                        : 'bg-muted',
                )}
              />
            ))}
        </div>
      </CardContent>
    </Card>
  )
}

export default function FlowDetailPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const flowId = params.id
  const [flow, setFlow] = useState<FlowDetail | null>(null)
  const [runs, setRuns] = useState<FlowRun[] | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [running, setRunning] = useState(false)
  const [uninstalling, setUninstalling] = useState(false)

  const loadRuns = useCallback(() => {
    marketplaceApi
      .listFlowRuns(flowId)
      .then(({ runs }) => setRuns(runs))
      .catch(() => setRuns([]))
  }, [flowId])

  useEffect(() => {
    marketplaceApi
      .getFlow(flowId)
      .then(({ flow }) => setFlow(flow))
      .catch(() => setNotFound(true))
    loadRuns()
  }, [flowId, loadRuns])

  async function handleRun() {
    setRunning(true)
    try {
      await marketplaceApi.runFlow(flowId, {})
      loadRuns()
    } finally {
      setRunning(false)
    }
  }

  async function handleUninstall() {
    setUninstalling(true)
    try {
      await marketplaceApi.deleteFlow(flowId)
      router.push('/dashboard/flows')
    } catch {
      setUninstalling(false)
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

  const steps = flow?.definition?.steps ?? []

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
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            {flow ? (
              <h1 className="text-2xl font-semibold tracking-tight">{flow.name}</h1>
            ) : (
              <Skeleton className="h-8 w-56" />
            )}
            {flow?.description && (
              <p className="text-muted-foreground mt-1 text-sm">{flow.description}</p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" asChild disabled={!flow}>
              <Link href={`/dashboard/flows/${flowId}/edit`}>
                <PencilSimpleIcon />
                Edit
              </Link>
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="icon" disabled={!flow || uninstalling} aria-label="Uninstall flow">
                  {uninstalling ? <CircleNotchIcon className="animate-spin" /> : <TrashIcon />}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Uninstall “{flow?.name}”?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the flow and its run history, and detaches any triggers
                    pointing at it. This cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={handleUninstall}
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  >
                    Uninstall
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Button onClick={handleRun} disabled={running || !flow}>
              {running ? <CircleNotchIcon className="animate-spin" /> : <PlayIcon weight="fill" />}
              Run test
            </Button>
          </div>
        </div>
      </div>

      {/* Definition */}
      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">Flow</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="text-muted-foreground flex items-center gap-2 text-xs font-medium">
            <LightningIcon className="text-primary size-3.5" weight="fill" />
            {flow?.definition?.trigger?.type === 'cron'
              ? 'Runs on a schedule'
              : `Triggered by ${flow?.definition?.trigger?.piece ?? 'webhook'}`}
          </div>
          <ol className="space-y-1.5">
            {steps.map((s, i) => (
              <li key={s.id} className="flex items-center gap-2 text-sm">
                <span className="bg-muted text-muted-foreground flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium tabular-nums">
                  {i + 1}
                </span>
                <span className="truncate">{s.name ?? s.action ?? s.piece}</span>
                <Badge variant="secondary" className="ml-auto shrink-0 font-mono text-[10px]">
                  {s.piece}
                </Badge>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* Health */}
      {runs && runs.length > 0 && <FlowHealth runs={runs} />}

      {/* Run history */}
      <div data-reveal className="space-y-3">
        <h2 className="text-sm font-semibold">Run history</h2>
        {runs === null ? (
          <Skeleton className="h-16 rounded-xl" />
        ) : runs.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
              <WarningCircleIcon className="size-4" />
              No runs yet. Hit “Run test” to execute the flow now.
            </CardContent>
          </Card>
        ) : (
          runs.map((run) => <RunRow key={run.id} run={run} />)
        )}
      </div>
    </Reveal>
  )
}
