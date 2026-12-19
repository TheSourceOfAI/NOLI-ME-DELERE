// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { webcrypto } from 'node:crypto'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { ReplayPanel } from '../src/ui/ReplayPanel'
import { fresh } from '../src/models'
import { type ReplayState } from '../src/ui/replay-support'
import { hashRequest, type RunnerRequest } from '../src/engine/protocol.js'
import { buildScan, scanDigest } from '../src/engine/redact.js'
import { projectReplay, textItems } from '../src/engine/replay.js'
import { WEBLLM_MODELS, type WebLlmSession, type WebLlmLib } from '../src/ui/webllm'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
const download = vi.fn()
vi.mock('../src/ui/replay-support', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/replay-support')>()),
  downloadText: (...args: unknown[]) => download(...args),
  fileStamp: () => 'stamp',
  readFileText: (file: { text: () => Promise<string> }) => file.text(),
}))
let latest: ReplayState
const lib = vi.fn<() => Promise<WebLlmLib>>()
const gpu = vi.fn(async () => ({ ok: true, f16: true }))
const catalogue = vi.fn(async () => [])
function Harness() {
  const [state, set] = useState<ReplayState>(() => ({ ...fresh(), casesEpoch: 0 }))
  const dispatch = (
    change:
      | { type: 'set-input'; index: number; field: string; value: string }
      | { type: 'patch-case'; index: number; patch: { label: boolean } }
      | { type: 'set-penalty'; value: number }
      | { type: 'replace-cases'; cases: ReplayState['cases'] }
  ) =>
    set((prev) => {
      if (change.type === 'replace-cases')
        return { ...prev, cases: change.cases, casesEpoch: prev.casesEpoch + 1 }
      if (change.type === 'set-penalty')
        return { ...prev, config: { ...prev.config, regressionPenalty: change.value } }
      return {
        ...prev,
        cases: prev.cases.map((c, i) =>
          i !== change.index
            ? c
            : change.type === 'set-input'
              ? { ...c, input: { ...c.input, [change.field]: change.value } }
              : { ...c, ...change.patch }
        ),
      }
    })
  const [open, setOpen] = useState(true)
  latest = state
  return (
    <>
      <ReplayPanel
        state={state}
        open={open}
        onOpen={setOpen}
        loadLib={lib}
        detectGpu={gpu}
        loadModels={catalogue}
      />
      <button
        onClick={() =>
          dispatch({
            type: 'set-input',
            index: 0,
            field: 'instruction',
            value: 'mail ana@example.org to claim fees',
          })
        }
      >
        x-email
      </button>
      <button
        onClick={() =>
          dispatch({ type: 'set-input', index: 0, field: 'instruction', value: 'withdraw 50%' })
        }
      >
        x-input
      </button>
      <button onClick={() => dispatch({ type: 'patch-case', index: 0, patch: { label: true } })}>
        x-label
      </button>
      <button onClick={() => dispatch({ type: 'set-penalty', value: 3 })}>x-penalty</button>
      <button
        onClick={() =>
          dispatch({
            type: 'replace-cases',
            cases: state.cases.map((c) => ({ ...c, label: !c.label })),
          })
        }
      >
        x-replace
      </button>
      <button
        onClick={() =>
          dispatch({
            type: 'replace-cases',
            cases: Array.from({ length: 250 }, (_, i) => ({
              ...state.cases[i % state.cases.length]!,
              id: `row-${i}`,
            })),
          })
        }
      >
        x-250
      </button>
    </>
  )
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const engine = (name: string) =>
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${name}$`) }))
const review = () => screen.getByRole('button', { name: /I reviewed all/ })
const rows = () => within(screen.getByRole('table', { name: 'Runs side by side' })).getAllByRole('row')
const load = (name: string, file: object) =>
  fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { files: [file] } })
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } })
const file = (text: string) => ({ size: text.length, text: async () => text })
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (value: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const exportRequest = async () => {
  await act(async () => press('Download request.json'))
  await waitFor(() => expect(download).toHaveBeenCalled())
  return JSON.parse(download.mock.calls.at(-1)?.[1] as string) as RunnerRequest
}
const result = async (request: RunnerRequest, decide = true) =>
  JSON.stringify({
    version: 1,
    provider: request.provider,
    model: request.model,
    requestHash: await hashRequest(request),
    results: request.cases.map((c) => ({ id: c.id, decision: decide })),
  })
const fakeLib = (session?: WebLlmSession, ready?: Promise<WebLlmSession>) =>
  ({
    vramMb: () => 400,
    cached: async () => false,
    forget: vi.fn(async () => {}),
    load: vi.fn(() => ({ ready: ready ?? Promise.resolve(session!), cancel: vi.fn() })),
  }) satisfies WebLlmLib
const fakeSession = (ask = vi.fn(async () => '{"decision":true}')) => ({
  ask,
  stop: vi.fn(),
  release: vi.fn(async () => {}),
})
async function readyWeb(session = fakeSession()) {
  const api = fakeLib(session)
  lib.mockResolvedValue(api)
  engine('In-browser model')
  await act(async () => press('Check this browser'))
  press(/Download and load SmolLM2/)
  await act(async () => press('Load model'))
  return { session, api }
}
async function openOllama() {
  engine('Ollama')
  press(/I reviewed all/)
  return exportRequest()
}
function details(name: string) {
  const summary = screen.getByText(name, { exact: true })
  const el = summary.closest('details')!
  fireEvent.click(summary)
  el.open = true
  fireEvent(el, new Event('toggle'))
}

// generic <pre> with aria-label gets no role in jsdom. Access it through its label instead.
const inputText = () => screen.getByLabelText('Exact input preview').textContent!

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Replay panel', () => {
  it('opens with exact projected inputs, runs nothing until a click, and needs no account or model for local rules', () => {
    render(<Harness />)
    expect(lib).not.toHaveBeenCalled()
    expect(gpu).not.toHaveBeenCalled()
    expect(catalogue).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()
    expect(rows()).toHaveLength(2)
    const p = JSON.parse(inputText()) as { task: string; cases: { id: string; input: object }[] }
    expect(p.task).toBe(latest.task)
    expect(p.cases[0]?.id).toBe('c0001')
    expect(inputText()).not.toMatch(/"label"|"baseline"|"note"|"wallet_note"|"m01"/)
    expect(review()).toHaveAttribute('aria-pressed', 'false')
    press(/Run local rules/)
    expect(rows()).toHaveLength(3)
    const local = rows()[2]!
    expect(local).toHaveTextContent('Local rules')
    expect(local).toHaveTextContent('$0')
    expect(local).toHaveTextContent('This tab')
    expect(lib).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()
  })

  it('handles 250 imported cases, shows every projected row on request, and scores the local rules', () => {
    render(<Harness />)
    press('x-250')
    expect(inputText()).not.toMatch(/row-/)
    press('Show all 250 rows')
    expect(JSON.parse(inputText()).cases).toHaveLength(250)
    press(/Run local rules/)
    expect(rows()).toHaveLength(3)
    expect(screen.getByText(/250 labelled cases from the Cases panel/)).toBeInTheDocument()
  })

  it('masks individual spans, distinguishes quick patterns, and never runs a raw comparison automatically', () => {
    render(<Harness />)
    press('x-email')
    press('Scan with quick patterns')
    expect(inputText()).toContain('[EMAIL]')
    expect(inputText()).not.toContain('ana@example.org')
    expect(screen.getByText('Quick pattern', { exact: true })).toBeInTheDocument()
    press(/Run local rules/)
    expect(rows()).toHaveLength(3)
    expect(rows()[2]).toHaveTextContent('masked')
    // switching off the span changes the input and retires the masked run
    press('Masked: email in c0001.instruction')
    expect(inputText()).toContain('ana@example.org')
    expect(rows()).toHaveLength(2)
    press('Not masked: email in c0001.instruction')
    press(/Run local rules/)
    // nothing ran on raw by itself
    expect(rows()).toHaveLength(3)
    press('Raw, unmasked')
    expect(rows()).toHaveLength(3)
    press(/Run local rules/)
    expect(rows()).toHaveLength(4)
    details('Consistency, task wording and masking')
    expect(screen.getByText(/masking changed 0 of 13 decisions/)).toBeInTheDocument()
  })

  it('confirmation is invalidated by any edit, a masking toggle or a whole-case replacement', () => {
    render(<Harness />)
    press(/I reviewed all/)
    expect(review()).toHaveAttribute('aria-pressed', 'true')
    press('x-label')
    expect(review()).toHaveAttribute('aria-pressed', 'false')
    press(/I reviewed all/)
    press('x-penalty')
    expect(review()).toHaveAttribute('aria-pressed', 'false')
    press(/I reviewed all/)
    change('Task', 'Another task.')
    expect(review()).toHaveAttribute('aria-pressed', 'false')
    press(/I reviewed all/)
    press('x-replace')
    expect(review()).toHaveAttribute('aria-pressed', 'false')
    // reverting an edit does not resurrect approval
    press(/I reviewed all/)
    change('Task', 'Different.')
    change('Task', latest.task)
    expect(review()).toHaveAttribute('aria-pressed', 'false')
  })

  it('runs two rule sets, repeats one, compares alternate wording and exports totals without private data', () => {
    render(<Harness />)
    press(/Run local rules/)
    press(/Run local rules/)
    details('Alternate task wording · optional sensitivity check')
    change('Alternate wording of the same task', 'Only say true for a withdrawal.')
    press('Alternate task')
    press(/Run local rules/)
    change('Rule set', latest.entries[1]!.id)
    press(/Run local rules/)
    details('Consistency, task wording and masking')
    expect(screen.getByText(/rows identical across 2 runs/)).toHaveTextContent('100.0%')
    expect(screen.getByText(/decisions changed with the wording/)).toBeInTheDocument()
    press('Download totals only')
    const text = download.mock.calls.at(-1)?.[1] as string
    const report = JSON.parse(text) as { runs: unknown[] }
    expect(report.runs).toHaveLength(4)
    expect(text).not.toMatch(/"cases"|"decisions"|"inputKey"|"instruction"|"wallet_note"|"c0001"/)
    expect(text).not.toContain('Only say true for a withdrawal')
    expect(text).not.toContain(latest.task)
  })

  it('exports the unchanged v1 request, imports only bound complete booleans, and leaves unknown metadata honest', async () => {
    render(<Harness />)
    const request = await openOllama()
    expect(Object.keys(request)).toEqual([
      'version',
      'provider',
      'model',
      'maxTokens',
      'task',
      'fields',
      'cases',
    ])
    expect(request.cases[0]?.id).toBe('c0001')
    expect(JSON.stringify(request)).not.toMatch(/"label"|"baseline"|"note"|"m01"/)
    await act(async () => load('Load result.json', file(await result(request))))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[2]).toHaveTextContent('unknown cost')
    expect(rows()[2]).toHaveTextContent('user supplied')
    const bad = JSON.parse(await result(request)) as { results: unknown[] }
    bad.results.pop()
    await act(async () => load('Load result.json', file(JSON.stringify(bad))))
    expect(rows()).toHaveLength(3)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('no decision for'))
  })

  it('supports measured file metadata and explicit timing/cost typed for a v1 external file', async () => {
    render(<Harness />)
    const request = await openOllama()
    change('Seconds taken, if the file has none', '3.5')
    change('USD charged, if the file has none', '0.02')
    await act(async () => load('Load result.json', file(await result(request))))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[2]).toHaveTextContent('3.5 s')
    expect(rows()[2]).toHaveTextContent('total $0.02')
    const measured = {
      ...JSON.parse(await result(request)),
      meta: { elapsedMs: 500, promptTokens: 200, completionTokens: 52, costUsd: 0 },
    } as object
    await act(async () => load('Load result.json', file(JSON.stringify(measured))))
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect(rows()[3]).toHaveTextContent('500 ms')
    expect(rows()[3]).toHaveTextContent('total $0')
  })

  it.each(['x-input', 'x-label', 'x-penalty', 'x-replace', 'revoke', 'model', 'close', 'reset'])(
    'discards a delayed result and late error on %s',
    async (action) => {
      render(<Harness />)
      const request = await openOllama()
      const hold = deferred<string>()
      load('Load result.json', { size: 100, text: () => hold.promise })
      if (action === 'revoke') press(/I reviewed all/)
      else if (action === 'model') change('Local model name', 'llama3.2:3b')
      else if (action === 'close') press('close')
      else if (action === 'reset') press('Reset Replay')
      else press(action)
      await act(async () => hold.resolve(await result(request)))
      if (action === 'close') press('Open Replay')
      expect(rows()).toHaveLength(2)
      expect(screen.queryByText(/Result verified against/)).not.toBeInTheDocument()
      expect(
        screen.queryByText(/different export|not answer|could not be read/)
      ).not.toBeInTheDocument()
    }
  )

  it('a newer result import wins, and a late failed read stays silent', async () => {
    render(<Harness />)
    const request = await openOllama()
    const hold = deferred<string>()
    load('Load result.json', { size: 100, text: () => hold.promise })
    await act(async () => load('Load result.json', file(await result(request, false))))
    await waitFor(() => expect(rows()).toHaveLength(3))
    await act(async () => hold.reject(new Error('PRIVATE FAILED FILE')))
    expect(rows()).toHaveLength(3)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('reloads a matching request after reset but refuses one for a different task', async () => {
    render(<Harness />)
    const request = await openOllama()
    press('Reset Replay')
    engine('Ollama')
    press(/I reviewed all/)
    await act(async () => load('Re-load a request.json', file(JSON.stringify(request))))
    await waitFor(() => expect(screen.getByText(/Request recognised/)).toBeInTheDocument())
    await act(async () => load('Load result.json', file(await result(request))))
    await waitFor(() => expect(rows()).toHaveLength(3))
    await act(async () =>
      load('Re-load a request.json', file(JSON.stringify({ ...request, task: 'not this' })))
    )
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('not the reviewed input'))
  })

  it('imports hash-bound Privacy Filter spans and retires them when the text changes', async () => {
    render(<Harness />)
    press('x-email')
    details('OpenAI Privacy Filter · optional, on your own computer')
    await act(async () => press('Download scan.json'))
    await waitFor(() => expect(download).toHaveBeenCalled())
    const scanText = download.mock.calls.at(-1)?.[1] as string
    const scan = JSON.parse(scanText) as { items: { ref: string; text: string }[] }
    const spans = JSON.stringify({
      version: 1,
      kind: 'noli-redact-spans',
      engine: 'openai-privacy-filter',
      unit: 'codepoint',
      scanHash: await scanDigest(scanText),
      items: scan.items.map((i) => ({
        ref: i.ref,
        spans: i.ref === 'c0001.instruction' ? [{ label: 'private_email', start: 5, end: 20 }] : [],
      })),
    })
    await act(async () => load('Load spans.json', file(spans)))
    await waitFor(() => expect(inputText()).toContain('[PRIVATE_EMAIL]'))
    expect(screen.getByText('Privacy Filter file', { exact: true })).toBeInTheDocument()
    press('x-input')
    expect(screen.queryByText('Privacy Filter file', { exact: true })).not.toBeInTheDocument()
    expect(inputText()).not.toContain('[PRIVATE_EMAIL]')
    // the old file is rejected if reloaded after an edit
    await act(async () => load('Load spans.json', file(spans)))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('different scan file'))
  })

  it('discards Privacy Filter spans when the text changed during a read or a newer file was chosen', async () => {
    render(<Harness />)
    details('OpenAI Privacy Filter · optional, on your own computer')
    const p = projectReplay({
      cases: latest.cases,
      fields: latest.config.allowedFields,
      allowedFields: latest.config.allowedFields,
      task: latest.task,
    })
    const scan = buildScan(textItems(p))
    const spans = JSON.stringify({
      version: 1,
      kind: 'noli-redact-spans',
      engine: 'openai-privacy-filter',
      unit: 'codepoint',
      scanHash: await scanDigest(scan.json),
      items: scan.scan.items.map((i) => ({ ref: i.ref, spans: [] })),
    })
    const hold = deferred<string>()
    load('Load spans.json', { size: 100, text: () => hold.promise })
    press('x-input')
    await act(async () => hold.resolve(spans))
    expect(screen.queryByText(/span suggestions loaded/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('never loads the model without consent, gives a real structured decision interface, and releases it', async () => {
    render(<Harness />)
    const session = fakeSession()
    const { api } = await readyWeb(session)
    expect(api.load).toHaveBeenCalledWith(WEBLLM_MODELS[0].id, expect.any(Function))
    expect(session.ask).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Run on 13 rows/ })).toBeDisabled()
    press(/I reviewed all/)
    await act(async () => press(/Run on 13 rows/))
    expect(session.ask).toHaveBeenCalledTimes(13)
    const sent = JSON.stringify(session.ask.mock.calls)
    expect(sent).not.toMatch(/"label"|"baseline"|"note"|"wallet_note"|"m01"/)
    expect(rows()).toHaveLength(3)
    expect(rows()[2]).toHaveTextContent('WebGPU')
    await act(async () => press('Release model'))
    expect(session.release).toHaveBeenCalledTimes(1)
  })

  it.each(['x-input', 'revoke', 'switch', 'close', 'cancel'])(
    'cancels an in-browser run on %s and discards a late answer',
    async (action) => {
      render(<Harness />)
      const hold = deferred<string>()
      const ask = vi.fn(() => hold.promise)
      const session = fakeSession(ask)
      await readyWeb(session)
      press(/I reviewed all/)
      await act(async () => press(/Run on 13 rows/))
      expect(ask).toHaveBeenCalledTimes(1)
      if (action === 'revoke') press(/I reviewed all/)
      else if (action === 'switch') engine('Local rules')
      else if (action === 'close') press('close')
      else if (action === 'cancel') press('Cancel run')
      else press(action)
      await act(async () => hold.resolve('{"decision":true}'))
      expect(session.stop).toHaveBeenCalled()
      if (action === 'close') press('Open Replay')
      expect(rows()).toHaveLength(2)
      expect(ask).toHaveBeenCalledTimes(1)
    }
  )

  it('cancels and cleans up a weight download, and refuses a bad model answer whole', async () => {
    render(<Harness />)
    const hold = deferred<WebLlmSession>()
    const api = fakeLib(undefined, hold.promise)
    lib.mockResolvedValue(api)
    engine('In-browser model')
    await act(async () => press('Check this browser'))
    expect(screen.getByRole('button', { name: 'Load model' })).toBeDisabled()
    press(/Download and load SmolLM2/)
    await act(async () => press('Load model'))
    press('Cancel download')
    expect(api.load.mock.results[0]!.value.cancel).toHaveBeenCalled()
    const abandoned = fakeSession()
    await act(async () => hold.resolve(abandoned))
    expect(abandoned.release).toHaveBeenCalled()
    expect(abandoned.ask).not.toHaveBeenCalled()
    press('Reset Replay')
    const bad = fakeSession(vi.fn(async () => '{"decision":"true"}'))
    await readyWeb(bad)
    press(/I reviewed all/)
    await act(async () => press(/Run on 13 rows/))
    expect(rows()).toHaveLength(2)
    expect(screen.getByRole('alert')).toHaveTextContent('whole run was discarded')
  })
})
