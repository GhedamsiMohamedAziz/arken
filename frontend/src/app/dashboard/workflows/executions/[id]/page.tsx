'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeftIcon,
  CaretDownIcon,
  CheckCircleIcon,
  CircleIcon,
  CircleNotchIcon,
  ProhibitIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  StatusBadge,
  formatCost,
  formatDuration,
  formatRelative,
  formatTokens,
} from '@/components/status-badge'
import { phase2Api, type StepRunSummary, type WorkflowExecution } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

const ACTIVE = new Set(['PENDING', 'RUNNING'])

function StepIcon({ status }: { status: StepRunSummary['status'] | 'PENDING' }) {
  if (status === 'SUCCEEDED')
    return <CheckCircleIcon weight="fill" className="size-5 text-emerald-500" />
  if (status === 'RUNNING' || status === 'QUEUED')
    return <CircleNotchIcon className="text-primary size-5 animate-spin" />
  if (status === 'PENDING') return <CircleIcon className="text-muted-foreground/50 size-5" />
  return <XCircleIcon weight="fill" className="size-5 text-red-500" />
}

export default function ExecutionDetailPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const executionId = params.id
  const [execution, setExecution] = useState<WorkflowExecution | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [cancelling, setCancelling] = useState(false)

  const load = useCallback(async () => {
    try {
      const { execution } = await phase2Api.getExecution(executionId)
      setExecution(execution)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load execution.')
    }
  }, [executionId])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!execution || !ACTIVE.has(execution.status)) return
    const timer = setInterval(load, 2_000)
    return () => clearInterval(timer)
  }, [execution, load])

  async function handleCancel() {
    setCancelling(true)
    try {
      const { execution: updated } = await phase2Api.cancelExecution(executionId)
      setExecution(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel.')
    } finally {
      setCancelling(false)
    }
  }

  if (!execution && !error) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  const steps = execution?.steps ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/dashboard/workflows"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
          >
            <ArrowLeftIcon className="size-3.5" />
            Workflows
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">
              {execution?.workflowName ?? 'Execution'}
            </h1>
            {execution && <StatusBadge status={execution.status} />}
          </div>
          {execution && (
            <p className="text-muted-foreground mt-1 text-sm">
              {formatRelative(execution.createdAt)} ·{' '}
              {formatDuration(execution.startedAt, execution.finishedAt)} ·{' '}
              {formatTokens(execution.totalInputTokens)} in /{' '}
              {formatTokens(execution.totalOutputTokens)} out ·{' '}
              {formatCost(execution.totalCostUsd)}
            </p>
          )}
        </div>
        {execution && ACTIVE.has(execution.status) && (
          <Button variant="outline" onClick={handleCancel} disabled={cancelling}>
            {cancelling ? <CircleNotchIcon className="animate-spin" /> : <ProhibitIcon />}
            Cancel execution
          </Button>
        )}
      </div>

      {error && <p className="text-destructive text-sm">{error}</p>}

      {execution && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Input</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="bg-muted/50 rounded-xl p-3 text-sm whitespace-pre-wrap">
                {execution.input}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Steps</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-1">
                {steps.length === 0 && (
                  <p className="text-muted-foreground py-6 text-center text-sm">
                    Steps will appear as the execution starts.
                  </p>
                )}
                {steps.map((step, i) => {
                  const isOpen = expanded.has(step.stepOrder)
                  return (
                    <div key={step.runId}>
                      {i > 0 && <div className="bg-border ml-[9px] h-4 w-px" />}
                      <div className="flex items-start gap-3">
                        <StepIcon status={step.status} />
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            className="hover:bg-muted/60 flex w-full flex-wrap items-center gap-2 rounded-lg px-2 py-1 text-left"
                            onClick={() =>
                              setExpanded((prev) => {
                                const next = new Set(prev)
                                if (next.has(step.stepOrder)) next.delete(step.stepOrder)
                                else next.add(step.stepOrder)
                                return next
                              })
                            }
                          >
                            <span className="text-sm font-medium">
                              {step.stepOrder}. {step.agentName}
                            </span>
                            <StatusBadge status={step.status} />
                            <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                              {formatDuration(step.startedAt, step.finishedAt)} ·{' '}
                              {formatTokens(step.inputTokens + step.outputTokens)} tok ·{' '}
                              {formatCost(step.costUsd)}
                            </span>
                            <CaretDownIcon
                              className={cn(
                                'text-muted-foreground size-3.5 transition-transform',
                                isOpen && 'rotate-180',
                              )}
                            />
                          </button>
                          {isOpen && (
                            <div className="mt-1 mb-2 space-y-2 px-2">
                              {step.output !== null && (
                                <div className="bg-muted/50 max-h-64 overflow-y-auto rounded-xl p-3 text-sm whitespace-pre-wrap">
                                  {step.output || '(empty output)'}
                                </div>
                              )}
                              {step.errorMessage && (
                                <div className="bg-destructive/5 text-destructive max-h-48 overflow-y-auto rounded-xl p-3 font-mono text-xs whitespace-pre-wrap">
                                  {step.errorMessage}
                                </div>
                              )}
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => router.push(`/dashboard/runs/${step.runId}`)}
                              >
                                Open run detail →
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </CardContent>
          </Card>

          {execution.status === 'SUCCEEDED' && execution.output !== null && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Final output</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="bg-muted/50 max-h-96 overflow-y-auto rounded-xl p-3 text-sm whitespace-pre-wrap">
                  {execution.output || '(empty)'}
                </div>
              </CardContent>
            </Card>
          )}
          {execution.errorMessage && execution.status !== 'SUCCEEDED' && (
            <Card className="border-destructive/30">
              <CardHeader>
                <CardTitle className="text-destructive text-base">
                  {execution.status === 'CANCELLED' ? 'Cancelled' : 'Failed'}
                  {execution.failedStepOrder !== null &&
                    ` at step ${execution.failedStepOrder}`}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="bg-destructive/5 text-destructive rounded-xl p-3 font-mono text-xs whitespace-pre-wrap">
                  {execution.errorMessage}
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
