'use client'

import {
  BookOpenIcon,
  CaretDownIcon,
  ChatCircleTextIcon,
  EnvelopeSimpleIcon,
  LifebuoyIcon,
} from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Reveal } from '@/components/reveal'

const FAQS = [
  {
    q: 'How do I invite my team?',
    a: 'Team management is coming soon. Once available, you will find it under the Team page in the sidebar, where you can invite members by email and manage their roles.',
  },
  {
    q: 'How do I change my password?',
    a: 'Go to Settings → Password, enter your current password and your new one, then click "Update password". If you forgot your password, sign out and use the "Forgot password?" link on the sign-in page.',
  },
  {
    q: 'How do I switch between light and dark mode?',
    a: 'Use the sun/moon button in the top-right of the header, or pick Light, Dark or System under Settings → Appearance.',
  },
  {
    q: 'Where is my data stored?',
    a: 'In PostgreSQL (Docker volume on this machine) for accounts, runs, events and costs; workspace files live in one Docker volume per workspace. Nothing leaves your infrastructure except the LLM API calls.',
  },
]

export default function HelpPage() {
  return (
    <Reveal className="mx-auto w-full max-w-2xl space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Help &amp; support</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Answers, docs and ways to reach us
        </p>
      </div>

      <div data-reveal className="grid gap-4 sm:grid-cols-2">
        <Card className="transition-shadow hover:shadow-md">
          <CardContent className="flex flex-col items-start gap-2">
            <div className="bg-primary/10 text-primary flex size-10 items-center justify-center rounded-xl">
              <EnvelopeSimpleIcon className="size-5" />
            </div>
            <h2 className="font-semibold">Contact</h2>
            <p className="text-muted-foreground text-sm">
              Écrivez à l&apos;administrateur de la plateforme.
            </p>
            <Button variant="outline" size="sm" className="mt-2" asChild>
              <a href="mailto:aziz@heal.dev">
                <ChatCircleTextIcon />
                aziz@heal.dev
              </a>
            </Button>
          </CardContent>
        </Card>

        <Card className="transition-shadow hover:shadow-md">
          <CardContent className="flex flex-col items-start gap-2">
            <div className="bg-primary/10 text-primary flex size-10 items-center justify-center rounded-xl">
              <BookOpenIcon className="size-5" />
            </div>
            <h2 className="font-semibold">Documentation</h2>
            <p className="text-muted-foreground text-sm">
              README et architecture (PLATFORM.md) dans le dépôt du projet.
            </p>
            <Button variant="outline" size="sm" className="mt-2" asChild>
              <a href="http://localhost:8030" target="_blank" rel="noreferrer">
                <BookOpenIcon />
                Dashboard Trigger.dev
              </a>
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card data-reveal>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <LifebuoyIcon className="text-primary size-5" />
            Frequently asked questions
          </CardTitle>
          <CardDescription>Quick answers to common questions.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {FAQS.map((faq) => (
            <details
              key={faq.q}
              className="group rounded-xl border px-4 py-3 open:pb-4"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                {faq.q}
                <CaretDownIcon className="text-muted-foreground size-4 shrink-0 transition-transform group-open:rotate-180" />
              </summary>
              <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                {faq.a}
              </p>
            </details>
          ))}
        </CardContent>
      </Card>
    </Reveal>
  )
}
