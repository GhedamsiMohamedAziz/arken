'use client'

import { useState } from 'react'
import {
  CheckCircleIcon,
  CircleNotchIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useClientValue } from '@/hooks/use-client-value'

const DISMISS_KEY = 'verify-email-banner-dismissed'

/**
 * Amber, dismissible-per-session banner shown while the signed-in user's email
 * is unverified. Offers a one-click resend. Dismissal lives in sessionStorage
 * so it reappears on the next session until the address is verified.
 */
export function VerifyEmailBanner() {
  const { user } = useAuth()
  // Per-session dismissal lives in sessionStorage (client-only). Read it without
  // a setState-in-effect; hidden during SSR/first paint, then the real value.
  const storedDismissed = useClientValue(
    () => sessionStorage.getItem(DISMISS_KEY) === '1',
    true,
  )
  const [manuallyDismissed, setManuallyDismissed] = useState(false)
  const dismissed = storedDismissed || manuallyDismissed
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Only unverified users see it. `=== null` (not falsy) so an older cached
  // user object without the field never triggers a false positive.
  if (!user || user.emailVerifiedAt !== null || dismissed) return null

  async function handleResend() {
    setError(null)
    setSending(true)
    try {
      await api.resendVerification()
      setSent(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send verification email.')
    } finally {
      setSending(false)
    }
  }

  function handleDismiss() {
    sessionStorage.setItem(DISMISS_KEY, '1')
    setManuallyDismissed(true)
  }

  return (
    <Alert
      data-reveal
      className="mb-4 border-amber-500/30 text-amber-700 has-[>svg]:pr-10 dark:text-amber-400 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400"
    >
      <WarningCircleIcon />
      <AlertTitle>Verify your email</AlertTitle>
      <AlertDescription className="text-current">
        {sent ? (
          <span className="inline-flex items-center gap-1.5">
            <CheckCircleIcon weight="fill" className="size-4" />
            Verification email sent. Check your inbox.
          </span>
        ) : error ? (
          error
        ) : (
          <>
            Confirm your address to keep full access.{' '}
            <Button
              variant="link"
              className="text-current h-auto p-0 font-medium underline underline-offset-3"
              onClick={handleResend}
              disabled={sending}
            >
              {sending && <CircleNotchIcon className="size-3.5 animate-spin" />}
              Resend verification email
            </Button>
          </>
        )}
      </AlertDescription>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss"
        onClick={handleDismiss}
        className="text-current absolute top-1.5 right-1.5 hover:bg-amber-500/10"
      >
        <XIcon />
      </Button>
    </Alert>
  )
}
