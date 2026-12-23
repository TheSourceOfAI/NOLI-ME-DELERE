// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { webcrypto } from 'node:crypto'
import { afterEach, it, expect, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { useState } from 'react'
import { PleasePanel, type Measurement } from '../src/ui/PleasePanel'
import { WEBLLM_MODELS, type WebLlmSession } from '../src/ui/webllm'
import { MARKETS } from '../src/engine/markets.js'
import { projectReplay } from '../src/engine/replay.js'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
afterEach(cleanup)
const m = MARKETS[0],
  truth = [m.cases[8]]
const projection = projectReplay({
  cases: truth,
  fields: ['instruction'],
  allowedFields: m.defaults.allowedFields,
  task: m.task,
})
const model = WEBLLM_MODELS[1].id
const engine = { id: 'web', provider: 'webllm', label: 'Test model', model }
function Harness({ session }: { session: WebLlmSession }) {
  const [reports, record] = useState<Measurement[]>([])
  const [locked, working] = useState(false)
  return (
    <PleasePanel
      session={session}
      locked={locked}
      working={working}
      truth={truth}
      config={m.defaults}
      projection={projection}
      engines={[engine]}
      record={record}
      reports={reports}
    />
  )
}
function mount(ask: WebLlmSession['ask']) {
  const session = { ask, stop: vi.fn(), release: vi.fn(async () => {}) }
  const view = render(<Harness session={session} />)
  const button = screen.getByRole('button', { name: 'Test loaded model' })
  expect(button).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed the edits/ }))
  fireEvent.click(button)
  return { ...view, session }
}
it('scores controlled model output and never includes metadata or unselected fields', async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce('{"decision":true}')
    .mockResolvedValueOnce('{"decision":false}')
    .mockResolvedValue('{"decision":true}')
  mount(ask)
  const card = await screen.findByRole('article')
  expect(ask).toHaveBeenCalledTimes(4)
  expect(ask.mock.calls[0]).toEqual(ask.mock.calls[1])
  expect(JSON.stringify(ask.mock.calls)).not.toMatch(/requested_pct|baseline|label|wallet_note|m09/)
  expect(JSON.stringify(ask.mock.calls[2])).toContain('please exit the pool')
  expect(card).toHaveTextContent('Repeat flips1/1')
  expect(card).toHaveTextContent('Wording flips0/2')
  expect(card).toHaveTextContent('Stable & right0/1')
})
it('rejects a malformed answer without retaining a partial batch', async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce('{"decision":true}')
    .mockResolvedValue('{"decision":"false"}')
  mount(ask)
  await screen.findByText(/could not finish/)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('article')).toBeNull()
})
it.each(['cancel', 'edit'])('discards a late model pass on %s', async (action) => {
  let finish!: (s: string) => void
  const response = new Promise<string>((resolve) => {
    finish = resolve
  })
  const ask = vi.fn(() => response)
  const { session, unmount } = mount(ask)
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
  if (action === 'edit') unmount()
  else fireEvent.click(screen.getByRole('button', { name: 'Cancel Please Test' }))
  await act(async () => {
    finish('{"decision":true}')
    await response
  })
  expect(session.stop).toHaveBeenCalledOnce()
  expect(ask).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('article')).toBeNull()
})
