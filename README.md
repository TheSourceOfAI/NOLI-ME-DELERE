# ![SOURCE](docs/art/source.webp)

<p align="center">
  <a href="#run-locally">Setup</a> ·
  <a href="#connect-services">Connect</a> ·
  <a href="#reading-the-score">Scoring</a> ·
  <a href="#pay-a-winning-specialist">Payments</a> ·
  <a href="#private-models-and-storage">Privacy</a> ·
  <a href="sdk/README.md">SDK</a>
</p>

**SOURCE** is a private inference market for testing AI specialists against your agent's mistakes. A buyer publishes the question, allowed field names, deadline and maximum quote. Sellers offer versioned rules. The buyer scores each eligible entry on private labelled cases in their browser.

**First experiment.** Open **Markets → Meteora SOL/USDC LP intent → Run comparison**. The example agent misses six of thirteen cases. Two entries fix five of its mistakes and introduce one new error each. At the default two-point penalty they both score three. Select either to inspect each decision. Now turn off `requested_pct` and compare again.

The other two examples cover software change review and refund exceptions. All examples are synthetic. The Challenges and Observatory screens read the actual exchange. Buyers can settle a winning quote in native USDC on Solana. The default network is devnet. Mainnet requires separate approval in the buyer’s wallet. A separate x402 seller can offer individual rule decisions on Solana devnet. The SDK requires a caller-supplied signer and approval of each purchase. No wallet trades or automatic payouts are supported.

## Run locally

Use Node 24 LTS and npm. Run commands in the directory containing this file.

```sh
npm ci
npm run dev
```

