'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  ArrowClockwiseIcon,
  CircleNotchIcon,
  LightningIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Reveal } from '@/components/reveal'
import { formatCost, formatRelative, formatTokens } from '@/components/status-badge'
import { request } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/utils'

const ALL = '__all__'
const STATUSES = ['pending', 'running', 'success', 'failed', 'cancelled'] as const
const TYPES = ['WEBHOOK', 'CRON', 'GMAIL', 'SLACK', 'GITHUB', 'CALENDAR', 'NOTION', 'INTERNAL'] as const

const STATUS_STYLE: Record<string, string> = {
  PENDING: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  RUNNING: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  SUCCESS: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  FAILED: 'bg-red-500/10 text-red-700 dark:text-red-400',
  CANCELLED: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
}

interface AdminTriggerRun {
  runId: string
  extRunId: string | null
  status: keyof typeof STATUS_STYLE
  triggerType: string
  source: string
  tenantId: string
  tenantName: string
  workspaceId: string
  workspaceName: string | null
  agentName: string | null
  startedAt: string | null
  durationMs: number | null
  retryCount: number
  costUsd: number
  inputTokens: number
  outputTokens: number
  platformRunIds: string[]
  errorMessage: string | null
  createdAt: string
}

interface Detail {
  run: AdminTriggerRun
  payloadSummary: unknown
  hook: { name: string } | null
  schedule: { name: string; cron: string } | null
  timeline: Array<{ at: string; label: string }>
  traces: Array<{
    run: { id: string; agentName: string; status: string }
    events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>
    tools: Array<{ server: string; tool: string; calls: number; failures: number }>
  }>
}

