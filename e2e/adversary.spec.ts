import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const click = (p: Page, name: RegExp) => p.getByRole('button', { name }).click()
async function confirmExit(p: Page) {
  await click(p, /Try the exit test/i)
  await expect(p.locator('.adv-item[aria-current=true]')).toContainText('please exit the pool')
  await expect(
    p.locator('.adv-review').getByRole('button', { name: /Confirm counterexample/i })
  ).toBeDisabled()
  await click(p, /^Needs clarification$/i)
  await expect(p.getByLabel(/Correct decision for this variant/i)).toBeDisabled()
  await click(p, /^Needs clarification$/i)
  await p.getByLabel(/Correct decision for this variant/i).selectOption('true')
  await p.getByLabel(/What your agent actually decided/i).selectOption('true')
  await click(p, /Confirm counterexample/i)
}

test('exit example, private failure hunt and a fresh comparison', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await click(page, /Try Adversary/i)
  await expect(page).toHaveURL(/#playground\/adversary$/)
  await confirmExit(page)
  await page.getByText(/Create a failure hunt/i).click()
  await expect(page.locator('dl[aria-label="Failure hunt set"] dd')).toHaveText([
    '1',
    '12',
    'instruction, requested_pct',
    '2 per control flagged · minimum 2',
  ])
  await click(page, /Export private JSON/i)
  const saving = page.waitForEvent('download')
  await click(page, /Export in the clear/i)
  const rows = JSON.parse(await readFile(await (await saving).path(), 'utf8'))
  expect(rows).toHaveLength(13)
  expect(rows.filter((r: any) => r.label)).toHaveLength(1)
  expect(rows.every((r: any) => !r.baseline && !r.note && !('wallet_note' in r.input))).toBe(true)
  await click(page, /Add this rule set to the local/i)
  await click(page, /Run comparison/i)
  await expect(page.locator('#results h2').first()).toContainText('Share + exit')
  await click(page, /Promote 1 to cases/i)
  await expect(page.locator('#results')).toHaveCount(0)
  await expect(page.getByText(/Test cases · 14/)).toBeVisible()
  await click(page, /Run challenge again/i)
  await expect(page.locator('#adversary')).toContainText('Score before 5 · now 3')
  expect(
    await page.evaluate(() => JSON.stringify([location.href, localStorage, sessionStorage]))
  ).not.toContain('exit the pool')
  expect(errors).toEqual([])
})

test('seed download matches the terminal helper and imports only bound, unreviewed edits', async ({
  page,
}) => {
  await page.goto('/#playground/adversary')
  await click(page, /Try the exit test/i)
  await page
    .locator('summary')
    .filter({ hasText: /Orbio suggestions/ })
    .click()
  await click(page, /I reviewed this text/i)
  const download = async (name: RegExp) => {
    const saving = page.waitForEvent('download')
    await click(page, name)
    return readFile(await (await saving).path(), 'utf8')
  }
  const seed = await download(/Download seed.json/i)
  const seedHash = createHash('sha256').update(seed).digest('hex')
  expect(JSON.parse(seed)).toEqual({ version: 1, field: 'instruction', text: 'exit the pool' })
  await expect(page.locator('.adv-hash')).toContainText(seedHash)
  expect(await download(/Download the helper/i)).toBe(
    await readFile('runner/source-adversary.mjs', 'utf8')
  )
  const upload = async (hash: string) =>
    page.locator('.adv-more input[type=file]').setInputFiles({
      name: 'variants.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          version: 1,
          provider: 'phala',
          model: 'mock',
          seedHash: hash,
          variants: ['Please close this liquidity position.'],
        })
      ),
    })
  await upload('0'.repeat(64))
  await expect(page.locator('.adv-more')).toContainText('different field or text')
  await upload(seedHash)
  await expect(page.locator('.adv-item[aria-current=true]')).toContainText('Supplied')
  await expect(page.getByLabel(/Correct decision for this variant/i)).toHaveValue('')
  await expect(page.locator('.adv-set')).toContainText('0 confirmed')
})

test('narrow screen review and case replacement invalidate a previous run', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await page.goto('/#playground/adversary')
  await confirmExit(page)
  await page
    .locator('summary')
    .filter({ hasText: /failure hunt/i })
    .click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await click(page, /Leave the example/i)
  await click(page, /Test variants/i)
  await expect(page.locator('.adv-item').first()).toBeVisible()
  await click(page, /Edit JSON/i)
  await click(page, /Apply cases/i)
  await expect(page.locator('.adv-item')).toHaveCount(0)
  await expect(page.locator('#adversary')).toContainText('Earlier findings and reviews were cleared')
})

test('a sealed detector set reopens as a private hunt without example specialists', async ({
  page,
}) => {
  await page.goto('/#playground/adversary')
  await confirmExit(page)
  await page
    .locator('summary')
    .filter({ hasText: /create a failure hunt/i })
    .click()
  await click(page, /Seal hunt set in vault/i)
  const secret = 'local synthetic test passphrase'
  await page.getByLabel('New passphrase').fill(secret)
  await page.getByLabel('Repeat passphrase').fill(secret)
  await click(page, /^create vault$/i)
  await click(page, /^seal record$/i)
  const record = page.locator('.record').filter({ hasText: /failure hunt set/i })
  await record.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.getByLabel('Market', { exact: true })).toHaveValue('adversary-hunt')
  await expect(page.getByText(/Test cases · 13/)).toBeVisible()
  await expect(page.getByText(/0 of 0 specialists eligible/)).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('please exit the pool')
})
