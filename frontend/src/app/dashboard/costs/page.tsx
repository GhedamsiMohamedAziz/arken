'use client'

import { useCallback, useEffect, useState } from 'react'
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
import { formatCost, formatTokens } from '@/components/status-badge'
import { platformApi, type CostSummary } from '@/lib/platform-api'
import { billingApi, isUnlimited, type BillingState, type PlanTier } from '@/lib/billing-api'
import { cn } from '@/lib/utils'

type GroupBy = 'workspace' | 'agent' | 'model'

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
  CANCELED: 'bg-zinc-500/10 text-zinc-500',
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
  const danger = fraction !== null && fraction >= 0.9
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
      <div className="bg-muted h-2 overflow-hidden rounded-full">
        <div
          className={cn(
            'h-full rounded-full transition-all',
            fraction === null
              ? 'bg-emerald-500/30'
              : danger
                ? 'bg-red-500'
                : warn
                  ? 'bg-amber-500'
                  : 'bg-blue-500',
          )}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
    </div>
  )
}

export default function BillingPage() {
  const [billing, setBilling] = useState<BillingState | null>(null)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [acting, setActing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [summary, setSummary] = useState<CostSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [groupBy, setGroupBy] = useState<GroupBy>('workspace')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const loadBilling = useCallback(async () => {
    try {
      const first = await billingApi.get()
      // Auto-sync from Stripe so the plan is always current (e.g. right after
      // returning from Checkout) without any manual step. Best-effort.
      if (first.configured) {
        await billingApi.resync().catch(() => undefined)
        setBilling(await billingApi.get())
      } else {
        setBilling(first)
      }
      setBillingError(null)
    } catch (err) {
      setBillingError(err instanceof Error ? err.message : 'Unable to load billing.')
    }
  }, [])

  useEffect(() => {
    loadBilling()
    // Surface the return from Stripe Checkout (webhook confirms the plan shortly after).
    const outcome = new URLSearchParams(window.location.search).get('checkout')
    if (outcome === 'success') setNotice('Checkout complete — your plan is up to date.')
    else if (outcome === 'cancel') setNotice('Checkout canceled — no changes made.')
  }, [loadBilling])

  const load = useCallback(async () => {
    try {
      const res = await platformApi.costSummary({
        groupBy,
        from: from ? isoStart(from) : undefined,
        to: to ? isoEnd(to) : undefined,
      })
      setSummary(res)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load cost summary.')
    }
  }, [groupBy, from, to])

  useEffect(() => {
    load()
  }, [load])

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
                    ? `Cancels on ${new Date(billing.currentPeriodEnd).toLocaleDateString()}`
                    : billing.currentPeriodEnd
                      ? `Renews ${new Date(billing.currentPeriodEnd).toLocaleDateString()}`
                      : 'Current billing period'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {billing.catalog
                  .filter((p) => p.selfServe && TIER_RANK[p.tier] > TIER_RANK[billing.plan])
                  .map((p) => (
                    <Button
                      key={p.tier}
                      size="sm"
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
              </div>
            </div>

            {!billing.configured && (
              <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                Billing is not configured yet. Set STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and
                STRIPE_PRICE_PRO / STRIPE_PRICE_TEAM (test mode) in backend/.env to enable checkout.
              </p>
            )}

            {u && (
              <div className="grid gap-4 sm:grid-cols-3">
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
        <h2 className="text-lg font-semibold tracking-tight">Cost breakdown</h2>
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

      <div data-reveal className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-sm">Total cost</span>
              <div className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <CoinsIcon className="size-4" />
              </div>
            </div>
            <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {totals ? formatCost(totals.costUsd) : '—'}
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              {totals ? `${totals.calls} LLM calls` : ''}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-sm">Input tokens</span>
              <div className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <StackIcon className="size-4" />
              </div>
            </div>
            <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {totals ? formatTokens(totals.inputTokens) : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-sm">Output tokens</span>
              <div className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <CpuIcon className="size-4" />
              </div>
            </div>
            <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {totals ? formatTokens(totals.outputTokens) : '—'}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card data-reveal>
        <CardContent>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold">Breakdown</h2>
            <Select value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
              <SelectTrigger className="w-40">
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
            <p className="text-muted-foreground py-10 text-center text-sm">
              No LLM usage in this period yet.
            </p>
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
                {summary.breakdown.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="font-medium">{row.label}</TableCell>
                    <TableCell className="tabular-nums">{row.calls}</TableCell>
                    <TableCell className="tabular-nums">{formatTokens(row.inputTokens)}</TableCell>
                    <TableCell className="tabular-nums">{formatTokens(row.outputTokens)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatCost(row.costUsd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Reveal>
  )
}
