'use client'

import Link from 'next/link'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowClockwiseIcon,
  ArrowRightIcon,
  CircleNotchIcon,
  ListChecksIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import {
  StatusBadge,
  formatCost,
  formatDuration,
  formatRelative,
  formatTokens,
} from '@/components/status-badge'
import { platformApi, type Run, type RunStatus, type Workspace } from '@/lib/platform-api'

const ALL = '__all__'
const STATUSES: RunStatus[] = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED']
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'])

function RunsPageInner() {
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<string>(ALL)
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const router = useRouter()
  const pathname = usePathname()
  // Deep-linkable workspace scope (e.g. "View all" from a workspace detail page).
  // "All workspaces" stays the default for this cross-workspace list.
  const searchParams = useSearchParams()
  const workspaceId = searchParams.get('workspaceId') ?? undefined

  /* Options for the workspace filter — selection stays in the URL so filtered
   * views remain shareable. */
  useEffect(() => {
    platformApi
      .listWorkspaces()
      .then(({ workspaces }) => setWorkspaces(workspaces))
      .catch(() => setWorkspaces([]))
  }, [])

  const setWorkspaceFilter = useCallback(
    (id: string) => {
      const params = new URLSearchParams(searchParams.toString())
      if (id === ALL) params.delete('workspaceId')
      else params.set('workspaceId', id)
      const qs = params.toString()
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    },
    [router, pathname, searchParams],
  )

  // Latest query key — set in the load effect below. `load` (used by the poll
  // and pagination) closes over a fixed workspace/filter, so a response that
  // lands after the query changed is dropped instead of overwriting fresh rows.
  const latestKeyRef = useRef(`${workspaceId ?? ''}:${statusFilter}`)

  const load = useCallback(
    async (cursor?: string) => {
      const myKey = `${workspaceId ?? ''}:${statusFilter}`
      try {
        const res = await platformApi.listRuns({
          workspaceId,
          status: statusFilter === ALL ? undefined : (statusFilter as RunStatus),
          cursor,
          limit: 20,
        })
        if (latestKeyRef.current !== myKey) return // stale: workspace/filter changed
        setRuns((prev) => (cursor && prev ? [...prev, ...res.runs] : res.runs))
        setNextCursor(res.nextCursor)
        setError(null)
      } catch (err) {
        if (latestKeyRef.current === myKey) {
          setError(err instanceof Error ? err.message : 'Unable to load runs.')
        }
      }
    },
    [statusFilter, workspaceId],
  )

  // Reset to a skeleton the moment the query (workspace/filter) changes — done
  // during render (not in an effect) so there's no cascading re-render.
  const queryKey = `${workspaceId ?? ''}:${statusFilter}`
  const [loadedKey, setLoadedKey] = useState(queryKey)
  if (loadedKey !== queryKey) {
    setLoadedKey(queryKey)
    setRuns(null)
  }

  // Initial/keyed load. Inlined (not `load()`) so setState lands in an async
  // callback after await, and a cancel flag drops a stale response if the
  // workspace/filter changes mid-flight.
  useEffect(() => {
    latestKeyRef.current = `${workspaceId ?? ''}:${statusFilter}`
    let active = true
    platformApi
      .listRuns({
        workspaceId,
        status: statusFilter === ALL ? undefined : (statusFilter as RunStatus),
        limit: 20,
      })
      .then((res) => {
        if (!active) return
        setRuns(res.runs)
        setNextCursor(res.nextCursor)
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load runs.')
      })
    return () => {
      active = false
    }
  }, [workspaceId, statusFilter])

  // Live freshness: refresh while any visible run is still in flight.
  useEffect(() => {
    if (!runs?.some((r) => !TERMINAL.has(r.status))) return
    const timer = setInterval(() => void load(), 5_000)
    return () => clearInterval(timer)
  }, [runs, load])

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Runs</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {workspaceId
              ? 'Agent executions in the selected workspace'
              : 'Every agent execution across your workspaces'}
          </p>
          {workspaceId && (
            <Button variant="ghost" size="sm" className="mt-1 -ml-2" asChild>
              <Link href="/dashboard/runs">Show all workspaces</Link>
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={workspaceId ?? ALL} onValueChange={setWorkspaceFilter}>
            <SelectTrigger className="w-48" aria-label="Filter by workspace">
              <SelectValue placeholder="Workspace" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All workspaces</SelectItem>
              {(workspaces ?? []).map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40" aria-label="Filter by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All statuses</SelectItem>
              {STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {s.charAt(0) + s.slice(1).toLowerCase()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" aria-label="Refresh" onClick={() => load()}>
            <ArrowClockwiseIcon />
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {error}
            <Button variant="outline" size="sm" onClick={() => load()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardContent>
          {runs === null ? (
            error ? (
              <p className="text-muted-foreground py-10 text-center text-sm">
                Runs could not be loaded.
              </p>
            ) : (
              <div className="space-y-3">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            )
          ) : runs.length === 0 && statusFilter !== ALL ? (
            <div className="flex min-h-72 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <ListChecksIcon className="size-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">
                No {statusFilter.toLowerCase()} runs
              </h2>
              <p className="text-muted-foreground max-w-xs text-sm">
                Nothing matches this status filter right now.
              </p>
              <Button
                variant="ghost"
                className="mt-4"
                onClick={() => setStatusFilter(ALL)}
              >
                Clear filter
              </Button>
            </div>
          ) : runs.length === 0 ? (
            <div className="flex min-h-72 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <ListChecksIcon className="size-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">No runs yet</h2>
              <p className="text-muted-foreground max-w-xs text-sm">
                Open a workspace and run an agent — executions will show up here.
              </p>
              <Button className="mt-4" asChild>
                <Link href="/dashboard/workspaces">
                  Open a workspace
                  <ArrowRightIcon />
                </Link>
              </Button>
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Agent</TableHead>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Tokens</TableHead>
                    <TableHead>Cost</TableHead>
                    <TableHead>Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow
                      key={run.id}
                      role="link"
                      tabIndex={0}
                      aria-label={`Open run ${run.agentName}`}
                      className="focus-visible:ring-ring cursor-pointer focus-visible:outline-none focus-visible:ring-2"
                      onClick={() => router.push(`/dashboard/runs/${run.id}`)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          router.push(`/dashboard/runs/${run.id}`)
                        }
                      }}
                    >
                      <TableCell className="font-medium">{run.agentName}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {run.workspaceName}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={run.status} />
                      </TableCell>
                      <TableCell>{formatDuration(run.startedAt, run.finishedAt)}</TableCell>
                      <TableCell className="font-mono tabular-nums">
                        {formatTokens(run.inputTokens)} / {formatTokens(run.outputTokens)}
                      </TableCell>
                      <TableCell className="font-mono tabular-nums">
                        {formatCost(run.costUsd)}
                      </TableCell>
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

    </Reveal>
  )
}

export default function RunsPage() {
  return (
    <Suspense>
      <RunsPageInner />
    </Suspense>
  )
}
