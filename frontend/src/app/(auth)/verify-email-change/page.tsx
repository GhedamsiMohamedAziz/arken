'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  ArrowLeftIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'

function VerifyEmailChangeForm() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''
  // The no-token case is known at first render, so seed state from it instead of
  // setting it inside the effect.
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>(token ? 'loading' : 'error')
  const [newEmail, setNewEmail] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(
    token ? null : 'This page needs a confirmation link from your email.',
  )
  // Guard against a double-fire (React strict mode) burning the one-time token.
  const started = useRef(false)

  useEffect(() => {
    if (!token || started.current) return
    started.current = true
    api
      .verifyEmailChange(token)
      .then(({ user }) => {
        setNewEmail(user.email)
        setStatus('success')
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to confirm your new email.')
        setStatus('error')
      })
  }, [token])

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight">Confirm email change</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Confirming your new email address
        </p>
      </div>

      {status === 'loading' && (
        <div className="text-muted-foreground flex items-center gap-2.5 text-sm">
          <CircleNotchIcon className="size-4 animate-spin" />
          Confirming your new email…
        </div>
      )}

      {status === 'success' && (
        <div className="space-y-5">
          <Alert variant="success">
            <CheckCircleIcon weight="fill" />
            <AlertDescription>
              {newEmail
                ? `Your email is now ${newEmail}. Use it to sign in from now on.`
                : 'Your new email is confirmed. Use it to sign in from now on.'}
            </AlertDescription>
          </Alert>
          <Button className="w-full" size="lg" asChild>
            <Link href="/login">Sign in</Link>
          </Button>
        </div>
      )}

      {status === 'error' && (
        <div className="space-y-5">
          <Alert variant="destructive">
            <WarningCircleIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
          <p className="text-muted-foreground text-sm">
            Sign in and request the change again from your profile to get a fresh link.
          </p>
          <p className="text-center">
            <Link
              href="/login"
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm transition-colors"
            >
              <ArrowLeftIcon className="size-3.5" />
              Back to sign in
            </Link>
          </p>
        </div>
      )}
    </div>
  )
}

export default function VerifyEmailChangePage() {
  return (
    <Suspense>
      <VerifyEmailChangeForm />
    </Suspense>
  )
}
