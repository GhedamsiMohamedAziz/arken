'use client'

import { Suspense, useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { CircleNotchIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PasswordInput } from '@/components/password-input'
import { useAuth } from '@/lib/auth'
import { teamApi, type InvitationPreview } from '@/lib/platform-api'

function SignUpForm() {
  const { register } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  // Team invitation flow: /signup?invite=TOKEN accepts the invite instead of
  // creating a new organization.
  const inviteToken = searchParams.get('invite')
  const [name, setName] = useState('')
  const [organization, setOrganization] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [confirmTouched, setConfirmTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const mismatch = confirmTouched && confirm.length > 0 && password !== confirm

  // Invitation preview: inspect the token (unauthenticated) to frame the screen
  // and lock the email to the invited address. An invalid/expired/accepted
  // token replaces the form with a destructive Alert.
  const [invite, setInvite] = useState<InvitationPreview | null>(null)
  const [inviteLoading, setInviteLoading] = useState<boolean>(!!inviteToken)
  const [inviteError, setInviteError] = useState<string | null>(null)

  // Reset the invite-verification state synchronously (during render) whenever
  // the token changes, mirroring what the effect below used to do inline.
  const [loadedInviteToken, setLoadedInviteToken] = useState(inviteToken)
  if (loadedInviteToken !== inviteToken) {
    setLoadedInviteToken(inviteToken)
    if (inviteToken) {
      setInviteLoading(true)
      setInviteError(null)
    }
  }

  useEffect(() => {
    if (!inviteToken) return
    let cancelled = false
    teamApi
      .inspectInvitation(inviteToken)
      .then((preview) => {
        if (cancelled) return
        setInvite(preview)
        setEmail(preview.email)
      })
      .catch((err) => {
        if (cancelled) return
        setInviteError(
          err instanceof Error ? err.message : 'This invitation is invalid or has expired.',
        )
      })
      .finally(() => {
        if (!cancelled) setInviteLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [inviteToken])
  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }
    setSubmitting(true)
    try {
      if (inviteToken) {
        // Accepting the invite sets the httpOnly session cookie in the response;
        // a full navigation lets the AuthProvider restore the session from it.
        await teamApi.accept({ token: inviteToken, name, password })
        window.location.href = '/dashboard'
        return
      }
      await register(name, email, password, organization.trim() || undefined)
      router.push('/dashboard')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.')
      setSubmitting(false)
    }
  }

  // Verifying the invite token — hold the form until we know it is valid.
  if (inviteToken && inviteLoading) {
    return (
      <div className="flex min-h-40 items-center justify-center">
        <CircleNotchIcon className="text-muted-foreground animate-spin" />
      </div>
    )
  }

  // The invite could not be verified — show the reason instead of the form so
  // the user never fills out a screen that cannot succeed.
  if (inviteToken && inviteError) {
    return (
      <div>
        <div className="mb-8">
          <h1 className="text-2xl font-semibold tracking-tight">Invitation unavailable</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            This invite link can no longer be used
          </p>
        </div>
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertDescription>{inviteError}</AlertDescription>
        </Alert>
        <p className="text-muted-foreground mt-6 text-center text-sm">
          Ask a team admin to send a new invitation, or{' '}
          <Link href="/signup" className="text-primary font-medium hover:underline">
            create your own account
          </Link>
          .
        </p>
      </div>
    )
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight">
          {invite ? `Join ${invite.teamName}` : 'Create an account'}
        </h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {invite
            ? invite.inviterName
              ? `Invited by ${invite.inviterName}`
              : 'Set up your account to accept the invitation'
            : 'Get started with your free account'}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        {error && (
          <Alert variant="destructive">
            <WarningCircleIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className={inviteToken ? 'grid gap-5' : 'grid gap-5 sm:grid-cols-2'}>
          <div className="space-y-2">
            <Label htmlFor="name">Full name</Label>
            <Input
              id="name"
              placeholder="Jane Doe"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoComplete="name"
            />
          </div>
          {!inviteToken && (
            <div className="space-y-2">
              <Label htmlFor="organization">Organization (optional)</Label>
              <Input
                id="organization"
                placeholder="Your company"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                maxLength={100}
                autoComplete="organization"
              />
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            // Invited address is fixed — the token is bound to it.
            readOnly={!!inviteToken}
            disabled={!!inviteToken}
          />
          {inviteToken && (
            <p className="text-muted-foreground text-xs">
              This invitation was sent to this address.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <PasswordInput
            id="password"
            placeholder="At least 8 characters"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirm">Confirm password</Label>
          <PasswordInput
            id="confirm"
            placeholder="Repeat your password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onBlur={() => setConfirmTouched(true)}
            required
            minLength={8}
            autoComplete="new-password"
            aria-describedby={mismatch ? 'confirm-error' : undefined}
            aria-invalid={mismatch || undefined}
          />
          {mismatch && (
            <p id="confirm-error" className="text-destructive text-xs">
              Passwords do not match.
            </p>
          )}
        </div>

        <Button type="submit" className="w-full" size="lg" disabled={submitting}>
          {submitting && <CircleNotchIcon className="animate-spin" />}
          {inviteToken ? 'Accept invitation' : 'Create account'}
        </Button>

        <p className="text-muted-foreground text-center text-sm">
          Already have an account?{' '}
          <Link href="/login" className="text-primary font-medium hover:underline">
            Sign in
          </Link>
        </p>
      </form>
    </div>
  )
}

export default function SignUpPage() {
  return (
    <Suspense>
      <SignUpForm />
    </Suspense>
  )
}
