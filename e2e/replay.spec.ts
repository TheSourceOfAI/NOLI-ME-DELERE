import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

test('Replay keeps labels local and verifies a complete offline result', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const outbound: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith('https:') || request.method() === 'POST') outbound.push(request.url())
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Try Replay' }).click()
  await expect(page).toHaveURL(/#playground\/replay$/)
  const panel = page.locator('#replay')
  const table = panel.getByRole('table', { name: 'Runs side by side' })
  await panel.getByRole('button', { name: /Run local rules/ }).click()
  await expect(table.getByRole('row')).toHaveCount(3)
  await panel.getByRole('tab', { name: 'Ollama' }).click()
  const review = panel.getByRole('button', { name: /I reviewed all/ })
  const save = panel.getByRole('button', { name: 'Download request.json' })
  await expect(save).toBeDisabled()
  await review.click()
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()])
  const json = await readFile(await download.path(), 'utf8')
  expect(json).not.toMatch(/"label"|"baseline"|"note"|"wallet_note"|"m01"/)
  const req = JSON.parse(json)
  expect(req.cases[0].id).toBe('c0001')
  expect(req.provider).toBe('ollama')
  const answer = {
    version: 1,
    provider: req.provider,
    model: req.model,
    requestHash: createHash('sha256').update(json).digest('hex'),
    results: req.cases.map(({ id }: { id: string }) => ({ id, decision: false })),
  }
  await panel.getByLabel('Load result.json', { exact: true }).setInputFiles({
    name: 'result.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(answer)),
  })
  await expect(table.getByRole('row')).toHaveCount(4)
  await expect(table).toContainText('user supplied')
  await page.getByRole('button', { name: 'requested_pct', exact: true }).first().click()
  await expect(review).toHaveAttribute('aria-pressed', 'false')
  await expect(panel.getByLabel('Exact input preview')).not.toContainText('requested_pct')
  await expect(save).toBeDisabled()
  expect(errors).toEqual([])
  expect(outbound).toEqual([])
})

test('Replay helpers download intact and private paths remain inaccessible', async ({ request }) => {
  for (const name of ['noli-replay.mjs', 'noli-redact.py']) {
    const response = await request.get('/' + name)
    expect(response.ok()).toBeTruthy()
    expect(response.headers()['content-disposition']).toContain('attachment')
    expect(await response.body()).toEqual(await readFile('public/' + name))
  }
  expect((await request.get('/server/serve.mjs')).status()).toBe(404)
  expect((await request.get('/scan.json')).status()).toBe(404)
})

test('Replay stays within a narrow viewport across all engine tabs', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/#playground/replay')
  const panel = page.locator('#replay')
  await panel.getByRole('button', { name: /Run local rules/ }).click()
  for (const tab of await panel.getByRole('tab').all()) {
    await tab.click()
    for (const notice of await panel.locator('.rp-notice').all()) {
      await expect(notice).toHaveCSS('position', 'static')
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  }
})

test('Route ranks measured trials and fails closed before a private hand-off', async ({ page }) => {
  const outbound: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith('https:') || request.method() === 'POST') outbound.push(request.url())
  })
  await page.goto('/?replay=1')
  const root = page.getByRole('region', { name: 'Route', exact: true })
  const action = (name: string) => root.getByRole('button', { name, exact: true })
  const run = action('Run best eligible route')
  await expect(action('Device only')).toHaveAttribute('aria-pressed', 'true')
  await run.click()
  await expect(root.getByRole('status', { name: 'Route result' })).toContainText('scored')
  await expect(page.getByRole('table', { name: 'Runs side by side' })).toContainText('chosen by Route')
  await action('Latency').click()
  await expect(action('Latency')).toHaveAttribute('aria-pressed', 'true')
  await action('USD per correction').click()
  await action('Private provider allowed').click()
  await expect(root).toContainText('quote is not a cap')
  await action('Require verified attestation').click()
  await expect(run).toBeDisabled()
  await action('Require verified attestation').click()
  const limit = root.getByRole('textbox')
  await limit.fill('0.0000001')
  await expect(run).toBeDisabled()
  await limit.fill('0')
  await expect(run).toBeEnabled()
  for (const width of [320, 375, 760, 1180]) {
    await page.setViewportSize({ width, height: 780 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  expect(outbound).toEqual([])
})
