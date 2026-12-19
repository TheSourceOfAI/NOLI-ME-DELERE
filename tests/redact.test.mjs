import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  OPF_LABELS,
  buildScan,
  maskText,
  mergeSpans,
  quickScan,
  readSpans,
  scanDigest,
} from '../src/engine/redact.js'

const labels = (text) => quickScan(text).map((s) => `${s.label}:${text.slice(s.start, s.end)}`)

test('quick patterns: finds the shapes it claims and nothing in plain words', () => {
  assert.deepEqual(labels('mail ana@example.org now'), ['email:ana@example.org'])
  assert.deepEqual(labels('see https://example.org/a?b=1 please'), ['url:https://example.org/a?b=1'])
  assert.deepEqual(labels('call +1 (415) 555-0142 today'), ['phone:+1 (415) 555-0142'])
  assert.deepEqual(labels('card 4242 4242 4242 4242 ok'), ['card:4242 4242 4242 4242'])
  assert.deepEqual(labels('host 10.0.0.12 down'), ['ip:10.0.0.12'])
  assert.deepEqual(labels('to 0x52908400098527886E0F7030069857D2E4169EE7'), [
    'wallet:0x52908400098527886E0F7030069857D2E4169EE7',
  ])
  assert.deepEqual(labels('key sk-proj_AbCdEf123456GhIjKlMnOp'), [
    'secret:sk-proj_AbCdEf123456GhIjKlMnOp',
  ])
  // ordinary case text, including amounts and percentages, is left alone
  assert.deepEqual(quickScan('withdraw 50% of my liquidity, about 5200 USD, order 1234567'), [])
  // a name is not something fixed patterns can know
  assert.deepEqual(quickScan('refund for Marcus Chen of Lisbon'), [])
  // a 16 digit number that fails the card checksum is not called a card
  assert.ok(!labels('ref 4242 4242 4242 4243').some((l) => l.startsWith('card')))
})

test('quick patterns: an email inside a link is one span, never two overlapping ones', () => {
  const text = 'open https://example.org/u/ana@example.org now'
  const spans = quickScan(text)
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i].start >= spans[i - 1].end)
  assert.ok(!maskText(text, spans).includes('ana@example.org'))
})

test('masking: replaces spans with labels, merges overlaps, refuses spans that do not fit', () => {
  const text = 'mail ana@example.org or bo@example.org'
  assert.equal(maskText(text, quickScan(text)), 'mail [EMAIL] or [EMAIL]')
  assert.equal(
    maskText('abcdef', [
      { start: 1, end: 3, label: 'x' },
      { start: 2, end: 5, label: 'y' },
    ]),
    'a[X]f'
  )
  assert.deepEqual(
    mergeSpans([
      { start: 4, end: 6, label: 'b' },
      { start: 0, end: 2, label: 'a' },
    ]).map((s) => s.label),
    ['a', 'b']
  )
  assert.equal(maskText('abc', []), 'abc')
  assert.throws(() => maskText('abc', [{ start: 1, end: 9, label: 'x' }]))
  assert.throws(() => maskText('abc', [{ start: 2, end: 2, label: 'x' }]))
})

const items = [
  { ref: 'task', text: 'Decide for Ana 👩‍💻 Lima' },
  { ref: 'c0001.instruction', text: '😀 mail ana@example.org' },
]
const scan = buildScan(items)
const hash = await scanDigest(scan.json)
const file = (over = {}, spans = [[], [{ label: 'private_email', start: 7, end: 22 }]]) =>
  JSON.stringify({
    version: 1,
    kind: 'noli-redact-spans',
    scanHash: hash,
    engine: 'openai-privacy-filter',
    unit: 'codepoint',
    items: items.map((item, i) => ({ ref: item.ref, spans: spans[i] })),
    ...over,
  })
const read = (text) => readSpans(text, { scanHash: hash, items })

test('scan file: exact shape, and its digest is the SHA-256 of its bytes', () => {
  assert.equal(scan.json, JSON.stringify({ version: 1, kind: 'noli-redact-scan', items }))
  assert.equal(hash, createHash('sha256').update(scan.json).digest('hex'))
  assert.throws(() => buildScan([]))
  assert.throws(() => buildScan([items[0], items[0]]))
})

test('spans file: code point offsets become UTF-16 offsets, emoji included', () => {
  const out = read(file())
  assert.equal(out.ok, true)
  // the emoji before the address is one Python character and two UTF-16 units
  const span = out.spans['c0001.instruction'][0]
  assert.equal(items[1].text.slice(span.start, span.end), 'ana@example.org')
  assert.equal(maskText(items[1].text, out.spans['c0001.instruction']), '😀 mail [PRIVATE_EMAIL]')
  // a span over a joined emoji sequence stays whole
  const person = read(file({}, [[{ label: 'private_person', start: 11, end: 23 }], []]))
  assert.equal(person.ok, true)
  assert.equal(maskText(items[0].text, person.spans.task), 'Decide for [PRIVATE_PERSON]')
})

