'use client'

import { Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useTheme } from 'next-themes'
import { useMounted } from '@/hooks/use-client-value'
import {
  BellRingingIcon,
  BuildingsIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  ClockCounterClockwiseIcon,
  DownloadSimpleIcon,
  LockKeyIcon,
  PaintBrushIcon,
  ShieldCheckIcon,
  TrashIcon,
  UserIcon,
  WarningCircleIcon,
  WarningIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PasswordInput } from '@/components/password-input'
import { ProfileForm } from '@/components/profile-form'
import { Reveal } from '@/components/reveal'
import { formatRelative } from '@/components/status-badge'
import { api, type Preferences } from '@/lib/api'
import { platformApi, type AuditEntry, type Org, type Sso } from '@/lib/platform-api'
import Link from 'next/link'
import { billingApi, type BillingEntitlements } from '@/lib/billing-api'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/utils'

/* ---------- Appearance ---------- */

function ThemePreview({ mode }: { mode: 'light' | 'dark' | 'system' }) {
  const halves = mode === 'system'
  return (
    <div className="pointer-events-none relative h-20 w-full overflow-hidden rounded-lg border">
      <div
        className={cn(
          'absolute inset-0 flex',
          mode === 'dark' ? 'bg-zinc-900' : 'bg-white',
        )}
      >
        {halves && <div className="absolute inset-y-0 right-0 w-1/2 bg-zinc-900" />}
        <div className="relative z-10 flex w-full gap-1.5 p-2.5">
          <div
            className={cn(
              'h-full w-1/4 rounded-md',
              mode === 'dark' ? 'bg-zinc-800' : 'bg-zinc-100',
            )}
          />
          <div className="flex flex-1 flex-col gap-1.5">
            <div className="h-2 w-3/4 rounded-full bg-blue-500" />
            <div
              className={cn(
                'h-2 w-1/2 rounded-full',
                mode === 'dark' ? 'bg-zinc-700' : 'bg-zinc-200',
              )}
            />
            <div
              className={cn(
                'h-2 w-2/3 rounded-full',
                mode === 'dark' ? 'bg-zinc-700' : 'bg-zinc-200',
              )}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

const THEME_OPTIONS = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
] as const

function AppearanceCard() {
  const { theme, setTheme } = useTheme()
  const mounted = useMounted()

  return (
    <Card data-reveal>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <PaintBrushIcon className="text-primary size-4.5" />
          Appearance
        </CardTitle>
        <CardDescription>Choose how Arken looks for you.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {THEME_OPTIONS.map((option) => {
            const active = mounted && theme === option.value
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => setTheme(option.value)}
                className={cn(
                  'rounded-xl border-2 p-1.5 text-left transition-colors',
                  active ? 'border-primary' : 'border-transparent hover:border-border',
                )}
              >
                <ThemePreview mode={option.value} />
                <div className="flex items-center justify-between px-1.5 pt-2 pb-0.5">
                  <span className="text-sm font-medium">{option.label}</span>
                  {active && (
                    <CheckCircleIcon weight="fill" className="text-primary size-4" />
                  )}
                </div>
              </button>
            )
          })}
        </div>
      </CardContent>
    </Card>
  )
}

/* ---------- Notifications ---------- */

const PREF_OPTIONS: Array<{
  key: keyof Preferences
  label: string
  description: string
}> = [
  {
    key: 'emailNotifications',
    label: 'Email notifications',
    description: 'Get an email when something needs your attention.',
  },
  {
    key: 'productUpdates',
    label: 'Product updates',
    description: 'News about features and improvements.',
  },
  {
    key: 'weeklyDigest',
    label: 'Weekly digest',
    description: 'A summary of your workspace activity, every Monday.',
  },
]

