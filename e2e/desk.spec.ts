import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { validate } from '../runner/protocol.mjs'

const button = (page: Page, name: RegExp) => page.getByRole('button', { name })
async function download(page: Page, name: RegExp) {
  const wait = page.waitForEvent('download')
  await button(page, name).first().click()
  return readFile(await (await wait).path(), 'utf-8')
}

test('cassette transport and all local markets including exclusions and a replayable report', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.getByRole('group', { name: 'Tape transport' })).toBeVisible()
  await expect(page.locator('.hero-stage')).toHaveAttribute('data-engine', /svg|webgl/)
  await button(page, /play tape/i).click()
  await expect(page.getByTestId('deck-state')).toHaveText('PLAYING')
  await button(page, /pause tape/i).click()
  await button(page, /fast forward/i).click()
  await expect(page.getByTestId('deck-state')).toHaveText('WINDING ON')
  await button(page, /rewind/i).click()
  await expect(page.getByTestId('deck-state')).toHaveText('REWINDING')
  await button(page, /^code$/i).click()
  await expect(page.locator('.market-link')).toHaveCount(1)
  await page.locator('.market-link').click()
  const run = () => button(page, /run comparison/i).click()
  await run()
  await expect(page.locator('#results h2').first()).toHaveText('Migration sentinel wins')
  await page.getByLabel('Market', { exact: true }).selectOption('refund-exceptions')
  await run()
  await expect(page.locator('#results h2').first()).toHaveText('Plan-aware policy wins')
  await page.getByLabel('Market', { exact: true }).selectOption('meteora-lp-intent')
  await run()
  await expect(page.locator('#results h2').first()).toHaveText('Stated share only wins')
  await expect(page.locator('#results')).toContainText('wallet_note')
  await page.getByText(/Case evidence ·/).click()
  await expect(page.locator('#results details tr')).toHaveCount(14)
  page.once('dialog', (dialog) => dialog.accept())
  const report = await download(page, /download report/i)
  expect(JSON.parse(report).result.entries.length).toBe(4)
  await page.getByLabel(/Review cap ·/i).fill('0')
  await run()
  await expect(page.locator('#results h2').first()).toHaveText('No eligible specialists')
  await page
    .locator('.deskbar input[type=file]')
    .setInputFiles({ name: 'report.json', mimeType: 'application/json', buffer: Buffer.from(report) })
  await expect(page.locator('#results h2').first()).toHaveText('Stated share only wins')
  expect(errors).toEqual([])
})

test('sensitive cases are excluded from browser storage and the vault recovers on a fresh device', async ({
  page,
  browser,
}) => {
  await page.goto('/#playground')
  await button(page, /run comparison/i).click()
  await button(page, /save to vault/i).click()
  const secret = 'test only passphrase'
  await page.getByLabel('New passphrase').fill(secret)
  await page.getByLabel('Repeat passphrase').fill(secret)
  await button(page, /^create vault$/i).click()
  await button(page, /^seal record$/i).click()
  await expect(page.getByText(/Verify & reopen/i)).toBeVisible()
  const ciphertext = await download(page, /download encrypted vault/i)
  const recovery = await download(page, /export recovery key/i)
  for (const value of [ciphertext, await page.evaluate(() => JSON.stringify(localStorage))]) {
    expect(value).not.toContain('claim my fees')
    expect(value).not.toContain('Fee intent guard')
    expect(value).not.toContain(secret)
  }
  await button(page, /lock vault/i)
    .first()
    .click()
  await page.getByLabel('Passphrase', { exact: true }).fill('different passphrase')
  await button(page, /unlock vault/i).click()
  await expect(page.getByRole('alert')).toBeVisible()
  const other = await browser.newPage()
  await other.goto(new URL('/#vault', page.url()).href)
  const upload = other.locator('input[type=file]')
  await upload.first().setInputFiles({
    name: 'safe.vault',
    mimeType: 'application/json',
    buffer: Buffer.from(ciphertext),
  })
  await upload.nth(1).setInputFiles({
    name: 'recovery.secret',
    mimeType: 'application/json',
    buffer: Buffer.from(recovery),
  })
  await other.getByLabel('New passphrase').fill(secret)
  await other.getByLabel('Repeat passphrase').fill(secret)
  await button(other, /restore backup/i).click()
  await button(other, /verify & reopen/i).click()
  await expect(other.locator('#results h2').first()).toHaveText('Stated share only wins')
  await other.close()
})

