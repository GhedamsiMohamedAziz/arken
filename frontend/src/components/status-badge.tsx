import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type {
  ApprovalStatus,
  ExecutionStatus,
  RunStatus,
  TriggerRunStatus,
  WorkspaceStatus,
} from '@/lib/platform-api'

const STYLES: Record<string, string> = {
  // Workspace
  CREATING: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  RUNNING: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  STOPPED: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
  ERROR: 'bg-red-500/10 text-red-700 dark:text-red-400',
  DELETED: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
  // Runs & workflow executions
  QUEUED: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  PENDING: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  WAITING_APPROVAL: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  SUCCEEDED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  // Trigger runs (same emerald treatment as SUCCEEDED)
  SUCCESS: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  FAILED: 'bg-red-500/10 text-red-700 dark:text-red-400',
  TIMEOUT: 'bg-orange-500/10 text-orange-700 dark:text-orange-400',
  CANCELLED: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
  // Approvals
  APPROVED: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  REJECTED: 'bg-red-500/10 text-red-700 dark:text-red-400',
  EXPIRED: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
}

const PULSE = new Set(['CREATING', 'QUEUED', 'RUNNING', 'PENDING', 'WAITING_APPROVAL'])

export function StatusBadge({
  status,
}: {
  status: WorkspaceStatus | RunStatus | ExecutionStatus | ApprovalStatus | TriggerRunStatus
}) {
  const label =
    status === 'WAITING_APPROVAL'
      ? 'Awaiting approval'
      : status === 'TIMEOUT'
        ? 'Timed out'
        : status.charAt(0) + status.slice(1).toLowerCase()
  return (
    <Badge className={cn('border-0 font-medium', STYLES[status])}>
      <span
        className={cn(
          'size-1.5 rounded-full bg-current',
          PULSE.has(status) && 'animate-pulse',
        )}
      />
      {label}
    </Badge>
  )
}

export function formatCost(usd: number): string {
  if (usd === 0) return '$0.00'
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`
  return String(count)
}

export function formatDuration(startedAt: string | null, finishedAt: string | null): string {
  if (!startedAt) return '—'
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now()
  const seconds = Math.max(0, Math.round((end - new Date(startedAt).getTime()) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function formatRelative(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
