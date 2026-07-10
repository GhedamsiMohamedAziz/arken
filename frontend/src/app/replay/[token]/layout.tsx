import type { Metadata } from 'next'

// The sibling opengraph-image.tsx supplies og:image automatically.
export const metadata: Metadata = {
  title: 'Run replay · Arken',
  description: 'Watch an AI agent run unfold, step by step — recorded on Arken.',
}

export default function ReplayTokenLayout({ children }: { children: React.ReactNode }) {
  return children
}
