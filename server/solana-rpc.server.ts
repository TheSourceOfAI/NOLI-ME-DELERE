// Trusted Solana JSON-RPC reads and the one broadcast call. Public endpoints by default;
// SOLANA_RPC_DEVNET / SOLANA_RPC_MAINNET may name a private endpoint. The URL can carry a
// token, so it never appears in an error, a log line or a return value.
import { NETWORKS, TOKEN_ACCOUNT_BYTES, type Network } from '../src/engine/settlement.js'

export class RpcError extends Error {
  constructor(message = 'The Solana network could not be reached.') {
    super(message)
    this.name = 'RpcError'
  }
}

export interface SolanaRpc {
  latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>
  finalizedHeight(): Promise<number>
  /** The finalized transaction in jsonParsed form, or null. */
  transaction(signature: string): Promise<unknown>
  /** Whether any validator has seen the signature yet, below finality. */
  seen(signature: string): Promise<boolean>
  /** Finalized signatures that name an address, oldest first. */
  signaturesFor(address: string): Promise<{ signature: string; failed: boolean }[]>
  lamports(address: string): Promise<number>
  /** Token base units in an account; "0" when the account does not exist. */
  tokenUnits(account: string): Promise<string>
  exists(address: string): Promise<boolean>
  tokenAccountRent(): Promise<number>
  /** Broadcast once. `sent: false` means the node refused it before forwarding. */
  send(base64: string): Promise<{ sent: true } | { sent: false; reason: string }>
}

const DEFAULTS: Record<Network, string> = {
  devnet: 'https://api.devnet.solana.com',
  mainnet: 'https://api.mainnet-beta.solana.com',
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function solanaRpc(network: Network, fetcher: typeof fetch = fetch): SolanaRpc {
  const override = process.env[network === 'mainnet' ? 'SOLANA_RPC_MAINNET' : 'SOLANA_RPC_DEVNET']
  const url = override && /^https:\/\//.test(override) ? override : DEFAULTS[network]
  let checked = false

  async function raw(
    method: string,
    params: unknown[]
  ): Promise<{ result?: unknown; error?: { code?: number; message?: string } }> {
    let response: Response
    try {
      response = await fetcher(url, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(12_000),
      })
    } catch {
      throw new RpcError()
    }
    if (!response.ok)
      throw new RpcError(
        response.status === 429
          ? 'The Solana endpoint is rate limiting requests. Try again shortly.'
          : undefined
      )
    const body: unknown = await response.json().catch(() => null)
    if (!isRecord(body)) throw new RpcError()
    return body as { result?: unknown; error?: { code?: number; message?: string } }
  }
  async function call(method: string, params: unknown[]): Promise<unknown> {
    if (!checked) {
      // an endpoint for the wrong cluster must never verify a payment
      const genesis = await raw('getGenesisHash', [])
      if (genesis.result !== NETWORKS[network].genesis)
        throw new RpcError('The configured Solana endpoint is not on the expected network.')
      checked = true
    }
    const body = await raw(method, params)
    if (body.error || body.result === undefined) throw new RpcError()
    return body.result
  }
  const valueOf = (result: unknown) => (isRecord(result) ? result['value'] : undefined)

  return {
    async latestBlockhash() {
      const value = valueOf(await call('getLatestBlockhash', [{ commitment: 'finalized' }]))
      if (
        !isRecord(value) ||
        typeof value['blockhash'] !== 'string' ||
        typeof value['lastValidBlockHeight'] !== 'number'
      )
        throw new RpcError()
      return { blockhash: value['blockhash'], lastValidBlockHeight: value['lastValidBlockHeight'] }
    },
    async finalizedHeight() {
      const height = await call('getBlockHeight', [{ commitment: 'finalized' }])
      if (typeof height !== 'number') throw new RpcError()
      return height
    },
    transaction: (signature) =>
      call('getTransaction', [
        signature,
        { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
      ]),
    async seen(signature) {
      const value = valueOf(
        await call('getSignatureStatuses', [[signature], { searchTransactionHistory: true }])
      )
      return Array.isArray(value) && value[0] !== null && value[0] !== undefined
    },
    async signaturesFor(address) {
      const list = await call('getSignaturesForAddress', [
        address,
        { limit: 20, commitment: 'finalized' },
      ])
      if (!Array.isArray(list)) throw new RpcError()
      return list
        .filter(isRecord)
        .filter((s) => typeof s['signature'] === 'string')
        .map((s) => ({
          signature: s['signature'] as string,
          failed: s['err'] !== null && s['err'] !== undefined,
        }))
        .reverse()
    },
    async lamports(address) {
      const value = valueOf(await call('getBalance', [address, { commitment: 'confirmed' }]))
      if (typeof value !== 'number') throw new RpcError()
      return value
    },
    async tokenUnits(account) {
      const value = valueOf(
        await call('getAccountInfo', [account, { encoding: 'jsonParsed', commitment: 'confirmed' }])
      )
      if (value === null) return '0'
      const data = isRecord(value) ? value['data'] : null
      const parsed = isRecord(data) ? data['parsed'] : null
      const info = isRecord(parsed) ? parsed['info'] : null
      const amount =
        isRecord(info) && isRecord(info['tokenAmount']) ? info['tokenAmount']['amount'] : null
      return typeof amount === 'string' && /^\d+$/.test(amount) ? amount : '0'
    },
    async exists(address) {
      return (
        valueOf(
          await call('getAccountInfo', [
            address,
            { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } },
          ])
        ) !== null
      )
    },
    async tokenAccountRent() {
      const rent = await call('getMinimumBalanceForRentExemption', [TOKEN_ACCOUNT_BYTES])
      if (typeof rent !== 'number') throw new RpcError()
      return rent
    },
    async send(base64) {
      if (!checked) await call('getGenesisHash', [])
      const body = await raw('sendTransaction', [
        base64,
        { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 0 },
      ])
      if (typeof body.result === 'string') return { sent: true }
      // -32002: the node simulated the transaction, it failed, and it was not forwarded
      if (body.error?.code === -32002) {
        const message = String(body.error.message ?? '')
        const reason = /insufficient funds|insufficient lamports/i.test(message)
          ? 'the wallet does not hold enough USDC or SOL'
          : /blockhash not found/i.test(message)
            ? 'the approval took too long and expired'
            : "the network's simulation of the transfer failed"
        return { sent: false, reason }
      }
      throw new RpcError()
    },
  }
}
