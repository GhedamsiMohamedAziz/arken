import { ImageResponse } from 'next/og'

export const alt = 'Arken run replay'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

// Server-side reach to the backend (browser uses the /api proxy; OG runs on the
// server so it needs an absolute URL). Falls back to the dev backend.
const BACKEND = process.env.BACKEND_INTERNAL_URL ?? 'http://localhost:3001'

interface Node {
  run?: { agentName?: string; status?: string }
  events?: unknown[]
  children?: Node[]
}
function countEvents(node: Node | null | undefined): number {
  if (!node) return 0
  return (node.events?.length ?? 0) + (node.children ?? []).reduce((a, c) => a + countEvents(c), 0)
}

const STATUS_COLOR: Record<string, string> = {
  SUCCEEDED: '#34d399',
  FAILED: '#f87171',
  TIMEOUT: '#f87171',
  RUNNING: '#60a5fa',
  CANCELLED: '#a1a1aa',
}

export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  let agent = 'Run replay'
  let status = ''
  let events = 0
  try {
    const r = await fetch(`${BACKEND}/api/public/replay/${token}`, { cache: 'no-store' })
    if (r.ok) {
      const { replay } = (await r.json()) as { replay: Node }
      agent = replay?.run?.agentName ?? agent
      status = replay?.run?.status ?? ''
      events = countEvents(replay)
    }
  } catch {
    // fall through to the branded card
  }

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: 'linear-gradient(135deg, #0b0b12 0%, #14121f 100%)',
          color: '#fafafa',
          padding: '72px',
          fontFamily: 'sans-serif',
        }}
      >
        {/* brand */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '56px',
              height: '56px',
              borderRadius: '14px',
              background: '#6366f1',
              fontSize: '34px',
            }}
          >
            ⚡
          </div>
          <div style={{ display: 'flex', fontSize: '34px', fontWeight: 700, letterSpacing: '-0.02em' }}>Arken</div>
          <div style={{ display: 'flex', fontSize: '26px', color: '#9ca3af' }}>· run replay</div>
        </div>

        {/* headline */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div style={{ display: 'flex', fontSize: '76px', fontWeight: 800, letterSpacing: '-0.03em' }}>{agent}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
            {status ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '8px 20px',
                  borderRadius: '999px',
                  border: `2px solid ${STATUS_COLOR[status] ?? '#a1a1aa'}`,
                  color: STATUS_COLOR[status] ?? '#a1a1aa',
                  fontSize: '28px',
                  fontWeight: 600,
                }}
              >
                {status.toLowerCase()}
              </div>
            ) : null}
            {events > 0 ? (
              <div style={{ display: 'flex', fontSize: '28px', color: '#9ca3af' }}>{events} events</div>
            ) : null}
          </div>
        </div>

        {/* footer */}
        <div style={{ display: 'flex', fontSize: '28px', color: '#9ca3af' }}>
          Watch AI agents work — replay every step.
        </div>
      </div>
    ),
    size,
  )
}
