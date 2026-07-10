'use client'

import { useEffect, useState } from 'react'
import {
  CoinsIcon,
  CpuIcon,
  CreditCardIcon,
  LightningIcon,
  RocketLaunchIcon,
  StackIcon,
  UsersIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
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
import Link from 'next/link'
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import { formatCost, formatTokens } from '@/components/status-badge'
import { platformApi, type CostSummary } from '@/lib/platform-api'
import { billingApi, isUnlimited, type BillingState, type PlanTier } from '@/lib/billing-api'
import { cn } from '@/lib/utils'

type GroupBy = 'workspace' | 'agent' | 'model'

// Single place to swap once a sales@ alias exists on the product domain.
const SALES_EMAIL = 'aziz@heal.dev'

function isoStart(date: string): string {
  return new Date(`${date}T00:00:00`).toISOString()
}
function isoEnd(date: string): string {
  return new Date(`${date}T23:59:59.999`).toISOString()
}

const STATUS_STYLE: Record<BillingState['status'], string> = {
  TRIALING: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  ACTIVE: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  PAST_DUE: 'bg-red-500/10 text-red-600 dark:text-red-400',
  CANCELED: 'bg-muted text-muted-foreground',
}

// Only offer plans strictly above the current one — never "upgrade" to your own
// (or a lower) tier.
const TIER_RANK: Record<PlanTier, number> = { FREE: 0, PRO: 1, TEAM: 2, ENTERPRISE: 3 }

function Meter({
  label,
  icon: Icon,
  value,
  limit,
  fraction,
}: {
  label: string
  icon: React.ComponentType<{ className?: string }>
  value: string
  limit: string
  fraction: number | null
}) {
  const pct = fraction === null ? 100 : Math.round(fraction * 100)
  // At exactly full capacity (e.g. 1/1 seats) the meter is at a tier limit, not
  // in an error state — show amber. Red is reserved for genuinely over capacity.
  const danger = fraction !== null && fraction > 1
  const warn = fraction !== null && fraction >= 0.8 && !danger
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground flex items-center gap-1.5">
          <Icon className="size-3.5" />
          {label}
        </span>
        <span className="font-mono tabular-nums">
          {value} <span className="text-muted-foreground">/ {limit}</span>
        </span>
      </div>
      <Progress
        value={Math.min(100, Math.max(2, pct))}
        className={cn(
          fraction === null && '[&_[data-slot=progress-indicator]]:bg-emerald-500/30!',
          warn && '[&_[data-slot=progress-indicator]]:bg-amber-500!',
          danger && '[&_[data-slot=progress-indicator]]:bg-red-500!',
        )}
      />
    </div>
  )
}

