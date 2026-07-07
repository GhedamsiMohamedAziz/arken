'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import {
  ArrowLeftIcon,
  CircleNotchIcon,
  LightningIcon,
  ProhibitIcon,
} from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EventTimeline } from '@/components/event-timeline'
import { TraceTree } from '@/components/trace-tree'
import {
  StatusBadge,
  formatCost,
  formatDuration,
  formatRelative,
  formatTokens,
} from '@/components/status-badge'
import { platformApi, type Run } from '@/lib/platform-api'

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'])

export default function RunDetailPage() {
  const params = useParams<{ id: string }>()
  const runId = params.id
  const [run, setRun] = useState<Run | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)

  const load = useCallback(async () => {
    try {
      const { run } = await platformApi.getRun(runId)
      setRun(run)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load run.')
    }
  }, [runId])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!run || TERMINAL.has(run.status)) return
    const timer = setInterval(load, 2_000)
    return () => clearInterval(timer)
  }, [run, load])

  async function handleCancel() {
    setCancelling(true)
    try {
      const { run: updated } = await platformApi.cancelRun(runId)
      setRun(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel run.')
    } finally {
      setCancelling(false)
    }
  }

  if (!run && !error) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/dashboard/runs"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
          >
            <ArrowLeftIcon className="size-3.5" />
            Runs
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">
              {run?.agentName ?? 'Run'}
            </h1>
            {run && <StatusBadge status={run.status} />}
            {run?.trigger && (
              <Badge variant="secondary" className="gap-1">
                <LightningIcon weight="fill" className="size-3" />
                déclenché par {run.trigger.source}
              </Badge>
            )}
          </div>
          {run && (
            <p className="text-muted-foreground mt-1 text-sm">
              {run.workspaceName} · {formatRelative(run.createdAt)} ·{' '}
              {formatDuration(run.startedAt, run.finishedAt)} ·{' '}
              {formatTokens(run.inputTokens)} in / {formatTokens(run.outputTokens)} out ·{' '}
              {formatCost(run.costUsd)}
            </p>
          )}
        </div>
        {run && !TERMINAL.has(run.status) && (
          <Button variant="outline" onClick={handleCancel} disabled={cancelling}>
            {cancelling ? <CircleNotchIcon className="animate-spin" /> : <ProhibitIcon />}
            Cancel run
          </Button>
        )}
      </div>

      {error && <p className="text-destructive text-sm">{error}</p>}

      {run && (
        <Card>
          <CardContent>
            <Tabs defaultValue="timeline">
              <TabsList>
                <TabsTrigger value="timeline">Event timeline</TabsTrigger>
                <TabsTrigger value="output">Output</TabsTrigger>
                <TabsTrigger value="trace">Trace</TabsTrigger>
              </TabsList>

              <TabsContent value="timeline" className="pt-4">
                <EventTimeline runId={run.id} />
              </TabsContent>

              <TabsContent value="output" className="space-y-4 pt-4">
                <div>
                  <h3 className="mb-1.5 text-sm font-medium">Task</h3>
                  <div className="bg-muted/50 rounded-xl p-3 text-sm whitespace-pre-wrap">
                    {run.input}
                  </div>
                </div>
                {run.output !== null && (
                  <div>
                    <h3 className="mb-1.5 text-sm font-medium">Output</h3>
                    {/* Untrusted agent output — escaped text only. */}
                    <div className="bg-muted/50 max-h-96 overflow-y-auto rounded-xl p-3 text-sm whitespace-pre-wrap">
                      {run.output || '(empty)'}
                    </div>
                  </div>
                )}
                {run.errorMessage && (
                  <div>
                    <h3 className="text-destructive mb-1.5 text-sm font-medium">Error</h3>
                    <div className="bg-destructive/5 text-destructive max-h-64 overflow-y-auto rounded-xl p-3 font-mono text-xs whitespace-pre-wrap">
                      {run.errorMessage}
                    </div>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="trace" className="pt-4">
                <TraceTree runId={run.id} />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
