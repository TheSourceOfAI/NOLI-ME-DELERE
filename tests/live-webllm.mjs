// Opt-in. WebLLM downloads the selected model. The input below is synthetic.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } })
let browser
try {
  await server.listen()
  const local = server.resolvedUrls.local[0]
  browser = await chromium.launch({
    executablePath: process.env.NOLI_CHROME || process.env.SOURCE_CHROME || undefined,
    headless: process.env.NOLI_HEADFUL !== '1',
    args: ['--enable-unsafe-webgpu'],
  })
  const page = await browser.newPage()
  // Leave the rest of the app and its integrations out of the GPU smoke check.
  await page.route(local, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>WebLLM smoke check</title>' })
  )
  await page.goto(local)
  page.on('console', (m) => {
    if (m.text().startsWith('WebLLM check:')) console.log(m.text())
  })
  const result = await page.evaluate(async () => {
    const { detectWebGpu, loadWebLlm, WEBLLM_MODELS } = await import('/src/ui/webllm.ts')
    const { readDecisionText, decisionMessages } = await import('/src/engine/replay.js')
    const gpu = await detectWebGpu()
    if (!gpu.ok) throw Error('A WebGPU adapter is required for this live check.')
    const model = WEBLLM_MODELS.find((m) => gpu.f16 || !m.f16)
    const lib = await loadWebLlm()
    console.log('WebLLM check: loading ' + model.id)
    const session = await lib.load(model.id, () => {}).ready
    try {
      console.log('WebLLM check: generating one classification')
      const answer = readDecisionText(
        await session.ask(
          decisionMessages('Is the customer requesting a refund?', { message: 'Refund me please.' })
        )
      )
      return { model: model.id, answer }
    } finally {
      await session.release()
    }
  })
  assert.equal(result.answer.ok, true, 'The model must return exactly one Boolean decision.')
  console.log(result)
} finally {
  await browser?.close()
  await server.close()
}
