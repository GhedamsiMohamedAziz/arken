'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * Profile has been folded into the Account area (Settings). This route now
 * redirects to the Profile tab so old links keep working.
 */
export default function ProfilePage() {
  const router = useRouter()

  useEffect(() => {
    router.replace('/dashboard/settings?tab=profile')
  }, [router])

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <Skeleton className="h-9 w-40 rounded-md" />
      <Skeleton className="h-48 w-full rounded-xl" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  )
}
