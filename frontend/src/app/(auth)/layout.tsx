import type { ReactNode } from 'react'
import { CheckCircleIcon } from '@phosphor-icons/react/dist/ssr'
import { Logo } from '@/components/logo'
import { Reveal } from '@/components/reveal'

const FEATURES = [
  'Agents IA exécutés dans des containers Docker isolés',
  'Workflows multi-agents : planner → developer → qa → reviewer',
  'Chaque appel LLM tracé et son coût comptabilisé',
]

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <Reveal className="grid min-h-svh lg:grid-cols-2">
      <aside className="auth-brand hidden flex-col justify-between p-12 lg:flex">
        <div data-reveal>
          <Logo variant="inverse" size="lg" />
        </div>

        <div>
          <h1
            data-reveal
            className="max-w-md text-4xl leading-[1.15] font-semibold tracking-tight text-white"
          >
            Vos agents IA, orchestrés et traçables.
          </h1>
          <p data-reveal className="mt-4 max-w-sm text-white/75">
            Workspaces isolés, workflows séquencés, webhooks et crons — avec
            l&apos;observabilité complète de chaque exécution.
          </p>

          <ul className="mt-8 space-y-3">
            {FEATURES.map((feature) => (
              <li
                key={feature}
                data-reveal
                className="flex items-center gap-2.5 text-sm text-white/85"
              >
                <CheckCircleIcon weight="fill" className="size-4.5 shrink-0 text-white/90" />
                {feature}
              </li>
            ))}
          </ul>
        </div>

        <div />
      </aside>

      <main className="bg-background flex items-center justify-center px-6 py-10">
        <div data-reveal className="w-full max-w-sm">
          <Logo className="mb-8 lg:hidden" />
          {children}
        </div>
      </main>
    </Reveal>
  )
}