function NotificationsCard() {
  const { user, updatePreferences } = useAuth()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function toggle(key: keyof Preferences, value: boolean) {
    setPending(key)
    setError(null)
    try {
      await updatePreferences({ [key]: value })
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save your notification preferences.',
      )
    } finally {
      setPending(null)
    }
  }

  return (
    <Card data-reveal>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BellRingingIcon className="text-primary size-4.5" />
          Notifications
        </CardTitle>
        <CardDescription>
          Changes are saved automatically to your account.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && (
          <Alert variant="destructive" className="mb-4">
            <WarningCircleIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="divide-y">
          {user
            ? PREF_OPTIONS.map((option) => (
                <div key={option.key} className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
                  <div>
                    <Label htmlFor={option.key}>{option.label}</Label>
                    <p className="text-muted-foreground mt-0.5 text-xs">{option.description}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {pending === option.key && (
                      <CircleNotchIcon className="text-muted-foreground size-3.5 animate-spin" />
                    )}
                    <Switch
                      id={option.key}
                      checked={user.preferences?.[option.key] ?? false}
                      onCheckedChange={(v: boolean) => toggle(option.key, v)}
                      disabled={pending !== null}
                    />
                  </div>
                </div>
              ))
            : PREF_OPTIONS.map((option) => (
                <div key={option.key} className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-36" />
                    <Skeleton className="h-3 w-56" />
                  </div>
                  <Skeleton className="h-[18.4px] w-8 shrink-0 rounded-full" />
                </div>
              ))}
        </div>
      </CardContent>
    </Card>
  )
}

/* ---------- Password ---------- */