test('spans file: refused for a wrong hash, shape, label, range, overlap or missing text', async () => {
  const bad = async (text, pattern) => {
    const out = read(text)
    assert.equal(out.ok, false, text.slice(0, 80))
    if (pattern) assert.match(out.error, pattern)
  }
  await bad(file({ scanHash: '0'.repeat(64) }), /different scan/)
  await bad(file({ scanHash: 'nope' }))
  await bad(file({ version: 2 }))
  await bad(file({ kind: 'noli-redact-scan' }))
  await bad(file({ engine: 'regex' }))
  await bad(file({ unit: 'utf16' }))
  await bad(file({ text: 'leak' }), /must not carry text/)
  await bad('not json')
  await bad('[]')
  await bad(
    file({}, [[], [{ label: 'private_email', start: 7, end: 22, text: 'ana@example.org' }]]),
    /exactly/
  )
  await bad(file({}, [[], [{ label: 'nickname', start: 7, end: 22 }]]), /eight/)
  await bad(file({}, [[], [{ label: 'private_email', start: 7, end: 23 }]]), /outside/)
  await bad(file({}, [[], [{ label: 'private_email', start: -1, end: 3 }]]), /outside/)
  await bad(file({}, [[], [{ label: 'private_email', start: 3, end: 3 }]]), /outside/)
  await bad(file({}, [[], [{ label: 'private_email', start: 1.5, end: 3 }]]), /outside/)
  await bad(
    file({}, [
      [],
      [
        { label: 'private_email', start: 7, end: 12 },
        { label: 'secret', start: 10, end: 22 },
      ],
    ]),
    /overlap/
  )
  await bad(file({ items: [{ ref: 'task', spans: [] }] }), /every text value/)
  await bad(
    file({
      items: [
        { ref: 'task', spans: [] },
        { ref: 'task', spans: [] },
      ],
    }),
    /twice/
  )
  await bad(
    file({
      items: [
        { ref: 'task', spans: [] },
        { ref: 'c0009.note', spans: [] },
      ],
    }),
    /not in the scan/
  )
  await bad('x'.repeat(2_000_001), /too large/)
  // the text changed after the export: the old file no longer binds
  const moved = buildScan([{ ...items[0] }, { ref: items[1].ref, text: items[1].text + '!' }])
  assert.equal(
    readSpans(file(), { scanHash: await scanDigest(moved.json), items: moved.scan.items }).ok,
    false
  )
})

const python = spawnSync('python3', ['-c', 'import sys; print(sys.version_info >= (3, 10))'], {
  encoding: 'utf8',
})
test(
  'noli-redact.py: builds a text-free spans file that this page accepts, and refuses bad model output',
  { skip: python.stdout?.trim() !== 'True' },
  () => {
    const helper = fileURLToPath(new URL('../public/noli-redact.py', import.meta.url))
    const program = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("noli_redact", sys.argv[1])
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
raw = sys.stdin.buffer.read()
items, digest = mod.read_scan(raw)
class S:
    def __init__(self, label, start, end): self.label, self.start, self.end = label, start, end
def detect(text):
    at = text.find("ana@example.org")
    return [S("private_email", at, at + 15)] if at >= 0 else []
out = {"good": mod.build(items, digest, detect)}
for name, fake in (("label", lambda t: [S("nickname", 0, 1)]), ("range", lambda t: [S("secret", 0, len(t) + 1)]), ("overlap", lambda t: [S("secret", 0, 3), S("secret", 2, 4)])):
    try:
        mod.build(items, digest, fake); out[name] = "accepted"
    except mod.Stop:
        out[name] = "refused"
for name, body in (("extra", b'{"version":1,"kind":"noli-redact-scan","items":[],"x":1}'), ("notjson", b"nope")):
    try:
        mod.read_scan(body); out[name] = "accepted"
    except mod.Stop:
        out[name] = "refused"
print(json.dumps(out))
`
    const run = spawnSync('python3', ['-c', program, helper], {
      input: scan.json,
      encoding: 'utf8',
    })
    assert.equal(run.status, 0, run.stderr)
    const out = JSON.parse(run.stdout)
    assert.deepEqual(
      [out.label, out.range, out.overlap, out.extra, out.notjson],
      Array(5).fill('refused')
    )
    assert.equal(out.good.scanHash, hash)
    assert.ok(!JSON.stringify(out.good).includes('example.org'))
    const back = read(JSON.stringify(out.good))
    assert.equal(back.ok, true)
    assert.equal(maskText(items[1].text, back.spans['c0001.instruction']), '😀 mail [PRIVATE_EMAIL]')
    // the helper names exactly the labels this page accepts, and the official package and call
    const source = spawnSync('python3', ['-c', 'import sys; print(open(sys.argv[1]).read())', helper], {
      encoding: 'utf8',
    }).stdout
    for (const label of OPF_LABELS) assert.ok(source.includes(`"${label}"`))
    assert.ok(source.includes('from opf import OPF'))
    assert.ok(source.includes('OPF(device="cpu", output_mode="typed")'))
    assert.ok(source.includes('model.redact(text).detected_spans'))
    assert.ok(source.includes('pip install git+https://github.com/openai/privacy-filter.git'))
  }
)
