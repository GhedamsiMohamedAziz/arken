'use client'

import Link from 'next/link'
import { CompassIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Reveal } from '@/components/reveal'

export default function DashboardNotFoundPage() {
  return (
    <Reveal className="space-y-6">
      <Card data-reveal>
        <CardContent className="flex min-h-[28rem] flex-col items-center justify-center gap-1 text-center">
          <div className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-2xl">
            <CompassIcon className="size-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold">Page not found</h2>
          <p className="text-muted-foreground max-w-xs text-sm">
            This page doesn&apos;t exist or may have moved. Use the sidebar to find your way, or
            head back to your overview.
          </p>
          <Button asChild className="mt-5">
            <Link href="/dashboard">Back to Overview</Link>
          </Button>
        </CardContent>
      </Card>
    </Reveal>
  )
}