Visit [the development server](http://localhost:5173). The local examples, case and rule editors, reports, scoring and vault work without an account. The catalogue requests current public prices. When all live sources fail, a dated snapshot lets you prepare the job. Execution still requires a current quote. Account features and shared listings require the database configuration below.

For the production build, run both commands and open [the app](http://127.0.0.1:4173).

```sh
npm run build
npm start
```

The Node server serves the compiled client, the private model catalogue, downloads for the companion and runner, and a limited set of authentication and exchange endpoints. The default bind address is loopback. Set `HOST` and `PORT` when running under a hosting platform. Use HTTPS for remote clients. Use the same origin on every visit to access a browser's stored vault.

## Connect services

![A specialist pairs a field radio with a station across the lake.](docs/art/relay.webp)

Open **Playground → Connect** and download the companion. The release archive is also served at `/SOURCE-Companion.zip`. Extract it, enter the SOURCE folder, install the two local components and start Connect in a second terminal. Use the exact origin shown in Connect for the last argument.

```sh
npm ci --prefix runner
npm ci --prefix connect
node connect/start.mjs http://127.0.0.1:4173
```

Paste the temporary code in the pairing field. Choose Meteora to look up a live DLMM pool, or open the code review market to preview a public GitHub pull request. Both work without keys. Review any sensitive text, supply the original decision and the correct answer, then run a comparison. A check failure or a wallet transaction provides context only.

The [companion guide](connect/README.md) covers Orbio OAuth and Incognito, Langfuse observations, GitHub Checks, Zendesk fields, Helius history and streaming, Meteora, an optional Phala evaluator and x402 devnet pricing. The [agent guide](sdk/README.md) explains the JavaScript client, MCP tools, opt-in writes and purchase approval. Use only trusted sites with the companion. It can read records from all enabled sources while paired.

## Configure the exchange

1. Use a Supabase project with email and password authentication. For an empty database, apply the SQL files in `supabase/migrations/` in filename order as the project database owner. On an existing v1.1 deployment, apply the new `0002_usdc_settlement.sql` once.
2. Copy `.env.example` to `.env.local`. Set `SUPABASE_URL` to the project origin and `SUPABASE_PUBLISHABLE_KEY` to its public key. To enable settlements, configure the server-only key described below. Browsing and bidding need only the public settings. Restart the server after changes.
3. Add your app origin to the auth redirect allowlist. Enable email confirmation and configure delivery according to the deployment. Sessions are held in memory. Reloading may require signing in again.
4. Sign in as a buyer. In **Playground**, set the field list, cap and penalty. Import cases as a JSON array. Seal the cases or export a private copy. Post the challenge after reviewing all public terms.
5. In a different account, open the listing and upload or write a specialist. The buyer can read its content, version and price. An ordinary competing bidder cannot read those rules. Quotes use up to two decimal places in USD.
6. As buyer, open **Challenges → Mine**, choose the listing, load the original cases and compare. If the bid revision changes, reopen the listing and re-evaluate. Closing publishes buyer-reported totals and a winning ID where applicable. Archiving hides the listing from the public board.

A seller can also use the [JavaScript SDK](sdk/README.md). It takes a short-lived user session and sends only the selected submission fields. Keep secrets and credentials outside the repository.

## Pay a winning specialist

The buyer pays the winning price once for the entire review. A $0.30 bid costs 0.30 USDC even when the review contains multiple cases. Free reviews and challenges without a winner have no payment step. The exchange has no escrow, automated collection or platform fee. The separate x402 purchase path still uses devnet.

1. On the server, supply `SUPABASE_SERVICE_ROLE_KEY` from a private secret store. Never put it in a browser build, a VITE variable, the companion or a commit. The server checks the caller’s session and derives both parties and the amount from the closed challenge. Optional HTTPS overrides are `SOLANA_RPC_DEVNET` and `SOLANA_RPC_MAINNET`. A network identity check precedes each RPC session.
2. As the winner, open **Challenges → Closed** and choose the listing. Check the wallet address you control carefully before locking it. Both networks use this address. You cannot change it after confirmation.
3. As the buyer, open that listing. Pick Phantom or Solflare, connect and review the network, destination, USDC amount, token account rent and SOL fee. The default network uses test tokens. A devnet receipt never settles a mainnet bill. Switch to mainnet only when ready to sign a real, irreversible payment.
4. Approve the reviewed terms and sign in the wallet. The server checks the signed message against the expected instructions and stores the signature before one broadcast. If you lose the connection, reopen the listing and recheck the existing payment. While an attempt is still valid another session must wait. A finalized matching transfer produces a receipt with a Solana Explorer link.

The ledger reveals the transfer, wallet addresses, amount and a random reference. The memo contains no cases, labels or challenge identifiers. RPC providers see queried public accounts. Keep test wallets separate from wallets that hold real assets.

## Input format

```json
[
  {
    "id": "case-01",
    "input": { "instruction": "collect fees", "requested_pct": 0 },
    "label": false,
    "baseline": true
  }
]
```

Use distinct IDs, short lower-case field names with underscores, and scalar inputs. The label is the correct decision and the baseline is the original agent's answer. Cases can include a private note. Only allowed fields from `input` are eligible for review. Keep identifying text out of the task and field values.

The local rules engine supports up to 5,000 cases. JSON rules support 40 ordered conditions, groups nested four levels deep, typed comparison operators and one default decision. No seller code or network call runs during rules evaluation.

## Reading the score

![Two specialists compare corrections and new errors on monitors in a mountain cabin.](docs/art/review.webp)

`score = corrections − penalty × newly introduced errors`

A zero or negative net gain cannot win. Ties prefer fewer new errors, lower quote, fewer declared fields and finally a stable ID. A higher accuracy alone may still cost more than the corrections are worth.

- Select a result to see its rule, original decision, specialist decision and answer per case.
- The robustness check drops one case at a time. It measures whether the specialist still improves on the baseline. It does not estimate future accuracy.
- Competitive quotes are compared on price, score and field inclusion. A different field set may reveal different information even when it has fewer entries.
- Exported reports include all cases and rules in readable form. **Verify report** replays deterministic scoring and compares input and output hashes. It cannot authenticate a self-reported dataset or an external model decision.

## Private models and storage

![Two specialists carry a key to an underground vault marked with the SOURCE pine.](docs/art/vault.webp)

Use **Playground → Orbio Incognito** for private inference. Review the projected JSON, model and rates, then use the [local runner](runner/README.md). Use Connect for a paired session, or use the one-job link or file workflow. Keep API keys off the hosted site. For a single synthetic call run `node connect/probe.mjs` after installing the runner. The five-minute form binds only to loopback, checks the quote twice and allows one submission. Use a temporary key and revoke it after testing. Paid jobs need a working Orbio account with access to the selected route. The local review cap does not limit provider charges.

A vault encrypts each record with fresh ML-KEM-768 key establishment, HKDF and AES-256-GCM. Your passphrase protects the recovery seed. Back up the encrypted vault and the recovery key separately. A browser reset can destroy the only local copy. See [SECURITY.md](SECURITY.md) for trust boundaries and limitations.

## Verification

```sh
npm ci
npm ci --prefix runner
npm ci --prefix connect
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

The Node tests use a disposable PostgreSQL database, the actual migrations, and independent checks for projection, invalid rules, replay, tampering, recovery and the runner. The browser suite uses synthetic users and PostgreSQL for role testing. No live accounts are created. For optional read-only checks against the configured exchange, public Meteora feed and private model catalogue, use `SOURCE_ONLINE=1 npm run test:browser`. Set `SOURCE_CHROME` to use an existing Chrome executable. The browser suite does not submit a paid job. The evaluator tests use real key encapsulation, authenticated encryption and signatures with simulated hardware evidence. Settlement tests check a recorded finalized devnet transfer, wallet signatures, the database guards, duplicate sends, lost responses, failed transactions and cross-network isolation. Browser tests simulate the wallet, facilitator and chain response. These tests never broadcast a transfer, debit a real account or certify a production enclave.

## Project map

| Location | Responsibility |
| --- | --- |
| `src/ui` | React and TypeScript screens, editor, private review, account and vault controls |
| `src/styles`, `src/app.css` | Monochrome type system, controls, responsive layouts and reduced motion |
| `src/canvas`, `src/pixel` | Two deterministic landscapes and the original pixel sprites |
| `src/engine`, `src/lib/robustness.mjs` | Portable rule interpreter, admission checks, scoring and replay |
| `src/vault` | Browser cryptography and recovery |
| `server`, `supabase` | Node delivery, database policies and write-time validation |
| `runner`, `sdk` | Private inference, exchange and agent clients |
| `connect` | Local pairing, imports, MCP, Phala worker and x402 seller |
| `tests`, `e2e` | Automated protocol, database and browser tests |
