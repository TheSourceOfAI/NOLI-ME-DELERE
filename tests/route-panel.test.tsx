// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RoutePanel } from '../src/ui/RoutePanel'
import { WEBLLM_MODELS, type WebLlmSession } from '../src/ui/webllm'
import { projectReplay, scoreRun, type ReplayRun } from '../src/engine/replay.js'
import { MARKETS, starterEntries } from '../src/engine/markets.js'

afterEach(cleanup)
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const start = () => fireEvent.click(button('Run best eligible route'))
const result = () => screen.getByRole('status', { name: 'Route result' })
const m = MARKETS[0]
const variant = {
  projection: projectReplay({
    cases: m.cases,
    fields: ['instruction', 'requested_pct'],
    allowedFields: m.defaults.allowedFields,
    task: m.task,
  }),
  task: 'main' as const,
  masked: false,
  inputKey: 'first',
}
async function mount(ask: WebLlmSession['ask'], history: Partial<ReplayRun> = {}) {
  const session = { ask, stop: vi.fn(), release: vi.fn(async () => {}) }
  const addRun = vi.fn(() => true)
  const load = vi.fn(() => ({ ready: Promise.resolve(session), cancel: vi.fn() }))
  const observed: ReplayRun = {
    provider: 'webllm',
    model: WEBLLM_MODELS[0].id,
    label: 'measured',
    masked: false,
    task: 'main',
    id: 'past',
    inputKey: 'first',
    decisions: m.cases.map((c) => c.label),
    elapsedMs: 90,
    costUsd: 0,
    trust: 'local',
    ...history,
  }
  const props = {
    entries: starterEntries(m),
    config: m.defaults,
    variant,
    confirmed: true,
    runs: [observed],
    scores: new Map([
      ['past', scoreRun({ cases: m.cases, decisions: observed.decisions, penalty: 2 })],
    ]),
    addRun,
    detectGpu: async () => ({ ok: true, f16: true }),
    loadLib: async () => ({
      load,
      cached: async () => false,
      forget: async () => {},
      vramMb: () => 42,
    }),
    cancelKey: 'initial',
    onOpenEngine: vi.fn(),
  }
  const view = render(<RoutePanel {...props} />)
  await act(async () => {
    fireEvent.click(button('Check WebGPU for Route'))
  })
  expect(button('Load route model')).toBeDisabled()
  expect(load).not.toHaveBeenCalled()
  fireEvent.click(button(/Route may fetch/))
  await act(async () => {
    fireEvent.click(button('Load route model'))
  })
  expect(load).toHaveBeenCalledTimes(1)
  return {
    session,
    addRun,
    edit: () => view.rerender(<RoutePanel {...props} cancelKey="edited" confirmed={false} />),
  }
}
it('uses matching browser history and restarts from row one with rules after model unavailability', async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce('{"decision":true}')
    .mockRejectedValueOnce(new Error('Device lost'))
  const { addRun } = await mount(ask)
  await act(async () => {
    start()
  })
  expect(ask).toHaveBeenCalledTimes(2)
  expect(result()).toHaveTextContent('Fell back to Local rules')
  expect(addRun).toHaveBeenCalledTimes(1)
  expect(addRun).toHaveBeenCalledWith(
    variant,
    expect.objectContaining({
      provider: 'local-rules',
      decisions: expect.arrayContaining([expect.any(Boolean)]),
    })
  )
  expect(JSON.stringify(ask.mock.calls[0])).not.toMatch(/"baseline"|"label"|free_text_note/)
})
it('does not fall back on malformed model output', async () => {
  const { addRun } = await mount(async () => 'maybe')
  await act(async () => {
    start()
  })
  expect(result()).toHaveTextContent('did not fall back')
  expect(addRun).not.toHaveBeenCalled()
})
it.each(['edit', 'cancel'])('discards a late model answer after %s', async (action) => {
  let resume!: (s: string) => void
  const response = new Promise<string>((done) => {
    resume = done
  })
  const { addRun, edit, session } = await mount(() => response)
  start()
  if (action === 'edit') edit()
  else fireEvent.click(button('Cancel route run'))
  expect(session.stop).toHaveBeenCalledOnce()
  await act(async () => {
    resume('{"decision":false}')
    await response
  })
  expect(addRun).not.toHaveBeenCalled()
  expect(result()).toHaveTextContent(/cancelled/i)
})
it.each([{ masked: true }, { inputKey: 'different' }, { task: 'alt' as const }])(
  'ignores history from another review %o',
  async (change) => {
    const ask = vi.fn()
    const { addRun } = await mount(ask, change)
    await act(async () => {
      start()
    })
    expect(ask).not.toHaveBeenCalled()
    expect(addRun).toHaveBeenCalledWith(variant, expect.objectContaining({ provider: 'local-rules' }))
  }
)
