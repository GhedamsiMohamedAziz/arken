import { request } from './api'

export type PlanTier = 'FREE' | 'PRO' | 'TEAM' | 'ENTERPRISE'
export type SubStatus = 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELED'

export interface BillingEntitlements {
  maxConcurrentRuns: number
  monthlyRunLimit: number
  monthlySpendCapUsd: number
  maxWorkspaces: number
  maxSeats: number
  features: { remoteMcp: boolean; rbac: boolean; audit: boolean; sso: boolean; vpc: boolean }
}

export interface BillingUsage {
  periodStart: string
  spendUsd: number
  runs: number
  seats: number
  limits: { monthlyRunLimit: number; monthlySpendCapUsd: number; maxSeats: number }
  // 0..1, or null when the limit is unlimited (Enterprise).
  fractions: { runs: number | null; spend: number | null; seats: number | null }
}

export interface CatalogPlan {
  tier: PlanTier
  name: string
  monthlyPriceUsd: number | null
  selfServe: boolean
  current: boolean
}

export interface BillingState {
  configured: boolean
  plan: PlanTier
  planName: string
  status: SubStatus
  seats: number
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  entitlements: BillingEntitlements
  usage: BillingUsage
  catalog: CatalogPlan[]
}

export const billingApi = {
  get(): Promise<BillingState> {
    return request('/api/billing/subscription')
  },
  checkout(plan: 'PRO' | 'TEAM'): Promise<{ url: string }> {
    return request('/api/billing/checkout', { method: 'POST', body: JSON.stringify({ plan }) })
  },
  portal(): Promise<{ url: string }> {
    return request('/api/billing/portal', { method: 'POST' })
  },
  resync(): Promise<{ synced: { plan: PlanTier; status: SubStatus } | null }> {
    return request('/api/billing/resync', { method: 'POST' })
  },
}

/** -1 (or any negative) is the backend's "unlimited" sentinel. */
export function isUnlimited(limit: number): boolean {
  return limit < 0
}
