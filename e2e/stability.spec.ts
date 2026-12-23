import { test, expect } from '@playwright/test'

test('The Please Test runs locally, keeps the holdout separate and forgets changed reviews', async ({
  page,
}) => {
  const outgoing: string[] = []
  page.on('request', (req) => {
    if (req.url().startsWith('https:') || req.method() !== 'GET') outgoing.push(req.url())
  })
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('/?replay=1')
  await page.getByRole('button', { name: /The Please Test/ }).click()
  const root = page.getByRole('region', { name: 'The Please Test' })
  const route = page.getByRole('region', { name: 'Route', exact: true })
  const run = route.getByRole('button', { name: 'Run best eligible route' })
  await route.getByRole('button', { name: 'Stability', exact: true }).click()
  await expect(run).toBeDisabled()
  await root.getByText('Review edits', { exact: false }).click()
  await expect(root.getByText('please exit the pool', { exact: false })).toBeVisible()
  await root.getByRole('checkbox', { name: /Include 12/ }).check()
  await root.getByRole('button', { name: 'Test local rules' }).click()
  await expect(root.getByRole('article')).toHaveCount(3)
  await expect(root.getByRole('article').first()).toContainText('10/13')
  await expect(root.getByRole('article').first()).toContainText('9/12')
  await expect(root.getByRole('article').last()).toContainText('Demo only')
  await expect(route.getByRole('status', { name: 'Route next step' })).toContainText(
    'Stated share only'
  )
  await run.click()
  await expect(route.getByRole('status', { name: 'Route result' })).toContainText('Stated share only')
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    root.getByRole('button', { name: 'Export metrics' }).click(),
  ])
  const buf = await (await file.createReadStream()).toArray()
  const saved = Buffer.concat(buf).toString()
  expect(JSON.parse(saved)[0].holdout.caseCount).toBe(12)
  expect(saved).not.toMatch(/"passes"|exit the pool|wallet_note|"label"|baseline|c0001/)
  await root.locator('article summary').last().click()
  await expect(root.getByRole('article').last()).toContainText('YES / YES / NO / NO')
  for (const width of [320, 390, 768, 1366]) {
    await page.setViewportSize({ width, height: 840 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await route.getByRole('button', { name: 'Require verified attestation' }).click()
  await expect(root.getByRole('button', { name: 'Test local rules' })).toBeDisabled()
  await expect(root.getByRole('article')).toHaveCount(0)
  await route.getByRole('button', { name: 'Require verified attestation' }).click()
  await root.getByRole('button', { name: 'Test local rules' }).click()
  await expect(run).toBeEnabled()
  await page.getByRole('button', { name: 'instruction', exact: true }).last().click()
  await expect(run).toBeDisabled()
  await expect(root.getByRole('article')).toHaveCount(0)
  expect(errors).toEqual([])
  expect(outgoing).toEqual([])
})
