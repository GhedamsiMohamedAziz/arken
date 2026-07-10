import type { ReactNode } from 'react'
import { CheckCircleIcon } from '@phosphor-icons/react/dist/ssr'
import { Logo } from '@/components/logo'
import { Reveal } from '@/components/reveal'

const FEATURES = [
  'AI agents run in isolated, sandboxed environments',
  'Multi-agent workflows: planner → developer → qa → reviewer',
  'Every LLM call traced, with its cost accounted for',
]

const AGENT_SPRITES = [
  { role: 'Planner', src: '/opencode-office/person1/work/frame_000.png' },
  { role: 'Developer', src: '/opencode-office/person2/work/frame_000.png' },
  { role: 'QA', src: '/opencode-office/person3/work/frame_000.png' },
  { role: 'Reviewer', src: '/opencode-office/person4/work/frame_000.png' },
  { role: 'Marketing', src: '/opencode-office/person5/work/frame_000.png' },
]

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <Reveal className="grid grid-cols-1 min-h-svh lg:grid-cols-2">
      <aside className="auth-brand hidden flex-col justify-between p-12 lg:flex">
        <div data-reveal>
          <Logo variant="inverse" size="lg" />
        </div>

        <div>
          <h1
            data-reveal
            className="max-w-md text-4xl leading-[1.15] font-semibold tracking-tight text-white"
          >
            Your AI agents, orchestrated and traceable.
          </h1>
          <p data-reveal className="mt-4 max-w-sm text-white/75">
            Isolated workspaces, sequenced workflows, webhooks and cron schedules
            — with full observability over every run.
          </p>

          <div data-reveal className="mt-8">
            <div className="flex items-end gap-2.5">
              {AGENT_SPRITES.map((agent, i) => (
                <div
                  key={agent.role}
                  className={`flex flex-col items-center gap-1.5 ${i % 2 === 1 ? 'translate-y-1' : ''}`}
                >
                  <div className="flex size-16 items-end justify-center overflow-hidden rounded-xl bg-white/10 ring-1 ring-white/15">
                    <img
                      src={agent.src}
                      alt={`${agent.role} agent`}
                      className="size-14"
                      style={{ imageRendering: 'pixelated' }}
                    />
                  </div>
                  <span className="text-[10px] font-medium tracking-wide text-white/60">
                    {agent.role}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-white/60">Your agents, at work.</p>
          </div>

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