export default function BillingPage() {
  const [billing, setBilling] = useState<BillingState | null>(null)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [acting, setActing] = useState(false)
  // Surface the return from Stripe Checkout (webhook confirms the plan shortly
  // after) — read once, on the client only (there's no checkout param on the server).
  const [notice] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    const outcome = new URLSearchParams(window.location.search).get('checkout')
    if (outcome === 'success') return 'Checkout complete — your plan is up to date.'
    if (outcome === 'cancel') return 'Checkout canceled — no changes made.'
    return null
  })

  const [summary, setSummary] = useState<CostSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [groupBy, setGroupBy] = useState<GroupBy>('workspace')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  useEffect(() => {
    let active = true
    billingApi
      .get()
      .then((first) =>
        // Auto-sync from Stripe so the plan is always current (e.g. right after
        // returning from Checkout) without any manual step. Best-effort.
        first.configured
          ? billingApi
              .resync()
              .catch(() => undefined)
              .then(() => billingApi.get())
          : first,
      )
      .then((res) => {
        if (!active) return
        setBilling(res)
        setBillingError(null)
      })
      .catch((err) => {
        if (active) setBillingError(err instanceof Error ? err.message : 'Unable to load billing.')
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    platformApi
      .costSummary({
        groupBy,
        from: from ? isoStart(from) : undefined,
        to: to ? isoEnd(to) : undefined,
      })
      .then((res) => {
        if (!active) return
        setSummary(res)
        setError(null)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load cost summary.')
      })
    return () => {
      active = false
    }
  }, [groupBy, from, to])

  async function upgrade(plan: 'PRO' | 'TEAM') {
    setActing(true)
    try {
      const { url } = await billingApi.checkout(plan)
      window.location.assign(url)
    } catch (err) {
      setBillingError(err instanceof Error ? err.message : 'Checkout failed.')
      setActing(false)
    }
  }

  async function manageBilling() {
    setActing(true)
    try {
      const { url } = await billingApi.portal()
      window.location.assign(url)
    } catch (err) {
      setBillingError(err instanceof Error ? err.message : 'Could not open the billing portal.')
      setActing(false)
    }
  }

  const totals = summary?.totals
  const u = billing?.usage

  return (
    <Reveal className="space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Billing &amp; Usage</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Your plan, usage this period, and detailed LLM spend
        </p>
      </div>

      {notice && (
        <Alert data-reveal>
          <RocketLaunchIcon />
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      {billingError && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{billingError}</AlertDescription>
        </Alert>
      )}

      {/* Plan + usage */}
      {billing === null ? (
        <Skeleton className="h-52 w-full rounded-xl" data-reveal />
      ) : (
        <Card data-reveal>
          <CardContent className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold">{billing.planName} plan</h2>
                  <Badge className={cn('border-0 capitalize', STATUS_STYLE[billing.status])}>
                    {billing.status.toLowerCase().replace('_', ' ')}
                  </Badge>
                </div>
                <p className="text-muted-foreground mt-1 text-sm">
                  {billing.cancelAtPeriodEnd && billing.currentPeriodEnd
                    ? `Cancels on ${new Date(billing.currentPeriodEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
                    : billing.currentPeriodEnd
                      ? `Renews ${new Date(billing.currentPeriodEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
                      : 'Current billing period'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {/* One recommended action: the next tier up is filled, further tiers are quiet. */}
                {billing.catalog
                  .filter((p) => p.selfServe && TIER_RANK[p.tier] > TIER_RANK[billing.plan])
                  .map((p, i) => (
                    <Button
                      key={p.tier}
                      size="sm"
                      variant={i === 0 ? 'default' : 'outline'}
                      onClick={() => upgrade(p.tier as 'PRO' | 'TEAM')}
                      disabled={acting}
                    >
                      <RocketLaunchIcon />
                      Upgrade to {p.name}
                      {p.monthlyPriceUsd != null ? ` · $${p.monthlyPriceUsd}/seat` : ''}
                    </Button>
                  ))}
                {billing.plan !== 'FREE' && (
                  <Button variant="outline" size="sm" onClick={manageBilling} disabled={acting}>
                    <CreditCardIcon />
                    Manage billing
                  </Button>
                )}
                {/* Enterprise isn't self-serve — give the highest tier a human path. */}
                {billing.plan !== 'ENTERPRISE' && (
                  <Button variant="outline" size="sm" asChild>
                    <a
                      href={`mailto:${SALES_EMAIL}?subject=${encodeURIComponent('Arken Enterprise')}`}
                    >
                      Enterprise — contact sales
                    </a>
                  </Button>
                )}
              </div>
            </div>

            {!billing.configured && (
              <Alert>
                <WarningCircleIcon />
                <AlertDescription>
                  Billing isn&apos;t set up yet. Please contact your administrator to enable it.
                </AlertDescription>
              </Alert>
            )}

            {u && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Meter
                  label="Runs this period"
                  icon={LightningIcon}
                  value={String(u.runs)}
                  limit={isUnlimited(u.limits.monthlyRunLimit) ? '∞' : String(u.limits.monthlyRunLimit)}
                  fraction={u.fractions.runs}
                />
                <Meter
                  label="Spend this period"
                  icon={CoinsIcon}
                  value={formatCost(u.spendUsd)}
                  limit={isUnlimited(u.limits.monthlySpendCapUsd) ? '∞' : formatCost(u.limits.monthlySpendCapUsd)}
                  fraction={u.fractions.spend}
                />
                <Meter
                  label="Seats"
                  icon={UsersIcon}
                  value={String(u.seats)}
                  limit={isUnlimited(u.limits.maxSeats) ? '∞' : String(u.limits.maxSeats)}
                  fraction={u.fractions.seats}
                />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Detailed cost breakdown (unchanged analytics) */}
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Cost breakdown</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            The date range applies to this breakdown — plan meters above always show the
            current billing period.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="from" className="text-xs">
              From
            </Label>
            <Input
              id="from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="h-9 w-38"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="to" className="text-xs">
              To
            </Label>
            <Input
              id="to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-9 w-38"
            />
          </div>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* House StatTile treatment: inline icon + uppercase label, mono figures. */}
      <div data-reveal className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <CardContent>
            <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
              <CoinsIcon className="size-3.5 shrink-0" weight="bold" />
              Total cost
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
              {totals ? formatCost(totals.costUsd) : '—'}
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              {totals ? `${totals.calls} LLM calls` : ''}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
              <StackIcon className="size-3.5 shrink-0" weight="bold" />
              Input tokens
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
              {totals ? formatTokens(totals.inputTokens) : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
              <CpuIcon className="size-3.5 shrink-0" weight="bold" />
              Output tokens
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
              {totals ? formatTokens(totals.outputTokens) : '—'}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card data-reveal>
        <CardContent>
          {/* The section already carries the "Cost breakdown" heading — one label, not two. */}
          <div className="mb-4 flex items-center justify-end">
            <Select value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
              <SelectTrigger className="w-40" aria-label="Group breakdown by">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="workspace">By workspace</SelectItem>
                <SelectItem value="agent">By agent</SelectItem>
                <SelectItem value="model">By model</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {summary === null ? (
            <Skeleton className="h-32 w-full" />
          ) : summary.breakdown.length === 0 ? (
            <EmptyCta
              icon={LightningIcon}
              title="No usage yet"
              body="Run an agent and every LLM call lands here, priced to the token."
              action={
                <Button size="sm" variant="outline" asChild>
                  <Link href="/dashboard/workspaces">Open a workspace</Link>
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="capitalize">{groupBy}</TableHead>
                  <TableHead>Calls</TableHead>
                  <TableHead>Input tokens</TableHead>
                  <TableHead>Output tokens</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.breakdown.map((row) => {
                  // The server folds everything past the top 50 spenders into a
                  // single "Other" rollup — render it muted and non-interactive
                  // so it reads as an aggregate, not a real workspace/agent/model.
                  const isOther = row.key === '__other__'
                  return (
                    <TableRow key={row.key} className={cn(isOther && 'text-muted-foreground')}>
                      <TableCell className={cn(!isOther && 'font-medium')}>{row.label}</TableCell>
                      <TableCell className="tabular-nums">{row.calls}</TableCell>
                      <TableCell className="tabular-nums">{formatTokens(row.inputTokens)}</TableCell>
                      <TableCell className="tabular-nums">{formatTokens(row.outputTokens)}</TableCell>
                      <TableCell className={cn('text-right tabular-nums', !isOther && 'font-medium')}>
                        {formatCost(row.costUsd)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Reveal>
  )
}