function PasswordCard() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setMessage(null)
    if (next !== confirm) {
      setError('New passwords do not match.')
      return
    }
    setSaving(true)
    try {
      const res = await api.changePassword(current, next)
      setMessage(res.message)
      setCurrent('')
      setNext('')
      setConfirm('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change password.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card data-reveal>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <LockKeyIcon className="text-primary size-4.5" />
          Password
        </CardTitle>
        <CardDescription>Update the password you use to sign in.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-5">
          {error && (
            <Alert variant="destructive">
              <WarningCircleIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {message && (
            <Alert className="border-emerald-500/30 text-emerald-700 dark:text-emerald-400 [&>svg]:text-emerald-600 dark:[&>svg]:text-emerald-400">
              <CheckCircleIcon weight="fill" />
              <AlertDescription className="text-inherit">{message}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-2">
            <Label htmlFor="current">Current password</Label>
            <PasswordInput
              id="current"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
              autoComplete="current-password"
            />
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="new">New password</Label>
              <PasswordInput
                id="new"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm">Confirm new password</Label>
              <PasswordInput
                id="confirm"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={saving}>
              {saving && <CircleNotchIcon className="animate-spin" />}
              Update password
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

/* ---------- Danger zone ---------- */

function DangerZoneCard() {
  const { deleteAccount } = useAuth()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleDelete() {
    setDeleting(true)
    setError(null)
    try {
      await deleteAccount()
      router.push('/signup')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete your account.')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Card data-reveal className="border-destructive/30">
      <CardHeader>
        <CardTitle className="text-destructive flex items-center gap-2 text-base">
          <WarningIcon className="size-4.5" />
          Danger zone
        </CardTitle>
        <CardDescription>
          Permanently delete your account and all of its data.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-4">
        <p className="text-muted-foreground text-sm">
          This action can&apos;t be undone. Your workspace, projects and settings will
          be gone for good.
        </p>
        <AlertDialog
          open={open}
          onOpenChange={(next) => {
            if (deleting) return
            setOpen(next)
            if (next) setError(null)
          }}
        >
          <AlertDialogTrigger asChild>
            <Button variant="destructive" disabled={deleting}>
              <TrashIcon />
              Delete account
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete your account?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes your account and everything in it. There is
                no way back. If your organization has other members, transfer
                ownership first.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error && (
              <Alert variant="destructive">
                <WarningCircleIcon />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault()
                  void handleDelete()
                }}
                disabled={deleting}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {deleting && <CircleNotchIcon className="animate-spin" />}
                Yes, delete it
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}

/* ---------- Organization ---------- */

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  )
}

function OrganizationCard() {
  const { user } = useAuth()
  const [org, setOrg] = useState<Org | null>(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isOwner = user?.role === 'OWNER'

  useEffect(() => {
    platformApi
      .getOrg()
      .then(({ org }) => {
        setOrg(org)
        setName(org.name)
      })
      .catch(() => setError('Unable to load your organization.'))
  }, [])

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSaved(false)
    setSaving(true)
    try {
      const { org } = await platformApi.updateOrg({ name: name.trim() })
      setOrg(org)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update your organization.')
    } finally {
      setSaving(false)
    }
  }

  if (!org) {
    return <Skeleton className="h-64 w-full rounded-xl" />
  }

  const dirty = name.trim() !== org.name
  const memberSince = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(org.createdAt))

  return (
    <>
      <Card data-reveal>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <BuildingsIcon className="text-primary size-4.5" />
            Organization
          </CardTitle>
          <CardDescription>
            {isOwner
              ? 'Your organization’s name, visible to your whole team.'
              : 'Only an owner can rename the organization.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSave} className="space-y-5">
            {error && (
              <Alert variant="destructive">
                <WarningCircleIcon />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {saved && (
              <Alert variant="success">
                <CheckCircleIcon weight="fill" />
                <AlertDescription>Organization updated.</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="org-name">Name</Label>
              <Input
                id="org-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!isOwner}
                required
                minLength={2}
                maxLength={80}
              />
            </div>
            {isOwner && (
              <div className="flex justify-end">
                <Button type="submit" disabled={saving || !dirty || name.trim().length < 2}>
                  {saving && <CircleNotchIcon className="animate-spin" />}
                  Save changes
                </Button>
              </div>
            )}
          </form>
        </CardContent>
      </Card>

      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y text-sm">
            <DetailRow label="Plan">
              <Badge variant="secondary">{org.plan}</Badge>
            </DetailRow>
            <DetailRow label="Members">
              {org.memberCount} of {org.seats} {org.seats === 1 ? 'seat' : 'seats'}
            </DetailRow>
            <DetailRow label="Workspaces">{org.workspaceCount}</DetailRow>
            <DetailRow label="Identifier">
              <span className="font-mono text-xs">{org.slug}</span>
            </DetailRow>
            <DetailRow label="Created">{memberSince}</DetailRow>
          </dl>
        </CardContent>
      </Card>
    </>
  )
}

/* ---------- Plan-feature gating ---------- */

/**
 * Whether the current plan includes a feature entitlement. `null` while loading.
 * Fails OPEN on a billing hiccup (returns true) so a transient error never hides
 * a feature the tenant actually paid for. `enabled` skips the fetch (e.g. when
 * the viewer isn't an admin and the card is hidden anyway).
 */
function useFeatureEntitled(feature: keyof BillingEntitlements['features'], enabled: boolean) {
  const [entitled, setEntitled] = useState<boolean | null>(null)
  useEffect(() => {
    if (!enabled) return
    let active = true
    billingApi
      .get()
      .then((b) => {
        if (active) setEntitled(b.entitlements.features[feature])
      })
      .catch(() => {
        if (active) setEntitled(true)
      })
    return () => {
      active = false
    }
  }, [feature, enabled])
  return entitled
}

/** Shown in place of a gated card when the plan doesn't include the feature. */
function FeatureUpsellCard({
  title,
  icon,
  plan,
  blurb,
}: {
  title: string
  icon: ReactNode
  plan: string
  blurb: string
}) {
  return (
    <Card data-reveal>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          {icon}
          {title}
        </CardTitle>
        <CardDescription>{blurb}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="bg-muted/40 flex items-center justify-between gap-3 rounded-lg px-4 py-3">
          <p className="text-muted-foreground text-sm">Included on the {plan} plan.</p>
          <Button asChild size="sm">
            <Link href="/dashboard/costs">Upgrade</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

/* ---------- Audit log ---------- */

function describeAudit(e: AuditEntry): string {
  const meta = (e.metadata ?? {}) as Record<string, unknown>
  const label = e.targetLabel ?? 'an item'
  const role = meta.role ? String(meta.role).toLowerCase() : ''
  switch (e.action) {
    case 'org.renamed':
      return `renamed the organization to “${meta.to ?? label}”`
    case 'member.invited':
      return `invited ${label}${role ? ` as ${role}` : ''}`
    case 'invitation.revoked':
      return 'revoked an invitation'
    case 'member.role_changed':
      return `changed ${label}’s role to ${role}`
    case 'member.removed':
      return 'removed a member'
    case 'workspace.created':
      return `created workspace “${label}”`
    case 'workspace.deleted':
      return 'deleted a workspace'
    default:
      return e.action
  }
}

/** Recent governance activity. Self-gates to ADMIN+ (hidden for members). */
function AuditLogCard() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'OWNER' || user?.role === 'ADMIN'
  const entitled = useFeatureEntitled('audit', isAdmin)
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    // Only fetch once we know the plan includes audit — avoids a guaranteed 402.
    if (!isAdmin || entitled !== true) return
    platformApi
      .listAudit({ limit: 15 })
      .then(({ entries, nextCursor }) => {
        setEntries(entries)
        setCursor(nextCursor)
      })
      .catch(() => setEntries([]))
  }, [isAdmin, entitled])

  async function loadMore() {
    if (!cursor) return
    setLoadingMore(true)
    try {
      const { entries: more, nextCursor } = await platformApi.listAudit({ cursor, limit: 15 })
      setEntries((prev) => [...(prev ?? []), ...more])
      setCursor(nextCursor)
    } finally {
      setLoadingMore(false)
    }
  }

  if (!isAdmin) return null
  if (entitled === null) return <Skeleton className="h-64 w-full rounded-xl" />
  if (!entitled)
    return (
      <FeatureUpsellCard
        title="Audit log"
        icon={<ClockCounterClockwiseIcon className="text-primary size-4.5" />}
        plan="Team"
        blurb="A record of every governance action across your organization."
      />
    )

  return (
    <Card data-reveal>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2 text-base">
              <ClockCounterClockwiseIcon className="text-primary size-4.5" />
              Audit log
            </CardTitle>
            <CardDescription>
              Recent governance activity across your organization.
            </CardDescription>
          </div>
          {entries !== null && entries.length > 0 && (
            <Button asChild variant="outline" size="sm">
              {/* Same-origin (Next proxies /api → backend); the session cookie rides along. */}
              <a href="/api/org/audit/export">
                <DownloadSimpleIcon />
                Export CSV
              </a>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {entries === null ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <p className="text-muted-foreground py-6 text-center text-sm">
            No activity recorded yet.
          </p>
        ) : (
          <div className="divide-y">
            {entries.map((e) => (
              <div key={e.id} className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0">
                <p className="min-w-0 text-sm">
                  <span className="font-medium">{e.actorEmail}</span>{' '}
                  <span className="text-muted-foreground">{describeAudit(e)}</span>
                </p>
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                  {formatRelative(e.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
        {cursor && (
          <div className="mt-3 flex justify-center">
            <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
              {loadingMore && <CircleNotchIcon className="animate-spin" />}
              Load more
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

/* ---------- SSO ---------- */

/** SSO configuration. ADMIN+ can view; OWNER can edit. */
function SsoCard() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'OWNER' || user?.role === 'ADMIN'
  const isOwner = user?.role === 'OWNER'
  const entitled = useFeatureEntitled('sso', isAdmin)
  const [sso, setSso] = useState<Sso | null>(null)
  const [domain, setDomain] = useState('')
  const [connectionId, setConnectionId] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // Only fetch once we know the plan includes SSO — avoids a guaranteed 402.
    if (!isAdmin || entitled !== true) return
    platformApi
      .getSso()
      .then(({ sso }) => {
        setSso(sso)
        setDomain(sso.domain ?? '')
        setConnectionId(sso.connectionId ?? '')
        setEnabled(sso.enabled)
      })
      .catch(() => setError('Unable to load SSO settings.'))
  }, [isAdmin, entitled])

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSaved(false)
    setSaving(true)
    try {
      const { sso } = await platformApi.updateSso({
        domain: domain.trim(),
        connectionId: connectionId.trim() || undefined,
        enabled,
      })
      setSso(sso)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save SSO settings.')
    } finally {
      setSaving(false)
    }
  }

  if (!isAdmin) return null
  if (entitled === null) return <Skeleton className="h-64 w-full rounded-xl" />
  if (!entitled)
    return (
      <FeatureUpsellCard
        title="Single sign-on"
        icon={<ShieldCheckIcon className="text-primary size-4.5" />}
        plan="Enterprise"
        blurb="Let your team sign in through your identity provider."
      />
    )
  if (!sso) return <Skeleton className="h-64 w-full rounded-xl" />

  return (
    <Card data-reveal>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheckIcon className="text-primary size-4.5" />
          Single sign-on
        </CardTitle>
        <CardDescription>
          Let your team sign in through your identity provider (SAML/OIDC via WorkOS).
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSave} className="space-y-5">
          {!sso.providerConfigured && (
            <Alert>
              <WarningCircleIcon />
              <AlertDescription>
                Set your domain here, then connect WorkOS (server credentials) to activate sign-in.
              </AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive">
              <WarningCircleIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {saved && (
            <Alert variant="success">
              <CheckCircleIcon weight="fill" />
              <AlertDescription>SSO settings saved.</AlertDescription>
            </Alert>
          )}
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="sso-enabled">Enable SSO</Label>
              <p className="text-muted-foreground mt-0.5 text-xs">
                Route matching email domains to your identity provider.
              </p>
            </div>
            <Switch
              id="sso-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={!isOwner}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="sso-domain">Email domain</Label>
            <Input
              id="sso-domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="example.com"
              disabled={!isOwner}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="sso-conn">
              WorkOS connection ID{' '}
              <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <Input
              id="sso-conn"
              value={connectionId}
              onChange={(e) => setConnectionId(e.target.value)}
              placeholder="conn_…"
              className="font-mono text-sm"
              disabled={!isOwner}
            />
          </div>
          {isOwner && (
            <div className="flex justify-end">
              <Button type="submit" disabled={saving || domain.trim().length < 3}>
                {saving && <CircleNotchIcon className="animate-spin" />}
                Save changes
              </Button>
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  )
}

/* ---------- Page ---------- */

const TABS = ['profile', 'security', 'notifications', 'organization'] as const
type TabValue = (typeof TABS)[number]

function isTab(value: string | null): value is TabValue {
  return value !== null && (TABS as readonly string[]).includes(value)
}

function SettingsInner() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()

  // The active tab lives in the URL (?tab=…) so it is deep-linkable — the
  // sidebar's "Profile" item and the /profile redirect both land on ?tab=profile.
  const param = searchParams.get('tab')
  const tab: TabValue = isTab(param) ? param : 'profile'

  function handleTabChange(value: string) {
    if (!isTab(value)) return
    const next = new URLSearchParams(searchParams.toString())
    next.set('tab', value)
    router.replace(`${pathname}?${next.toString()}`, { scroll: false })
  }

  return (
    <Reveal className="mx-auto w-full max-w-2xl space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Manage your profile, security, preferences and organization
        </p>
      </div>

      <Tabs value={tab} onValueChange={handleTabChange} className="gap-6">
        <TabsList data-reveal className="w-full">
          <TabsTrigger value="profile">
            <UserIcon />
            <span className="hidden sm:inline">Profile</span>
          </TabsTrigger>
          <TabsTrigger value="security">
            <LockKeyIcon />
            <span className="hidden sm:inline">Security</span>
          </TabsTrigger>
          <TabsTrigger value="notifications">
            <BellRingingIcon />
            <span className="hidden sm:inline">Notifications</span>
          </TabsTrigger>
          <TabsTrigger value="organization">
            <BuildingsIcon />
            <span className="hidden sm:inline">Organization</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="space-y-6">
          <ProfileForm />
        </TabsContent>

        <TabsContent value="security" className="space-y-6">
          <PasswordCard />
          <DangerZoneCard />
        </TabsContent>

        <TabsContent value="notifications" className="space-y-6">
          <AppearanceCard />
          <NotificationsCard />
        </TabsContent>

        <TabsContent value="organization" className="space-y-6">
          <OrganizationCard />
          <SsoCard />
          <AuditLogCard />
        </TabsContent>
      </Tabs>
    </Reveal>
  )
}

export default function SettingsPage() {
  return (
    <Suspense>
      <SettingsInner />
    </Suspense>
  )
}
