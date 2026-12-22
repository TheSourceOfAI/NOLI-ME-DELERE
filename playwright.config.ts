import { defineConfig } from '@playwright/test'

// The paired companion checks the exact origin served by server/serve.mjs.
const origin = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 55_000,
  expect: { timeout: 18_000 },
  reporter: 'line',
  use: {
    baseURL: origin,
    reducedMotion: 'reduce',
    launchOptions: {
      executablePath: process.env.NOLI_CHROME || process.env.SOURCE_CHROME || undefined,
    },
  },
  webServer: {
    command: 'node server/serve.mjs',
    url: origin,
    timeout: 10_000,
  },
})
