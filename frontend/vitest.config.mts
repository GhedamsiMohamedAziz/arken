import { defineConfig } from 'vitest/config'

// Unit tests only (pure logic). `node` env — the gather-events layer has no DOM.
// Vitest 4 resolves the tsconfig `@/*` alias natively, so no extra plugin.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
