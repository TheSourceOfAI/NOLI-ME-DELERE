import { test, expect, type Page } from '@playwright/test'
import { bridge } from '../connect/bridge.mjs'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

const origin = 'http://127.0.0.1:4173'
async function startPage(page: Page, code: string) {
  await page.goto('/#playground')
  await page.getByRole('button', { name: 'Connect +' }).click()
  const panel = page.getByRole('region', { name: 'Source Connect' })
  await panel.getByLabel('Pairing code').fill(code)
  await panel.getByRole('button', { name: 'Pair device' }).click()
  await expect(panel.getByText(/Paired until/)).toBeVisible()
  return panel
}
test('Bridge pairing, label review, fresh scoring and expiration of browser access', async ({
  page,
}) => {
  const calls: string[] = []
  const b = await bridge({
    origin,
    port: 0,
    request: async (_: string, url: string) => {
      calls.push(url)
      if (url.endsWith('/files')) return [{ filename: 'tests/spec.ts', patch: 'redacted-fixture' }]
      if (url.endsWith('/check-runs'))
        return { check_runs: [{ conclusion: 'failure' }], total_count: 1 }
      return {
        head: { sha: 'b'.repeat(40) },
        title: 'Refactor for caller@example.org',
        additions: 12,
        deletions: 4,
        changed_files: 1,
      }
    },
  })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    const panel = await startPage(page, b.code)
    await page.getByLabel('Market', { exact: true }).selectOption('code-regression-review')
    await panel.getByLabel('Repository · owner/name').fill('owner/app')
    await panel.getByLabel('PR number').fill('5')
    await panel.getByRole('button', { name: 'Preview records' }).click()
    await expect(panel.getByLabel('Inputs 1')).toHaveValue(/\[email\]/)
    await expect(panel.getByLabel('Inputs 1')).not.toHaveValue(/redacted-fixture/)
    await panel.getByRole('checkbox').check()
    const apply = panel.getByRole('button', { name: 'Replace cases with 1 reviewed' })
    await apply.click()
    await expect(panel.getByRole('alert')).toContainText('correct answer')
    await panel.getByLabel('Agent decision').selectOption('false')
    await panel.getByLabel('Correct answer').selectOption('true')
    await apply.click()
    await expect(panel.getByText('Loaded 1 reviewed cases.')).toBeVisible()
    await page.getByRole('button', { name: 'Run comparison' }).click()
    await expect(page.locator('#results')).toBeVisible()
    expect(calls).toHaveLength(3)
    expect(
      await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
    ).not.toContain(b.code)
    await panel.getByText('Disconnect', { exact: true }).click()
    await expect(panel.getByLabel('Pairing code')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    b.close()
  }
})
test('Companion package is usable without disclosing local settings', async ({ request }) => {
  const r = await request.get('/SOURCE-Companion.zip')
  expect(r.ok()).toBeTruthy()
  const zip = unzipSync(await r.body())
  expect(zip['SOURCE/connect/mcp.mjs']).toBeTruthy()
  expect(zip['SOURCE/connect/start.mjs']).toBeTruthy()
  expect(
    Object.keys(zip).filter(
      (k) => k.includes('node_modules') || k.endsWith('.local') || k.endsWith('connection.env')
    )
  ).toHaveLength(0)
  expect(zip['SOURCE/connect/package-lock.json']).toBeTruthy()
})
test('Public pool inspection at phone and desktop widths', async ({ page }) => {
  const item = {
    name: 'SOL-USDC',
    address: 'So11111111111111111111111111111111111111112',
    current_price: 19,
    pool_config: { bin_step: 4 },
  }
  const b = await bridge({
    origin,
    port: 0,
    request: async (_: string, url: string) => (url.endsWith('/pools') ? { data: [item] } : item),
  })
  try {
    const panel = await startPage(page, b.code)
    await panel.getByRole('button', { name: 'Read live pools' }).click()
    await expect(panel.locator('.cx-pool')).toHaveCount(1)
    await panel.locator('.cx-pool button').click()
    await panel.getByRole('button', { name: 'Inspect pool' }).click()
    await expect(panel.locator('.cx-pool')).toContainText('4 bps')
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 850 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  } finally {
    b.close()
  }
})
test('Public live DLMM feed can be fetched via real paired connection', async ({ page }) => {
  test.skip(!process.env.SOURCE_ONLINE)
  const b = await bridge({ origin, port: 0 })
  try {
    const panel = await startPage(page, b.code)
    await panel.getByRole('button', { name: 'Read live pools' }).click()
    await expect(panel.locator('.cx-pool').first()).toBeVisible({ timeout: 25000 })
    await panel.locator('.cx-pool button').first().click()
    await panel.getByRole('button', { name: 'Inspect pool' }).click()
    await expect(panel.locator('.cx-pool')).toHaveCount(1, { timeout: 25000 })
  } finally {
    b.close()
  }
})
