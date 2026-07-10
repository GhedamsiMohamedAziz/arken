'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowCounterClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowsClockwiseIcon,
  CaretDownIcon,
  CheckCircleIcon,
  CircleIcon,
  CircleNotchIcon,
  ProhibitIcon,
  WarningCircleIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
  const [rerunning, setRerunning] = useState(false)
  const [retrying, setRetrying] = useState(false)
  // Steps the user explicitly toggled — auto-expand never overrides them.
  const userTouched = useRef<Set<number>>(new Set())

  const load = useCallback(async () => {
    try {
      const { execution } = await phase2Api.getExecution(executionId)
      setExecution(execution)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load execution.')
    }
  }, [executionId])

  // load is reused by the polling effect below, so it stays as-is; this
  // effect inlines the initial fetch instead of calling the useCallback.
  useEffect(() => {
    let active = true
    phase2Api
      .getExecution(executionId)
      .then(({ execution }) => {
        if (!active) return
        setExecution(execution)
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load execution.')
      })
    return () => {
      active = false
    }
  }, [executionId])

  useEffect(() => {
    if (!execution || !ACTIVE.has(execution.status)) return
    const timer = setInterval(load, 2_000)
    return () => clearInterval(timer)
  }, [execution, load])

  // Auto-expand the steps that need attention (running or failed) so live
  // progress is visible without a click — unless the user collapsed them.
  useEffect(() => {
    if (!execution?.steps) return
    const attention = execution.steps
      .filter((s) => ['RUNNING', 'QUEUED', 'FAILED', 'TIMEOUT'].includes(s.status))
      .map((s) => s.stepOrder)
      .filter((order) => !userTouched.current.has(order))
    if (attention.length === 0) return
    setExpanded((prev) => {
      if (attention.every((o) => prev.has(o))) return prev
      const next = new Set(prev)
      attention.forEach((o) => next.add(o))
      return next
    })
  }, [execution])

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

  /** Re-run the SAME execution from its failed step (completed steps are kept). */
  async function handleRetry() {
    setRetrying(true)
    setError(null)
    try {
      const { execution: updated } = await phase2Api.retryExecution(executionId)
      setExecution(updated) // now PENDING → the poll effect resumes live updates
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retry.')
    } finally {
      setRetrying(false)
    }
  }

  /** Start a fresh execution of the same workflow with the same input. */
  async function handleRunAgain() {
    if (!execution) return
    setRerunning(true)
    try {
      const { executionId: newId } = await phase2Api.createExecution(
        execution.workflowId,
        execution.input,
      )
      router.push(`/dashboard/workflows/executions/${newId}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run again.')
      setRerunning(false)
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
        {execution && ACTIVE.has(execution.status) ? (
          <Button variant="outline" onClick={handleCancel} disabled={cancelling}>
            {cancelling ? <CircleNotchIcon className="animate-spin" /> : <ProhibitIcon />}
            Cancel execution
          </Button>
        ) : execution ? (
          <div className="flex flex-wrap gap-2">
            {execution.status === 'FAILED' && (
              <Button onClick={handleRetry} disabled={retrying || rerunning}>
                {retrying ? (
                  <CircleNotchIcon className="animate-spin" />
                ) : (
                  <ArrowCounterClockwiseIcon />
                )}
                Retry from failed step
              </Button>
            )}
            <Button variant="outline" onClick={handleRunAgain} disabled={rerunning || retrying}>
              {rerunning ? (
                <CircleNotchIcon className="animate-spin" />
              ) : (
                <ArrowsClockwiseIcon />
              )}
              Run again
            </Button>
          </div>
        ) : null}
      </div>

      {error && (
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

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
                            aria-expanded={isOpen}
                            aria-controls={`step-panel-${step.stepOrder}`}
                            className="hover:bg-muted/60 flex w-full flex-wrap items-center gap-2 rounded-lg px-2 py-1 text-left"
                            onClick={() => {
                              userTouched.current.add(step.stepOrder)
                              setExpanded((prev) => {
                                const next = new Set(prev)
                                if (next.has(step.stepOrder)) next.delete(step.stepOrder)
                                else next.add(step.stepOrder)
                                return next
                              })
                            }}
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
                            <div
                              id={`step-panel-${step.stepOrder}`}
                              className="mt-1 mb-2 space-y-2 px-2"
                            >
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
                                Open run detail
                                <ArrowRightIcon />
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