export default function AdminTriggersPage() {
  const { user } = useAuth()
  const [runs, setRuns] = useState<AdminTriggerRun[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState(ALL)
  const [type, setType] = useState(ALL)
  const [tenantId, setTenantId] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [detail, setDetail] = useState<Detail | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const qs = new URLSearchParams({ limit: '25' })
        if (status !== ALL) qs.set('status', status)
        if (type !== ALL) qs.set('triggerType', type)
        if (tenantId.trim()) qs.set('tenantId', tenantId.trim())
        if (workspaceId.trim()) qs.set('workspaceId', workspaceId.trim())
        if (from) qs.set('from', new Date(`${from}T00:00:00`).toISOString())
        if (to) qs.set('to', new Date(`${to}T23:59:59`).toISOString())
        if (cursor) qs.set('cursor', cursor)
        const res = await request<{ runs: AdminTriggerRun[]; nextCursor: string | null }>(
          `/api/admin/triggerdev/runs?${qs.toString()}`,
        )
        setRuns((prev) => (cursor && prev ? [...prev, ...res.runs] : res.runs))
        setNextCursor(res.nextCursor)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load trigger runs.')
      }
    },
    [status, type, tenantId, workspaceId, from, to],
  )

  useEffect(() => {
    setRuns(null)
    load()
  }, [load])

  async function openDetail(id: string) {
    try {
      setDetail(await request<Detail>(`/api/admin/triggerdev/runs/${id}`))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load detail.')
    }
  }

  if (user && !user.isPlatformAdmin) {
    return (
      <Card>
        <CardContent className="flex min-h-64 flex-col items-center justify-center gap-2 text-center">
          <ShieldCheckIcon className="text-muted-foreground size-10" />
          <h2 className="text-lg font-semibold">Platform admin only</h2>
          <p className="text-muted-foreground max-w-sm text-sm">
            This view shows executions across every tenant and requires platform
            administrator access.
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <LightningIcon weight="fill" className="text-primary size-6" />
            Trigger runs
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Platform-wide Trigger.dev orchestration — all tenants
          </p>
        </div>
        <Button variant="outline" size="icon" aria-label="Refresh" onClick={() => load()}>
          <ArrowClockwiseIcon />
        </Button>
      </div>

      {/* Filters */}
      <Card data-reveal>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All</SelectItem>
                  {STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Trigger type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All</SelectItem>
                  {TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t.toLowerCase()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Tenant ID</Label>
              <Input
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                placeholder="Any"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Workspace ID</Label>
              <Input
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
                placeholder="Any"
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">From</Label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">To</Label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9" />
            </div>
          </div>
        </CardContent>
      </Card>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardContent>
          {runs === null ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : runs.length === 0 ? (
            <p className="text-muted-foreground py-16 text-center text-sm">
              No trigger runs match these filters.
            </p>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Trigger</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Tenant</TableHead>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Agent</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Retries</TableHead>
                    <TableHead>Cost</TableHead>
                    <TableHead>When</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow
                      key={run.runId}
                      className="cursor-pointer"
                      onClick={() => openDetail(run.runId)}
                    >
                      <TableCell>
                        <span className="font-medium">{run.triggerType.toLowerCase()}</span>
                        <p className="text-muted-foreground max-w-40 truncate text-xs">
                          {run.source}
                        </p>
                      </TableCell>
                      <TableCell>
                        <Badge className={cn('border-0 font-medium', STATUS_STYLE[run.status])}>
                          {run.status.toLowerCase()}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-32 truncate">{run.tenantName}</TableCell>
                      <TableCell className="text-muted-foreground max-w-32 truncate">
                        {run.workspaceName ?? '—'}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {run.agentName ?? '—'}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {run.durationMs !== null ? `${run.durationMs}ms` : '—'}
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
              {nextCursor && (
                <div className="mt-4 flex justify-center">
                  <Button
                    variant="outline"
                    disabled={loadingMore}
                    onClick={async () => {
                      setLoadingMore(true)
                      await load(nextCursor)
                      setLoadingMore(false)
                    }}
                  >
                    {loadingMore && <CircleNotchIcon className="animate-spin" />}
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Detail drawer */}
      <Sheet open={detail !== null} onOpenChange={(o) => !o && setDetail(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          {detail && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  {detail.run.triggerType.toLowerCase()} · {detail.run.source}
                  <Badge className={cn('border-0', STATUS_STYLE[detail.run.status])}>
                    {detail.run.status.toLowerCase()}
                  </Badge>
                </SheetTitle>
                <SheetDescription>
                  {detail.run.tenantName} / {detail.run.workspaceName} ·{' '}
                  {formatTokens(detail.run.inputTokens)} in /{' '}
                  {formatTokens(detail.run.outputTokens)} out · {formatCost(detail.run.costUsd)} ·{' '}
                  {detail.run.retryCount} retries
                  {detail.run.extRunId && <> · trigger.dev: {detail.run.extRunId}</>}
                </SheetDescription>
              </SheetHeader>

              <div className="space-y-5 px-4 pb-8">
                <div>
                  <h3 className="mb-1.5 text-sm font-medium">Execution timeline</h3>
                  <div className="space-y-1.5 rounded-xl border p-3">
                    {detail.timeline.map((t, i) => (
                      <div key={i} className="flex items-baseline gap-3 text-sm">
                        <span className="text-muted-foreground shrink-0 font-mono text-xs">
                          {new Date(t.at).toLocaleTimeString()}
                        </span>
                        <span>{t.label}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {detail.traces.map((trace) => (
                  <div key={trace.run.id}>
                    <h3 className="mb-1.5 text-sm font-medium">
                      Run {trace.run.id.slice(0, 10)}… · {trace.run.agentName}
                    </h3>
                    <div className="bg-muted/30 space-y-1 rounded-xl border p-3 text-sm">
                      {trace.events.map((e) => (
                        <div key={e.seq} className="flex gap-2">
                          <span className="text-muted-foreground shrink-0 font-mono text-xs">
                            #{e.seq}
                          </span>
                          <span className="font-medium">{e.type}</span>
                          <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                            {JSON.stringify(e.payload)}
                          </span>
                        </div>
                      ))}
                      {trace.tools.length > 0 && (
                        <div className="text-muted-foreground pt-1 text-xs">
                          MCP calls:{' '}
                          {trace.tools
                            .map((t) => `${t.server}/${t.tool} ×${t.calls}`)
                            .join(', ')}
                        </div>
                      )}
                    </div>
                  </div>
                ))}

                {detail.run.errorMessage && (
                  <div>
                    <h3 className="text-destructive mb-1.5 text-sm font-medium">Error</h3>
                    <div className="bg-destructive/5 text-destructive max-h-48 overflow-y-auto rounded-xl p-3 font-mono text-xs whitespace-pre-wrap">
                      {detail.run.errorMessage}
                    </div>
                  </div>
                )}

                <div>
                  <h3 className="mb-1.5 text-sm font-medium">Payload (redacted)</h3>
                  <div className="bg-muted/50 max-h-64 overflow-y-auto rounded-xl p-3 font-mono text-xs whitespace-pre-wrap">
                    {JSON.stringify(detail.payloadSummary, null, 2)}
                  </div>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </Reveal>
  )
}
