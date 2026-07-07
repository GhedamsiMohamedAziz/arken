'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ArrowClockwiseIcon,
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
import { platformApi, type Run, type RunStatus } from '@/lib/platform-api'

const ALL = '__all__'
const STATUSES: RunStatus[] = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED']
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'])

export default function RunsPage() {
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<string>(ALL)
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const router = useRouter()

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const res = await platformApi.listRuns({
          status: statusFilter === ALL ? undefined : (statusFilter as RunStatus),
          cursor,
          limit: 20,
        })
        setRuns((prev) => (cursor && prev ? [...prev, ...res.runs] : res.runs))
        setNextCursor(res.nextCursor)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load runs.')
      }
    },
    [statusFilter],
  )

  useEffect(() => {
    setRuns(null)
    load()
  }, [load])

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Runs</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Every agent execution across your workspaces
          </p>
        </div>
        <div className="flex gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40">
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
            <div className="flex min-h-72 flex-col items-center justify-center gap-1 text-center">
              <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
                <ListChecksIcon className="size-6" />
              </div>
              <h2 className="mt-4 text-lg font-semibold">No runs yet</h2>
              <p className="text-muted-foreground max-w-xs text-sm">
                Open a workspace and run an agent — executions will show up here.
              </p>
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
                      className="cursor-pointer"
                      onClick={() => router.push(`/dashboard/runs/${run.id}`)}
                    >
                      <TableCell className="font-medium">{run.agentName}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {run.workspaceName}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={run.status} />
                      </TableCell>
                      <TableCell>{formatDuration(run.startedAt, run.finishedAt)}</TableCell>
                      <TableCell className="tabular-nums">
                        {formatTokens(run.inputTokens)} / {formatTokens(run.outputTokens)}
                      </TableCell>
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

    </Reveal>
  )
}
