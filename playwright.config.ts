import { defineConfig } from '@playwright/test'
const origin = 'http://127.0.0.1:4173'
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 55000,
  expect: { timeout: 18000 },
  reporter: 'line',
  use: {
    baseURL: origin,
    reducedMotion: 'reduce',
    launchOptions: { executablePath: process.env.SOURCE_CHROME || undefined },
  },
  webServer: { command: 'node server/serve.mjs', url: origin, timeout: 10000 },
})
