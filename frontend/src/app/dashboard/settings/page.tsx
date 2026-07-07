'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { useTheme } from 'next-themes'
import {
  BellRingingIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  LockKeyIcon,
  PaintBrushIcon,
  TrashIcon,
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
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { PasswordInput } from '@/components/password-input'
import { Reveal } from '@/components/reveal'
import { api, type Preferences } from '@/lib/api'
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
  const [mounted, setMounted] = useState(false)

  useEffect(() => setMounted(true), [])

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
        <div className="grid gap-3 sm:grid-cols-3">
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

  async function toggle(key: keyof Preferences, value: boolean) {
    setPending(key)
    try {
      await updatePreferences({ [key]: value })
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
      <CardContent className="divide-y">
        {PREF_OPTIONS.map((option) => (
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
                checked={user?.preferences?.[option.key] ?? false}
                onCheckedChange={(v: boolean) => toggle(option.key, v)}
                disabled={pending !== null}
              />
            </div>
          </div>
        ))}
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

          <div className="grid gap-5 sm:grid-cols-2">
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
  const [deleting, setDeleting] = useState(false)

  async function handleDelete() {
    setDeleting(true)
    try {
      await deleteAccount()
      router.push('/signup')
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
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="destructive" disabled={deleting}>
              {deleting ? <CircleNotchIcon className="animate-spin" /> : <TrashIcon />}
              Delete account
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete your account?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes your account and everything in it. There is
                no way back.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={handleDelete}
                className="bg-destructive text-white hover:bg-destructive/90"
              >
                Yes, delete it
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}

export default function SettingsPage() {
  return (
    <Reveal className="mx-auto w-full max-w-2xl space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Manage your preferences and account security
        </p>
      </div>

      <AppearanceCard />
      <NotificationsCard />
      <PasswordCard />
      <DangerZoneCard />
    </Reveal>
  )
}
