import { useEffect, useState, useRef } from 'react'
import {
  NETWORKS,
  readWalletAddress,
  usdToBaseUnits,
  formatUsdc,
  formatSol,
  explorerUrl,
  type Network,
} from '../engine/settlement.js'
import { unsignedTransfer, matchesSignedTransfer } from '../engine/settlement-wire.js'
import type { Transaction } from '@solana/web3.js'
import type { Attempt, Quote, SettlementView } from '../../server/settlement.server'
import './settlement.css'

type Wallet = {
  connect(): Promise<{ publicKey: { toString(): string } }>
  publicKey?: { toString(): string }
  signTransaction(t: Transaction): Promise<Transaction>
}
type ResponseData = {
  address?: string | null
  quote?: Quote
  attempt?: Attempt
  settlement?: SettlementView | null
  detail?: string
  state?: string
  blocksLeft?: number
}
export type PaymentRequest = (
  action: 'status' | 'save' | 'quote' | 'begin' | 'submit' | 'recheck',
  network: Network,
  body?: Record<string, unknown>
) => Promise<ResponseData>
type Props = { buyer: boolean; price: number; request: PaymentRequest }
function device(which: string) {
  const scope = window as unknown as {
    phantom?: { solana?: Wallet }
    solana?: Wallet & { isPhantom?: boolean }
    solflare?: Wallet
  }
  const wallet =
    which === 'Solflare'
      ? scope.solflare
      : (scope.phantom?.solana ?? (scope.solana?.isPhantom ? scope.solana : undefined))
  if (!wallet)
    throw Error(
      'Open SOURCE in the ' +
        which +
        ' wallet browser or install the official ' +
        which +
        ' extension. Never enter a seed phrase here.'
    )
  return wallet
}
export function Settlement(props: Props) {
  const [network, setNetwork] = useState<Network>('devnet')
  const [locked, setLocked] = useState(false)
  const amount = usdToBaseUnits(props.price)
  if (!amount) return <p>This specialist offered a free review. No payment is due.</p>
  return (
    <section className="settle" aria-label="USDC settlement">
      <header>
        <b>▟ {props.buyer ? 'Pay the winner' : 'Winning bid'}</b>
        <strong>{formatUsdc(amount)} USDC</strong>
      </header>
      <div className="s-tabs">
        {(['devnet', 'mainnet'] as const).map((n) => (
          <button
            key={n}
            type="button"
            disabled={locked}
            onClick={() => setNetwork(n)}
            aria-pressed={network === n}
          >
            {n === 'devnet' ? 'Devnet · TEST' : 'Mainnet · REAL'}
          </button>
        ))}
      </div>
      <p>
        {network === 'devnet'
          ? 'Test tokens only. A devnet transfer never pays the real bill.'
          : 'Real USDC. A finalized transfer is irreversible.'}{' '}
        One payment per winning review. Wallet addresses, amount and an opaque reference appear on
        Solana.
      </p>
      <Payment key={network} {...props} network={network} setLocked={setLocked} />
    </section>
  )
}
function Payment({
  network,
  buyer,
  price,
  request,
  setLocked,
}: Props & { network: Network; setLocked: (b: boolean) => void }) {
  const [payee, setPayee] = useState<string | null | undefined>()
  const [row, setRow] = useState<SettlementView | null>(null)
  const [quote, setQuote] = useState<Quote>()
  const [address, setAddress] = useState('')
  const [approved, setApproved] = useState(false)
  const [real, setReal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [which, setWhich] = useState('Phantom')
  const running = useRef(false),
    active = useRef(true),
    attempt = useRef<string | null>(null)
  const value = usdToBaseUnits(price).toString()
  const walletAddress = readWalletAddress(address)
  const mainnet = network === 'mainnet'
  const pending = row?.status === 'submitted'
  const paid = row?.status === 'paid'
  function accept(out: ResponseData) {
    if (out.address !== undefined) setPayee(out.address)
    if (out.settlement !== undefined) setRow(out.settlement)
    setNote(
      out.state === 'locked'
        ? 'Another approval is active. Wait for it to expire and recheck.'
        : out.detail || ''
    )
  }
  async function work(action: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setLocked(true)
    setError('')
    setNote('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request interrupted. Recheck before trying again.')
    } finally {
      running.current = false
      setBusy(false)
      setLocked(false)
    }
  }
  async function refresh() {
    const r = await request('status', network)
    if (active.current) accept(r)
  }
  async function recheck() {
    if (row) accept(await request('recheck', network, { settlementId: row.id }))
    else await refresh()
  }
  useEffect(() => {
    active.current = true
    void work(refresh)
    return () => {
      active.current = false
    }
  }, [network])
  useEffect(() => {
    if (!pending || busy || error) return
    const t = setTimeout(() => void work(recheck), 7000)
    return () => clearTimeout(t)
  }, [pending, busy, error, row?.id])
  async function connect() {
    setQuote(undefined)
    setApproved(false)
    setReal(false)
    const wallet = device(which)
    const payer = (await wallet.connect()).publicKey.toString()
    if (!buyer) {
      setAddress(payer)
      return
    }
    const { quote: q } = await request('quote', network, { payer })
    if (
      !q ||
      q.network !== network ||
      q.payer !== payer ||
      q.payee !== payee ||
      q.amount !== value ||
      q.mint !== NETWORKS[network].mint
    )
      throw Error('The quote differs from the winning terms. Reload the challenge.')
    setQuote(q)
  }
  async function pay() {
    if (
      !quote ||
      !approved ||
      (mainnet && !real) ||
      paid ||
      pending ||
      !quote.enoughSol ||
      !quote.enoughUsdc
    )
      return
    setReal(false)
    setApproved(false)
    const wallet = device(which)
    const response = await request('begin', network, {
      payer: quote.payer,
      confirmed: true,
      mainnetConfirmed: real,
      attemptId: attempt.current,
    })
    accept(response)
    const a = response.attempt
    if (response.state !== 'ready' || !a || !active.current) return
    if (
      a.network !== network ||
      a.mint !== NETWORKS[network].mint ||
      a.payer !== quote.payer ||
      a.payee !== payee ||
      a.amount !== value ||
      wallet.publicKey?.toString() !== a.payer
    )
      throw Error('The wallet or payment terms changed. Review a new quote.')
    attempt.current = a.attemptId
    const tx = await unsignedTransfer(a)
    let signed: Transaction
    try {
      signed = await wallet.signTransaction(tx)
    } catch {
      throw Error('Wallet approval was cancelled or failed. SOURCE has not sent a transaction.')
    }
    if (!active.current) return
    const bytes = signed.serialize()
    const encoded = btoa(String.fromCharCode(...bytes))
    if (!(await matchesSignedTransfer(encoded, a)))
      throw Error('Wallet changed the reviewed transfer. Nothing was sent.')
    setQuote(undefined)
    try {
      const result = await request('submit', network, {
        attemptId: a.attemptId,
        settlementId: a.settlementId,
        signedTransaction: encoded,
      })
      accept(result)
    } catch {
      setPayee(undefined)
      throw Error(
        'Submission could not be confirmed. Refresh status and check the receipt before any new approval.'
      )
    }
  }
  const controls = (
    <div className="s-actions">
      <select
        aria-label="Wallet"
        disabled={busy}
        value={which}
        onChange={(e) => {
          setWhich(e.target.value)
          setApproved(false)
          setQuote(undefined)
          setReal(false)
        }}
      >
        <option>Phantom</option>
        <option>Solflare</option>
      </select>
      <button type="button" disabled={busy} onClick={() => void work(connect)}>
        {buyer ? 'Connect & review' : 'Use wallet address'}
      </button>
    </div>
  )
  return (
    <div className="s-detail">
      {payee === undefined && !error && <p role="status">Reading payment status…</p>}
      {payee === null &&
        (buyer ? (
          <p>Waiting for the seller to lock a payout address. Refresh here when it’s ready.</p>
        ) : (
          <>
            {controls}
            <label>
              Your Solana wallet address
              <input
                autoComplete="off"
                spellCheck={false}
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value)
                  setApproved(false)
                }}
                disabled={busy}
                placeholder="Public address only"
              />
            </label>
            {address && !walletAddress.ok && <p role="alert">{walletAddress.error}</p>}
            <label>
              <input
                type="checkbox"
                disabled={busy || !walletAddress.ok}
                checked={approved}
                onChange={(e) => setApproved(e.target.checked)}
              />{' '}
              I own this address and understand that it locks for this bid on both networks.
            </label>
            <button
              type="button"
              className="s-primary"
              disabled={busy || !approved || !walletAddress.ok}
              onClick={() =>
                void work(async () => {
                  const saved = await request('save', network, {
                    address: address.trim(),
                    confirmed: true,
                  })
                  setPayee(saved.address)
                  setApproved(false)
                })
              }
            >
              Lock payout address
            </button>
          </>
        ))}
      {payee && (
        <>
          <p>
            Recipient <code>{payee}</code>
          </p>
          <b role="status">
            {paid
              ? mainnet
                ? 'USDC payment finalized'
                : 'Devnet test finalized'
              : pending
                ? 'Pending finalization'
                : mainnet
                  ? 'Unpaid'
                  : 'No finalized test transfer'}
          </b>
          {row?.signature && (
            <a rel="noreferrer" target="_blank" href={explorerUrl(network, row.signature)}>
              View {network} receipt ↗
            </a>
          )}
          {paid && (
            <small>
              Slot {row?.slot} · {row?.verified_at && new Date(row.verified_at).toLocaleString()}
            </small>
          )}
          {!buyer && !paid && !pending && (
            <p>The buyer can now review and sign. Check back here for confirmation.</p>
          )}
          {buyer && !paid && !pending && (
            <>
              {controls}
              {quote && (
                <>
                  <dl>
                    <dt>From</dt>
                    <dd>{quote.payer}</dd>
                    <dt>Network</dt>
                    <dd>{NETWORKS[network].label}</dd>
                    <dt>Mint</dt>
                    <dd>{quote.mint}</dd>
                    <dt>Transfer</dt>
                    <dd>{formatUsdc(quote.amount)} USDC</dd>
                    <dt>Base fee</dt>
                    <dd>{formatSol(quote.feeLamports)} SOL</dd>
                    <dt>Account rent</dt>
                    <dd>Up to {formatSol(quote.rentLamports)} SOL</dd>
                    <dt>Available</dt>
                    <dd>
                      {formatUsdc(quote.payerUnits)} USDC · {formatSol(quote.payerLamports)} SOL
                    </dd>
                  </dl>
                  {!quote.enoughSol || !quote.enoughUsdc ? (
                    <p role="alert">
                      Insufficient{' '}
                      {(!quote.enoughUsdc ? 'USDC ' : '') + (!quote.enoughSol ? 'SOL ' : '')}on{' '}
                      {network}. Fund this wallet and review again.
                    </p>
                  ) : (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={approved}
                          disabled={busy}
                          onChange={(e) => setApproved(e.target.checked)}
                        />{' '}
                        I checked the amount, recipient, fee and network.
                      </label>
                      {mainnet && (
                        <label>
                          <input
                            type="checkbox"
                            checked={real}
                            disabled={busy}
                            onChange={(e) => setReal(e.target.checked)}
                          />{' '}
                          I authorize a real, irreversible mainnet transfer.
                        </label>
                      )}
                      <button
                        type="button"
                        className="s-primary"
                        disabled={busy || !approved || (mainnet && !real)}
                        onClick={() => void work(pay)}
                      >
                        {mainnet ? 'Sign real USDC payment' : 'Sign devnet test transfer'}
                      </button>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {note && <p role="status">{note}</p>}
      {error && <p role="alert">{error}</p>}
      {!paid && (
        <button
          type="button"
          className="s-refresh"
          disabled={busy}
          onClick={() => void work(payee === undefined ? refresh : recheck)}
        >
          {busy ? 'Checking…' : row && payee ? 'Recheck on Solana' : 'Refresh payment status'}
        </button>
      )}
    </div>
  )
}