test('editing cases and authoring rules changes the comparison', async ({ page }) => {
  await page.goto('/#playground')
  await button(page, /edit json/i).click()
  const editor = page.getByLabel('Cases JSON')
  const cases = JSON.parse(await editor.inputValue())
  for (const c of cases) c.baseline = c.label
  await editor.fill(JSON.stringify(cases))
  await button(page, /apply cases/i).click()
  await button(page, /^specialists$/i).click()
  await button(page, /write rules/i).click()
  await button(page, /validate & add/i).click()
  await expect(page.getByText(/My specialist ·/)).toBeVisible()
  await button(page, /run comparison/i).click()
  await expect(page.locator('#results h2').first()).toHaveText('No improvement')
})

test('phone and tablet widths have no page-level overflow', async ({ page }) => {
  for (const width of [320, 390, 768, 990, 1280]) {
    await page.setViewportSize({ width, height: 850 })
    for (const route of ['markets', 'playground', 'vault']) {
      await page.goto('/#' + route)
      await page.waitForTimeout(120)
      const w = await page.evaluate(() => document.documentElement.scrollWidth)
      expect(w, route + ' @ ' + width).toBeLessThanOrEqual(width)
    }
  }
})

test('connected data reads, approved request bytes and result rejection without paid inference', async ({
  page,
}) => {
  test.skip(!process.env.SOURCE_ONLINE, 'Set SOURCE_ONLINE=1 for live catalogue and database reads.')
  await page.goto('/#observatory')
  await expect(page.locator('.metrics strong')).toHaveCount(10)
  await page.goto('/#challenges')
  await expect(page.locator('.empty,.listing').first()).toBeVisible()
  await page.goto('/#playground')
  await button(page, /^instruction$/i).click()
  await button(page, /Orbio Incognito/i).click()
  await expect(page.getByText(/Private route ·/i)).toBeVisible()
  const bytes = await download(page, /export request/i)
  const request = JSON.parse(bytes)
  validate(request)
  for (const c of request.cases) {
    expect(Object.keys(c)).toEqual(['id', 'input'])
    expect(c.input).not.toHaveProperty('instruction')
    expect(c.input).not.toHaveProperty('wallet_note')
  }
  const hash = createHash('sha256').update(bytes).digest('hex')
  const file = page.locator('.workarea input[type=file]').last()
  const fixture = {
    version: 1,
    model: request.model,
    provider: request.provider,
    requestHash: 'f'.repeat(64),
    results: request.cases.map((c: { id: string }) => ({ id: c.id, decision: false })),
  }
  const upload = () =>
    file.setInputFiles({
      name: 'fixture.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(fixture)),
    })
  await upload()
  await expect(page.locator('.notice')).toContainText('requestHash')
  fixture.requestHash = hash
  await upload()
  await expect(page.getByText(/Run comparison to see the score/i)).toBeVisible()
  await button(page, /run comparison/i).click()
  await expect(page.locator('#results')).toContainText('Imported')
  if (process.env.SOURCE_EXPORT_PATH) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(process.env.SOURCE_EXPORT_PATH, bytes, { flag: 'wx', mode: 0o600 })
  }
})

test('Public Orbio failover never sends request fields and labels an offline catalogue', async ({
  page,
}) => {
  await page.route('**/api/models', (route) => route.fulfill({ status: 503, body: '' }))
  let available = true,
    count = 0
  await page.route('https://api.orbio.so/api/v1/incognito/models', (route) => {
    count++
    const req = route.request()
    expect(req.postData()).toBeNull()
    expect(req.headers().authorization).toBeUndefined()
    expect(req.headers().referer).toBeUndefined()
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: {
        data: available
          ? [
              {
                id: 'qwen/model',
                provider: 'phala',
                pricing: { prompt: '0.01', completion: '0.02' },
                maxOutput: 256,
              },
              { id: 'fake', provider: 'public', pricing: { prompt: 1, completion: 1 }, maxOutput: 256 },
            ]
          : [],
      },
    })
  })
  await page.goto('/#playground')
  await button(page, /Orbio Incognito/i).click()
  await expect(page.getByText('Live catalogue via Orbio', { exact: false })).toBeVisible()
  await expect(page.getByText(/Private route · 1 model/)).toBeVisible()
  available = false
  await button(page, /Refresh catalogue/i).click()
  await expect(page.getByText(/Offline catalogue/)).toBeVisible()
  await expect(page.getByText(/Private route · 34 models/)).toBeVisible()
  expect(count).toBe(2)
})
