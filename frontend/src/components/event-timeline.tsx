'use client'

import { useEffect, useRef, useState } from 'react'
import {
  ArrowsLeftRightIcon,
  CheckCircleIcon,
  FileArrowUpIcon,
  InfoIcon,
  PlayCircleIcon,
  SparkleIcon,
  WrenchIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { formatCost, formatTokens } from '@/components/status-badge'
import {
  streamRunEvents,
  type RunEvent,
  type RunEventType,
} from '@/lib/platform-api'
import { cn } from '@/lib/utils'

const ICONS: Record<RunEventType, { icon: typeof InfoIcon; className: string }> = {
  RUN_STARTED: { icon: PlayCircleIcon, className: 'text-primary' },
  RUN_PROGRESS: { icon: InfoIcon, className: 'text-muted-foreground' },
  LLM_CALL: { icon: SparkleIcon, className: 'text-violet-500' },
  TOOL_CALL: { icon: WrenchIcon, className: 'text-amber-500' },
  FILE_WRITE: { icon: FileArrowUpIcon, className: 'text-sky-500' },
  AGENT_SWITCH: { icon: ArrowsLeftRightIcon, className: 'text-fuchsia-500' },
  RUN_COMPLETED: { icon: CheckCircleIcon, className: 'text-emerald-500' },
  RUN_FAILED: { icon: XCircleIcon, className: 'text-red-500' },
}

const ALL = '__all__'
const TYPES: RunEventType[] = [
  'RUN_STARTED',
  'RUN_PROGRESS',
  'LLM_CALL',
  'TOOL_CALL',
  'FILE_WRITE',
  'AGENT_SWITCH',
  'RUN_COMPLETED',
  'RUN_FAILED',
]

const EVENT_LABEL: Record<RunEventType, string> = {
  RUN_STARTED: 'Run started',
  RUN_PROGRESS: 'Run progress',
  LLM_CALL: 'LLM call',
  TOOL_CALL: 'Tool call',
  FILE_WRITE: 'File write',
  AGENT_SWITCH: 'Agent switch',
  RUN_COMPLETED: 'Run completed',
  RUN_FAILED: 'Run failed',
}

const TYPE_LABEL: Record<string, string> = {
  PLANNER: 'Planner',
  DEVELOPER: 'Developer',
  QA: 'QA',
  REVIEWER: 'Reviewer',
  MARKETING: 'Marketing',
  CUSTOM: 'Custom',
}

const KIND_LABEL: Record<string, string> = {
  SINGLE: 'single agent',
  WORKFLOW_STEP: 'workflow step',
  DELEGATED: 'delegated run',
}

const PROVIDER_LABEL: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
}

const REASON_LABEL: Record<string, string> = {
  TIMEOUT: 'timed out',
  ERROR: 'error',
  CANCELLED: 'cancelled',
}

function describe(event: RunEvent): string {
  const p = event.payload
  switch (event.type) {
    case 'RUN_STARTED': {
      const agentType = String(p.agentType ?? '')
      const kind = String(p.kind ?? '')
      return `Run started — ${TYPE_LABEL[agentType] ?? agentType} (${String(p.model ?? '')}, ${KIND_LABEL[kind] ?? kind})`
    }
    case 'RUN_PROGRESS':
      return String(p.message ?? '')
    case 'LLM_CALL': {
      const provider = String(p.provider)
      const providerLabel =
        PROVIDER_LABEL[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1)
      return `${providerLabel} · ${String(p.model)} · ${p.durationMs}ms`
    }
    case 'TOOL_CALL':
      return `${String(p.server)}/${String(p.tool)} ${p.success ? 'succeeded' : 'failed'} · ${p.durationMs}ms`
    case 'FILE_WRITE':
      return `${String(p.path)} (${p.bytes} bytes)`
    case 'AGENT_SWITCH':
      return `Delegated to child run ${String(p.childRunId).slice(0, 8)}… (depth ${p.depth})`
    case 'RUN_COMPLETED':
      return p.exitCode === 0 ? 'Run completed' : `Run completed — exit code ${p.exitCode}`
    case 'RUN_FAILED': {
      const message = String(p.errorMessage ?? '')
      const reason = String(p.reason)
      return `Run failed (${REASON_LABEL[reason] ?? reason.toLowerCase()}) — ${message.slice(0, 200)}`
    }
  }
}

/** One event line — shared by the live timeline and the replay player. */
export function EventRow({ event }: { event: RunEvent }) {
  const { icon: Icon, className } = ICONS[event.type]
  return (
    <div className="hover:bg-muted/60 flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm">
      <Icon weight="fill" className={cn('mt-0.5 size-4 shrink-0', className)} />
      <div className="min-w-0 flex-1">
        <span className="break-words">{describe(event)}</span>
        {event.type === 'LLM_CALL' && (
          <span className="text-muted-foreground ml-2 text-xs tabular-nums">
            {formatTokens(Number(event.payload.inputTokens ?? 0))} in /{' '}
            {formatTokens(Number(event.payload.outputTokens ?? 0))} out ·{' '}
            {formatCost(Number(event.payload.costUsd ?? 0))}
          </span>
        )}
      </div>
      <span className="text-muted-foreground shrink-0 font-mono text-[10px]">#{event.seq}</span>
    </div>
  )
}

export function EventTimeline({ runId }: { runId: string }) {
  const [events, setEvents] = useState<RunEvent[]>([])
  const [filter, setFilter] = useState<string>(ALL)
  const [autoScroll, setAutoScroll] = useState(true)
  const [ended, setEnded] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const [loadedRunId, setLoadedRunId] = useState(runId)
  if (loadedRunId !== runId) {
    setLoadedRunId(runId)
    setEvents([])
    setEnded(false)
  }

  useEffect(() => {
    const stop = streamRunEvents(runId, (msg) => {
      if (msg.kind === 'event') {
        setEvents((prev) => {
          if (prev.some((e) => e.seq === msg.event.seq)) return prev
          return [...prev, msg.event].sort((a, b) => a.seq - b.seq)
        })
      } else {
        setEnded(true)
      }
    })
    return stop
  }, [runId])

  useEffect(() => {
    if (autoScroll) {
      containerRef.current?.scrollTo({ top: containerRef.current.scrollHeight })
    }
  }, [events, autoScroll])

  const visible = filter === ALL ? events : events.filter((e) => e.type === filter)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All events ({events.length})</SelectItem>
            {TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {EVENT_LABEL[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Switch id="autoscroll" checked={autoScroll} onCheckedChange={setAutoScroll} />
          <Label htmlFor="autoscroll" className="text-muted-foreground text-xs">
            Auto-scroll
          </Label>
        </div>
      </div>

      <div
        ref={containerRef}
        className="bg-muted/30 max-h-[28rem] space-y-0.5 overflow-y-auto rounded-xl border p-3"
      >
        {visible.length === 0 ? (
          <p className="text-muted-foreground py-10 text-center text-sm">
            {ended ? 'No events for this run.' : 'Waiting for events…'}
          </p>
        ) : (
          visible.map((event) => <EventRow key={event.seq} event={event} />)
        )}
      </div>
    </div>
  )
}
