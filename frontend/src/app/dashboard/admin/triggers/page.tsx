'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowClockwiseIcon,
  CircleNotchIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { StatusBadge, formatCost, formatRelative, formatTokens } from '@/components/status-badge'
import { request } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import type { TriggerRunStatus } from '@/lib/platform-api'

const ALL = '__all__'
const STATUSES = ['pending', 'running', 'success', 'failed', 'cancelled'] as const
const TYPES = ['WEBHOOK', 'CRON', 'GMAIL', 'SLACK', 'GITHUB', 'CALENDAR', 'NOTION', 'INTERNAL'] as const

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds}s`
}

function humanizeEvent(type: string): string {
  const words = type
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  if (!words) return type
  return words.charAt(0).toUpperCase() + words.slice(1)
}

interface LookupOption {
  id: string
  label: string
}

/**
 * Searchable tenant/workspace filter. Operators pick by name (server-side
 * case-insensitive contains via `endpoint`) instead of pasting a raw id; the
 * chosen id drives the existing filter query param. Fully keyboard-navigable
 * combobox built from kit primitives — no extra deps.
 */
function LookupCombobox({
  id,
  label,
  placeholder,
  endpoint,
  value,
  onChange,
}: {
  id: string
  label: string
  placeholder: string
  endpoint: string
  value: string
  onChange: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<LookupOption[]>([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [active, setActive] = useState(-1)
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const listboxId = `${id}-listbox`

  // Parent cleared the filter (e.g. Clear filters) — drop the local selection.
  const [prevValue, setPrevValue] = useState(value)
  if (prevValue !== value) {
    setPrevValue(value)
    if (value === '') {
      setSelectedLabel(null)
      setQuery('')
    }
  }

  // Debounced search while the dropdown is open. The loading flag is reset
  // synchronously (during render, keyed on the search params) so the spinner
  // appears immediately, same as the old effect-time `setLoading(true)`.
  const searchKey = `${open}::${endpoint}::${query}`
  const [loadedSearchKey, setLoadedSearchKey] = useState(searchKey)
  if (loadedSearchKey !== searchKey) {
    setLoadedSearchKey(searchKey)
    if (open) setLoading(true)
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const res = await request<{ results: LookupOption[] }>(
          `${endpoint}?q=${encodeURIComponent(query.trim())}`,
        )
        if (cancelled) return
        setOptions(res.results)
        setActive(res.results.length > 0 ? 0 : -1)
      } catch {
        if (!cancelled) setOptions([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, open, endpoint])

  // Dismiss on outside click.
  useEffect(() => {
    if (!open) return
    function onDocClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  function pick(opt: LookupOption) {
    onChange(opt.id)
    setSelectedLabel(opt.label)
    setQuery('')
    setOpen(false)
  }

  function clear() {
    onChange('')
    setSelectedLabel(null)
    setQuery('')
    setOptions([])
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      setActive((i) => (options.length ? (i + 1) % options.length : -1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (options.length ? (i - 1 + options.length) % options.length : -1))
    } else if (e.key === 'Enter') {
      if (open && active >= 0 && options[active]) {
        e.preventDefault()
        pick(options[active])
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        setOpen(false)
      }
    }
  }

  return (
    <div className="space-y-1">
      <Label className="text-xs" htmlFor={id}>
        {label}
      </Label>
      {selectedLabel !== null ? (
        <div className="border-input flex h-9 w-full items-center gap-2 rounded-full border px-4 text-sm">
          <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
          <button
            type="button"
            aria-label={`Clear ${label.toLowerCase()} filter`}
            onClick={clear}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring shrink-0 rounded-full focus-visible:ring-2 focus-visible:outline-none"
          >
            <XIcon className="size-4" />
          </button>
        </div>
      ) : (
        <div ref={containerRef} className="relative">
          <MagnifyingGlassIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              open && active >= 0 && options[active] ? `${id}-opt-${options[active].id}` : undefined
            }
            autoComplete="off"
            value={query}
            placeholder={placeholder}
            className="h-9 pl-9"
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value)
              setOpen(true)
            }}
            onKeyDown={onKeyDown}
          />
          {open && (
            <ul
              id={listboxId}
              role="listbox"
              aria-label={label}
              className="bg-popover text-popover-foreground absolute z-50 mt-1 max-h-64 w-full overflow-auto rounded-xl border p-1 shadow-md"
            >
              {loading ? (
                <li className="text-muted-foreground flex items-center gap-2 px-3 py-2 text-sm">
                  <CircleNotchIcon className="animate-spin" />
                  Searching…
                </li>
              ) : options.length === 0 ? (
                <li className="text-muted-foreground px-3 py-2 text-sm">
                  No matches for “{query.trim()}”.
                </li>
              ) : (
                options.map((opt, i) => (
                  <li
                    key={opt.id}
                    id={`${id}-opt-${opt.id}`}
                    role="option"
                    aria-selected={i === active}
                    className={`cursor-pointer truncate rounded-lg px-3 py-2 text-sm ${
                      i === active ? 'bg-accent text-accent-foreground' : ''
                    }`}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => {
                      // Prevent the input blur from closing before the click lands.
                      e.preventDefault()
                      pick(opt)
                    }}
                  >
                    {opt.label}
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

interface AdminTriggerRun {
  runId: string
  extRunId: string | null
  status: TriggerRunStatus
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
  const [detailOpen, setDetailOpen] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [fetchedAt, setFetchedAt] = useState(0)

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
        if (!cursor) setFetchedAt(Date.now())
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load trigger runs.')
      }
    },
    [status, type, tenantId, workspaceId, from, to],
  )

  // Reset the list synchronously (during render) when the filters change, so
  // the skeleton shows immediately instead of after the effect commits.
  const filterKey = `${status}::${type}::${tenantId}::${workspaceId}::${from}::${to}`
  const [loadedFilterKey, setLoadedFilterKey] = useState(filterKey)
  if (loadedFilterKey !== filterKey) {
    setLoadedFilterKey(filterKey)
    setRuns(null)
  }

  useEffect(() => {
    let active = true
    const qs = new URLSearchParams({ limit: '25' })
    if (status !== ALL) qs.set('status', status)
    if (type !== ALL) qs.set('triggerType', type)
    if (tenantId.trim()) qs.set('tenantId', tenantId.trim())
    if (workspaceId.trim()) qs.set('workspaceId', workspaceId.trim())
    if (from) qs.set('from', new Date(`${from}T00:00:00`).toISOString())
    if (to) qs.set('to', new Date(`${to}T23:59:59`).toISOString())
    request<{ runs: AdminTriggerRun[]; nextCursor: string | null }>(
      `/api/admin/triggerdev/runs?${qs.toString()}`,
    )
      .then((res) => {
        if (!active) return
        setRuns(res.runs)
        setNextCursor(res.nextCursor)
        setFetchedAt(Date.now())
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load trigger runs.')
      })
    return () => {
      active = false
    }
  }, [status, type, tenantId, workspaceId, from, to])

  // Live ops feed: refresh the first page every 30s, paused while the detail
  // drawer is open (so a row the admin is reading doesn't shift underneath).
  useEffect(() => {
    if (detailOpen) return
    const timer = setInterval(() => void load(), 30_000)
    return () => clearInterval(timer)
  }, [detailOpen, load])

  async function openDetail(id: string) {
    // Open the sheet immediately with skeletons; populate when the fetch lands.
    setDetail(null)
    setDetailOpen(true)
    try {
      setDetail(await request<Detail>(`/api/admin/triggerdev/runs/${id}`))
    } catch (err) {
      setDetailOpen(false)
      setError(err instanceof Error ? err.message : 'Unable to load detail.')
    }
  }

  function clearFilters() {
    setStatus(ALL)
    setType(ALL)
    setTenantId('')
    setWorkspaceId('')
    setFrom('')
    setTo('')
  }

  const filtersActive =
    status !== ALL || type !== ALL || tenantId !== '' || workspaceId !== '' || from !== '' || to !== ''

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
            Platform-wide automation runs across all tenants
          </p>
        </div>
        <div className="flex items-center gap-2">
          {fetchedAt > 0 && (
            <span className="text-muted-foreground text-xs">
              Updated {formatRelative(new Date(fetchedAt).toISOString())}
            </span>
          )}
          <Button variant="outline" size="icon" aria-label="Refresh" onClick={() => load()}>
            <ArrowClockwiseIcon />
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card data-reveal>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="filter-status">Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger id="filter-status" className="w-full">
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
              <Label className="text-xs" htmlFor="filter-type">Trigger type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="filter-type" className="w-full">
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
            <LookupCombobox
              id="filter-tenant"
              label="Tenant"
              placeholder="Search tenants…"
              endpoint="/api/admin/lookup/tenants"
              value={tenantId}
              onChange={setTenantId}
            />
            <LookupCombobox
              id="filter-workspace"
              label="Workspace"
              placeholder="Search workspaces…"
              endpoint="/api/admin/lookup/workspaces"
              value={workspaceId}
              onChange={setWorkspaceId}
            />
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="filter-from">From</Label>
              <Input id="filter-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="filter-to">To</Label>
              <Input id="filter-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9" />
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
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <p className="text-muted-foreground text-sm">
                No trigger runs match these filters.
              </p>
              {filtersActive && (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </div>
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
                      role="button"
                      tabIndex={0}
                      aria-label={`View details for ${run.triggerType.toLowerCase()} trigger run from ${run.source}`}
                      className="cursor-pointer focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      onClick={() => openDetail(run.runId)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          openDetail(run.runId)
                        }
                      }}
                    >
                      <TableCell>
                        <span className="font-medium">{run.triggerType.toLowerCase()}</span>
                        <p className="text-muted-foreground max-w-40 truncate text-xs">
                          {run.source}
                        </p>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={run.status} />
                      </TableCell>
                      <TableCell className="max-w-32 truncate">{run.tenantName}</TableCell>
                      <TableCell className="text-muted-foreground max-w-32 truncate">
                        {run.workspaceName ?? '—'}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {run.agentName ?? '—'}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {run.durationMs !== null ? formatDuration(run.durationMs) : '—'}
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
      <Sheet
        open={detailOpen}
        onOpenChange={(o) => {
          if (!o) {
            setDetailOpen(false)
            setDetail(null)
          }
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          {detailOpen && detail === null && (
            <div className="space-y-4 p-4 pt-12">
              <Skeleton className="h-6 w-64" />
              <Skeleton className="h-4 w-80" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}
          {detail && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  {detail.run.triggerType.toLowerCase()} · {detail.run.source}
                  <StatusBadge status={detail.run.status} />
                </SheetTitle>
                <SheetDescription>
                  {detail.run.tenantName} / {detail.run.workspaceName} ·{' '}
                  {formatTokens(detail.run.inputTokens)} in /{' '}
                  {formatTokens(detail.run.outputTokens)} out · {formatCost(detail.run.costUsd)} ·{' '}
                  {detail.run.retryCount} retries
                  {detail.run.extRunId && <> · External ref: {detail.run.extRunId}</>}
                </SheetDescription>
              </SheetHeader>

              <div className="space-y-5 px-4 pb-8">
                <div>
                  <h3 className="mb-1.5 text-sm font-medium">Execution timeline</h3>
                  <div className="space-y-1.5 rounded-xl border p-3">
                    {detail.timeline.map((t, i) => (
                      <div key={i} className="flex items-baseline gap-3 text-sm">
                        <span className="text-muted-foreground shrink-0 font-mono text-xs">
                          {new Date(t.at).toLocaleTimeString('en-US', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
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
                      {trace.events.map((e) => {
                        const hasPayload = Object.keys(e.payload ?? {}).length > 0
                        return (
                          <div key={e.seq} className="flex gap-2">
                            <span className="text-muted-foreground shrink-0 font-mono text-xs">
                              #{e.seq}
                            </span>
                            {hasPayload ? (
                              <details className="min-w-0 flex-1">
                                <summary className="cursor-pointer font-medium select-none">
                                  {humanizeEvent(e.type)}
                                </summary>
                                <pre className="text-muted-foreground bg-muted/50 mt-1.5 max-h-48 overflow-auto rounded-lg p-2 text-xs whitespace-pre-wrap">
                                  {JSON.stringify(e.payload, null, 2)}
                                </pre>
                              </details>
                            ) : (
                              <span className="font-medium">{humanizeEvent(e.type)}</span>
                            )}
                          </div>
                        )
                      })}
                      {trace.tools.length > 0 && (
                        <div className="text-muted-foreground pt-1 text-xs">
                          Tool calls:{' '}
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
