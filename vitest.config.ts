import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    {
      // Nuxt replaces `import.meta.server` at build time; here a test sets the
      // global instead. Same length, so coverage positions stay right.
      name: 'nuxt-server-flag',
      enforce: 'pre',
      transform: (code, id) =>
        id.endsWith('/src/nuxt.ts') ? code.replaceAll('import.meta.server', '(globalThis.__SSR)') : undefined,
    },
  ],
  test: {
    include: ['test/**/*.test.ts'],
    maxWorkers: 2,
    minWorkers: 1,
    silent: 'passed-only',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
})
