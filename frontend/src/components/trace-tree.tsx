'use client'

import { useEffect, useState } from 'react'
import {
  CaretDownIcon,
  CaretRightIcon,
  TreeStructureIcon,
  WarningCircleIcon,
  WrenchIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge, formatCost, formatTokens } from '@/components/status-badge'
import { phase2Api, type TraceNode } from '@/lib/platform-api'
import { cn } from '@/lib/utils'

const KIND_LABEL: Record<string, string> = {
  SINGLE: 'single agent',
  WORKFLOW_STEP: 'workflow step',
  DELEGATED: 'delegated',
}

function Node({ node, depth }: { node: TraceNode; depth: number }) {
  const [open, setOpen] = useState(depth === 0)
  const hasDetail = node.children.length > 0 || node.events.length > 0 || node.tools.length > 0

  return (
    <div className={cn(depth > 0 && 'border-muted ml-4 border-l pl-4')}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="hover:bg-muted/60 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm"
      >
        {hasDetail ? (
          open ? (
            <CaretDownIcon className="text-muted-foreground size-3.5 shrink-0" />
          ) : (
            <CaretRightIcon className="text-muted-foreground size-3.5 shrink-0" />
          )
        ) : (
          <span className="size-3.5 shrink-0" />
        )}
        <span className="font-medium">{node.run.agentName}</span>
        <Badge variant="secondary" className="text-[10px]">
          {KIND_LABEL[node.run.kind] ?? node.run.kind.replaceAll('_', ' ').toLowerCase()}
          {node.run.stepOrder !== null && ` #${node.run.stepOrder}`}
        </Badge>
        <StatusBadge status={node.run.status} />
        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
          {formatTokens(node.costs.aggregated.inputTokens + node.costs.aggregated.outputTokens)}{' '}
          tok · {formatCost(node.costs.aggregated.costUsd)}
        </span>
      </button>

      {open && (
        <div className="space-y-1 pb-1">
          {node.tools.length > 0 && (
            <div className="text-muted-foreground ml-8 flex flex-wrap gap-1.5 text-xs">
              {node.tools.map((t) => (
                <span
                  key={`${t.server}/${t.tool}`}
                  className="bg-muted inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                >
                  <WrenchIcon className="size-3" />
                  {t.server}/{t.tool} ×{t.calls}
                  {t.failures > 0 && <span className="text-red-500">({t.failures} failed)</span>}
                </span>
              ))}
            </div>
          )}
          {node.events.length > 0 && (
            <div className="text-muted-foreground ml-8 text-xs">
              {node.events.length} events · #1–#{node.events[node.events.length - 1]?.seq}
            </div>
          )}
          {node.children.map((child) => (
            <Node key={child.run.id} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  )
}

export function TraceTree({ runId }: { runId: string }) {
  const [trace, setTrace] = useState<TraceNode | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    phase2Api
      .getRunTrace(runId)
      .then(setTrace)
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Unable to load the execution tree.'),
      )
  }, [runId])

  if (error)
    return (
      <Alert variant="destructive">
        <WarningCircleIcon />
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  if (!trace) return <Skeleton className="h-32 w-full" />

  return (
    <div className="space-y-2">
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <TreeStructureIcon className="size-4" />
        Execution tree — cost badges aggregate each node and its descendants.
      </div>
      <div className="rounded-xl border p-2">
        <Node node={trace} depth={0} />
      </div>
    </div>
  )
}
