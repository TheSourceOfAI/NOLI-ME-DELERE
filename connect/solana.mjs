import bs58 from 'bs58'
import WebSocket from 'ws'
import { check, hash, redact, api, Notice } from './common.mjs'
export const DLMM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo'
const feed = 'https://dlmm.datapi.meteora.ag/pools'
export function address(v) {
  check(
    typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) && bs58.decode(v).length === 32,
    'Expected a Solana public address.'
  )
  return v
}
function formatPool(raw) {
  const binStep = raw?.pool_config?.bin_step
  check(
    Number.isInteger(binStep) && binStep > 0 && !raw.is_blacklisted,
    'Pool unavailable or unrecognised.'
  )
  return {
    name: redact(raw.name).slice(0, 48),
    address: address(raw.address),
    binStep,
    price: Number.isFinite(raw.current_price) ? raw.current_price : null,
  }
}
export async function pools(request = api()) {
  const data = await request('Meteora', feed)
  check(Array.isArray(data?.data), 'Unexpected pool listing.')
  return {
    pools: data.data
      .filter((r) => !r.is_blacklisted)
      .slice(0, 10)
      .map(formatPool),
  }
}
export async function pool(key, request = api()) {
  const v = formatPool(await request('Meteora', feed + '/' + address(key)))
  check(v.address === key, 'Meteora pool mismatch.')
  return { pool: v }
}
// Anchor instruction names from Meteora DLMM. An execution is evidence, never the requested intent.
const names = [
  'claim_fee',
  'claim_fee2',
  'remove_liquidity',
  'remove_liquidity2',
  'remove_all_liquidity',
  'remove_liquidity_by_range',
  'remove_liquidity_by_range2',
  'rebalance_liquidity',
]
const decode = new Map(names.map((name) => [hash('global:' + name).slice(0, 16), name]))
export function events(tx, wallet) {
  const msg = tx?.transaction?.message
  if (!msg || !tx.meta || tx.meta.err != null) return []
  const accounts = [
    ...msg.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ]
  const instructions = [
    ...msg.instructions,
    ...(tx.meta.innerInstructions ?? []).flatMap((v) => v.instructions),
  ]
  const hits = []
  for (const ix of instructions) {
    if (
      accounts[ix.programIdIndex] !== DLMM ||
      !Array.isArray(ix.accounts) ||
      !ix.accounts.some((i) => accounts[i] === wallet)
    )
      continue
    try {
      const name = decode.get(Buffer.from(bs58.decode(ix.data)).subarray(0, 8).toString('hex'))
      if (name) hits.push(name)
    } catch {}
  }
  return hits
}
function draft(hits, slot, signature) {
  const id = hash(String(signature)).slice(0, 12)
  return {
    id: 'chain-' + id,
    input: { instruction: '' },
    baseline: null,
    label: null,
    context: 'Slot ' + slot + ' · ' + hits.join(' + ') + ' · ref ' + id,
  }
}
export async function history({ wallet }, env, request = api()) {
  check(env.HELIUS_API_KEY, 'Set HELIUS_API_KEY locally.')
  const v = await request('Helius', 'https://mainnet.helius-rpc.com/', {
    query: { 'api-key': env.HELIUS_API_KEY },
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransactionsForAddress',
      params: [
        address(wallet),
        {
          transactionDetails: 'full',
          encoding: 'json',
          maxSupportedTransactionVersion: 0,
          sortOrder: 'desc',
          limit: 50,
          commitment: 'finalized',
        },
      ],
    },
  })
  check(
    !v?.error && Array.isArray(v.result?.data),
    'Helius history unavailable. Check RPC access and credits.'
  )
  const rows = []
  for (const tx of v.result.data) {
    const hits = events(tx, wallet)
    if (hits.length) rows.push(draft(hits, tx.slot, tx.transaction.signatures[0]))
  }
  return {
    rows,
    warnings: [
      'Last 50 finalized transactions. Only successful DLMM actions touching this address are shown. Supply the original instruction, the agent’s decision and the reviewed answer.',
    ],
  }
}
export function parseStream(msg) {
  const tx = msg?.params?.result?.value?.transaction
  if (msg?.method !== 'parsedTransactionNotification' || tx?.status !== 'ok' || !tx.signature)
    return null
  const hits = tx.instructions
    ?.filter((i) => i.programId === DLMM && names.includes(i.instructionName))
    .map((i) => i.instructionName)
  return hits?.length ? draft(hits, tx.slot, tx.signature) : null
}
export function watch(wallet, env, onRow, onStop, Socket = WebSocket) {
  check(env.HELIUS_API_KEY, 'Helius access is required.')
  const filter = {
    programs: [DLMM],
    accounts: { include: [address(wallet)] },
    includeFailed: false,
    includeCpi: true,
  }
  const socket = new Socket('wss://beta.helius-rpc.com/', {
    headers: { 'x-api-key': env.HELIUS_API_KEY },
    maxPayload: 4000000,
    handshakeTimeout: 15000,
  })
  const recent = new Set()
  let done = false
  function stop(error) {
    if (done) return
    done = true
    socket.close()
    onStop(error)
  }
  socket.on('open', () =>
    socket.send(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'parsedTransactionSubscribe', params: [filter] })
    )
  )
  socket.on('message', (buf) => {
    if (done) return
    try {
      const msg = JSON.parse(buf.toString())
      if (msg.error) return stop(new Notice('Helius subscription refused.'))
      const row = parseStream(msg)
      if (!row || recent.has(row.id)) return
      recent.add(row.id)
      if (recent.size > 1000) recent.delete(recent.values().next().value)
      onRow(row)
    } catch {
      stop(new Notice('Unreadable stream message.'))
    }
  })
  socket.on('close', () => stop(new Notice('Stream disconnected. Reconnect and check recent history.')))
  socket.on('error', () => stop(new Notice('Could not connect to Helius Parsed Streams.')))
  return () => stop()
}
