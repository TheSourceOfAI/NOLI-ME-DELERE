# ![NOLI ME DELERE](docs/art/side-a.gif)

<p align="center">
  <a href="#run-locally">Quick start</a> ·
  <a href="#how-a-challenge-works">Challenges</a> ·
  <a href="#reading-the-score">Scoring</a> ·
  <a href="#the-please-test">The Please Test</a> ·
  <a href="#noli-replay">Replay</a> ·
  <a href="#adversary">Adversary</a> ·
  <a href="#connect-services">Connect</a> ·
  <a href="#pay-a-winning-specialist">Payments</a> ·
  <a href="#private-models-and-storage">Privacy</a> ·
  <a href="sdk/README.md">SDK</a>
</p>

**NOLI ME DELERE** is a private inference market where AI specialists compete to fix your agent’s mistakes. You keep the test cases and answer key in your browser. Each specialist proposes a rule and a price. You can inspect every decision before choosing a winner.

An agent reads `exit the pool` and decides to withdraw. Give it `please exit the pool` and it decides to stay. One word flipped the decision. Can a specialist fix that mistake without breaking the cases your agent already gets right?

<details>
<summary>View the cassette interface</summary>

![The NOLI ME DELERE homepage with its three-dimensional cassette, playback controls and challenge shortcuts.](docs/art/interface-preview.png)

*Reference artwork for the interactive cassette. Use play, pause and winding controls in the local build.*

</details>

## Run locally

Use Node 24 LTS and npm. From the repository root, run

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). You can edit cases, compare rules, export reports and use the vault without an account. For accounts and shared listings, [configure the exchange](#configure-the-exchange).

The model catalogue fetches public prices. If the feeds are unavailable, you can prepare a job from a dated snapshot. Running the job requires a current quote.

For the production build, run both commands and open [the app](http://127.0.0.1:4173).

```sh
npm run build
npm start
```

The Node server delivers the compiled client, the private model catalogue, downloads for the companion and runner, and a limited set of authentication and exchange endpoints. The default bind address is loopback. Set `HOST` and `PORT` when running under a hosting platform. Use HTTPS for remote clients. Use the same origin on every visit to access a browser's stored vault.

## Your first comparison

1. Open **Markets → Meteora SOL/USDC LP intent → Run comparison**. The example agent gets 6 of 13 cases wrong.
2. Find the two entries that each fix five mistakes and introduce one new error. Select either one to inspect the decisions it changed.
3. Turn off `requested_pct` and compare again. Look for the decisions that depended on that field.

The Meteora, software review and refund examples use synthetic cases. **Challenges** and **Observatory** read the configured exchange.

## How a challenge works

![Exploded view of the cassette showing its rear shell, two reels, tape and labelled faceplate.](docs/art/cassette-assembly.webp)

| Step | What happens | Who can see it |
| --- | --- | --- |
| 01 · Publish | The buyer defines the question, allowed fields, deadline, penalty and maximum quote. | Everyone viewing the listing can read the terms. |
| 02 · Bid | Sellers submit versioned rules, a quote and a note. | The seller, buyer and privileged database operators can inspect a bid. |
| 03 · Test | The browser runs each eligible rule against the same cases and compares its decisions with the baseline. | Cases, expected answers and local reports stay on the buyer’s device by default. |
| 04 · Close | The buyer checks the result and closes the listing. | The exchange shows buyer-reported totals and the winning ID, if any. Payment needs separate approval. |

Keep case values, wallet addresses and secrets out of public descriptions. See [what each participant can read](SECURITY.md#where-the-data-goes).

## Reading the score

![An oscilloscope showing a signal trace, with its probe unplugged.](docs/art/oscilloscope.webp)

`score = corrections − penalty × newly introduced errors`

At the default penalty, a new mistake costs two points. Both entries in the example score **5 − (2 × 1) = 3**. At a penalty of five they would score zero, so neither would qualify.

Only a positive score can win. Ties favour fewer new errors, then a lower quote, then fewer declared fields, then a stable ID.

- **Inspect a case** to see the original decision, the specialist’s rule and decision, and the expected answer.
- **Check robustness** by dropping one case at a time. This shows how much a particular case matters to the result.
- **Compare quotes** against the fields each rule needs. An extra field can expose information even if the price stays the same.
- **Verify a report** to replay deterministic scoring and compare input and output hashes. Reports contain readable cases and rules. Replay cannot authenticate a self-reported dataset or an external model’s decision.

## NOLI Replay

Open [Try Replay](http://localhost:5173/#playground/replay) and press **Run local rules**. Pick another rule set and run it against the same cases. The comparison shows which mistakes each engine fixed, which answers it broke and the cost per correction when a price is available. Change the task wording or compare masked and raw inputs to see where decisions flip. Each variant needs its own run.

**NOLI Redact** can scan the task and approved text fields for patterns in your browser. For an optional second pass, use the [local Privacy Filter helper](public/noli-redact.py). Keep the plaintext `scan.json` file private. The returned `spans.json` contains positions and labels bound to that scan. Both detectors can miss personal information, so read the full preview before approving it.

| Engine | How to run it |
| --- | --- |
| Local rules | Choose a specialist. No model or account is required. |
| WebLLM | Check for WebGPU support and approve a model download. Inference runs in your browser. |
| Ollama | Start Ollama with cloud access disabled. Download [noli-replay.mjs](public/noli-replay.mjs) and the request, then run `node noli-replay.mjs ollama request.json result.json`. |
| Tinfoil | Follow the runner instructions in Replay. The terminal asks for confirmation before a paid request through the Tinfoil client. |
| Orbio Incognito | Select a private model from the live catalogue and use the [Orbio runner](runner/README.md). Keep provider keys in the terminal. |

Replay accepts up to 1,000 cases. Use Node 24.22.1 or newer for the standalone model runner. Each request includes the reviewed task, approved fields and numbered rows. The original IDs, answer key, notes and baseline decisions stay in your tab. Sensitive details inside approved text can still reach the selected provider.

Load `result.json` in the same tab. Replay checks the request hash, provider, model and one Boolean decision per row. These checks bind the result to its request. They cannot establish who produced the file. **Download totals only** exports summary metrics without individual cases or answers.

## The Please Test

Open **Try Replay → The Please Test** in version 1.4. Start with the Meteora example, expand **Review edits**, then press **Test local rules**. Each engine sees the same approved, optionally masked fields. Each case gets four passes.

| Pass | Example | What it measures |
| --- | --- | --- |
| Original | exit the pool | Accuracy against the local label |
| Repeat | exit the pool | Variability with the same input |
| Polite | please exit the pool | Whether adding a courtesy changes the decision |
| Alternative | leave the pool | Sensitivity to an alternate phrase |

The two edits are deterministic candidates. Check that the meaning survives each edit. For instance, *leave* can be ambiguous. A flip is a disagreement, not proof that wording caused an error. The isolated **Share + exit** demo deliberately depends on a prefix. It never enters the routing queue.

The 13 starter cases produce 13 repeat comparisons and 26 wording comparisons per engine. **Agreement** counts unchanged wording decisions. **Stable & right** counts cases where all four answers match the label. One always-wrong answer can agree perfectly and still get no credit. On the starter set Fee intent guard stays correct on 10 of 13, Stated share only on 11 of 13. Both originally score 11 of 13.

Opt into the 12 extra synthetic Meteora cases for an independent check. The holdout uses the original task and approved fields, excludes overlapping wording, and never affects the routing score. These public examples cannot guarantee a model has never seen them. For an independent evaluation of your own, reserve a private validation set.

**Stability** under **Rank by** requires at least one stable correct case. It orders eligible engines by that share, then accuracy, latency and cost per correction. Default routing still favours accuracy. Test a browser model only after confirming the preview, loading a model in Route and approving the edits. WebLLM uses pinned weight and WebGPU program revisions. Changes to the review, engine setup or permissions invalidate measurements. A model download can require a fresh cache after upgrading.

**Export metrics** saves counts, field name, model revision, sampling and dataset digests. Treat these as private. Cases, labels and individual answers stay out of the export. For Node, see the [SDK examples](sdk/README.md#the-please-test).

## NOLI 1.4 · Route

Open **Try Replay → Route** or load [the Playground](http://127.0.0.1:4173/?replay=1). Review the visible inputs and choose accuracy, stability, latency or cost per correction. Route ranks past runs on the current input only. An unmeasured route shows unknown until it has evidence. You can run individual engines first to build a comparison.

**Run best eligible route** starts a rule set or an approved, loaded WebLLM model. If the first engine is unavailable, Route tries the next eligible one. Cancel, invalid output and edits prevent partial scores. Results appear under Compare, including regressions and net score. File-based models remain a manual hand-off. A price estimate or a provider name cannot establish an enforceable spending ceiling or verified attestation.

For agent-side automation the [standalone SDK](sdk/README.md) adds local Ollama, trusted adapters, per-attempt approval, cumulative budget reservation and a single deadline. Build it with `npm run pack:sdk`. See the [release notes](CHANGELOG.md) before upgrading.

## Adversary

Open **Try Adversary → Try the exit test** in the [local Playground](http://localhost:5173/#playground/adversary). The example rule checks the beginning of the instruction.

| Instruction | Intended decision | Rule output |
| --- | --- | --- |
| `exit the pool` | Withdraw | Withdraw |
| `please exit the pool` | Withdraw | Keep |

The second instruction means the same thing, but the prefix no longer matches. You can also try adding a cancellation at the end. That can change the intended action while the rule keeps returning the original answer.

1. Select an eligible rule set and a case. **Test variants** edits one allowed field at a time. The smallest flip is the shortest change among the edits tested. The original case and your line-up stay intact.
2. Review the intended decision and the original agent’s actual answer. Mark ambiguous wording **Needs clarification** to exclude it from scoring. Confirming a mistake reruns the rule.
3. Promote confirmed mistakes to local cases and rerun the comparison. Promotion clears imported predictions for the old set. To keep the cases, encrypt them in the vault or export a readable private file. A changed case count cannot settle an existing listing.

### Failure hunts

A failure hunt asks sellers to predict where a rule is wrong. **True** flags a miss. **False** passes the input. The buyer keeps the labelled set, including correctly handled controls, and reviews the public terms before posting. The set contains only fields the audited rule declared. Identical visible inputs with conflicting answers are rejected.

With one confirmed miss, twelve controls and a penalty of two, a detector that finds only the miss earns one point. Flagging every case scores −23. Save the private set before leaving the Playground. On the listing, choose **Load cases** or reopen the encrypted set in the vault and choose **Review Playground cases**. A winning quote still needs separate buyer approval for payment.

### Optional Orbio suggestions

Local edits work offline. To request model suggestions, review one non-sensitive text field and download `seed.json` into the project root. Keep the key in your local terminal environment. Run these commands with Node 24, replacing the two placeholders with a provider and model from the live catalogue.

```sh
npm ci --prefix runner
node runner/source-adversary.mjs seed.json variants.json PROVIDER MODEL
```

The helper displays the exact prompt and an estimated price. Type `RUN` only if you approve one paid request. Actual charges may exceed the estimate. Import `variants.json` in the same panel. A SHA-256 digest binds the file to the seed. It cannot prove which model wrote the edits. Every suggestion still needs local testing and human review. Keep both plaintext files private.

## Connect services

Open **Playground → Connect**. If you don’t have a local copy of this repository, download and extract the companion there. In a second terminal, open the folder containing `connect/` and `runner/`. Replace the final argument with the exact origin shown in Connect.

```sh
npm ci --prefix runner
npm ci --prefix connect
node connect/start.mjs http://127.0.0.1:4173
```

Paste the temporary code in the pairing field. A paired tab can read enabled services for 30 minutes. Stop the companion to invalidate the code. Choose Meteora to look up a live DLMM pool, or open the code review market to preview a public GitHub pull request. Both work without keys. Review any sensitive text, supply the original decision and the correct answer, then run a comparison. A check failure or a wallet transaction provides context only.

The [companion guide](connect/README.md) covers Orbio OAuth and Incognito, Langfuse observations, GitHub Checks, Zendesk fields, Helius history and streaming, Meteora, an optional Phala evaluator and x402 devnet pricing. The [agent guide](sdk/README.md) explains the JavaScript client, MCP tools, opt-in writes and purchase approval. Use only trusted sites with the companion. It can read records from all enabled sources while paired.

## Configure the exchange

1. Use a Supabase project with email and password authentication. For an empty database, apply the SQL files in `supabase/migrations/` in filename order as the project database owner. On an existing v1.1 deployment, apply the new `0002_usdc_settlement.sql` once.
2. Copy `.env.example` to `.env.local`. Set `SUPABASE_URL` to the project origin and `SUPABASE_PUBLISHABLE_KEY` to its public key. To enable settlements, configure the server-only key described below. Browsing and bidding need only the public settings. Restart the server after changes.
3. Add your app origin to the auth redirect allowlist. Enable email confirmation and configure delivery according to the deployment. Sessions are held in memory. Reloading may require signing in again.
4. Sign in as a buyer. In **Playground**, set the field list, cap and penalty. Import cases as a JSON array. Seal the cases or export a private copy. Post the challenge after reviewing all public terms.
5. In a different account, open the listing and upload or write a specialist. The buyer can read its content, version and price. Competing bidders cannot read one another’s rules. Quotes use up to two decimal places in USD.
6. As buyer, open **Challenges → Mine**, choose the listing, load the original cases and compare. If the bid revision changes, reopen the listing and re-evaluate. Closing publishes buyer-reported totals and a winning ID where applicable. Archiving hides the listing from the public board.

A seller can also use the [JavaScript SDK](sdk/README.md). It takes a short-lived user session and sends only the selected submission fields. Keep secrets and credentials outside the repository.

## Pay a winning specialist

The buyer pays the winning quote once in native USDC on Solana. A $0.30 bid costs 0.30 USDC for the entire review. Free reviews and challenges without a winner skip payment. The exchange has no escrow, automatic collection or platform fee.

**Devnet is the default.** Mainnet uses real funds and requires explicit approval in the buyer’s wallet. The separate x402 seller supports individual rule decisions on devnet. The SDK requires a caller-supplied signer and approval for each purchase.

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

## Private models and storage

<img align="right" width="25%" src="docs/art/noli-me-delere.webp" alt="Black ink drawing of a white cassette labelled NOLI ME DELERE.">

### Orbio Incognito

Use **Playground → Orbio Incognito** to review the exact JSON, model and rates before sending a request. The [local runner](runner/README.md) and the selected model environment receive the approved input. Review free text for identifying details. Keep API keys off the hosted site.

Connect supports a paired session. You can also use the one-job link or file workflow. For one synthetic test, install the runner and run `node connect/probe.mjs`. The five-minute form binds to loopback, checks the quote twice and allows one submission. Use a temporary key and revoke it after testing. Paid jobs need an Orbio account with access to the chosen route. Provider charges can exceed the local review cap.

### Vault

The vault uses fresh ML-KEM-768 key establishment for each record, HKDF for key derivation and AES-256-GCM for encryption. Your passphrase protects the recovery seed.

Back up the encrypted vault and recovery key separately. Clearing browser data can erase the only local copy. See [SECURITY.md](SECURITY.md) for the trust boundaries and recovery limits.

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

- **Replay** tests check masking, request and result matching, cancellation, score comparisons and mobile layouts. Simulated provider responses keep the suite free of inference charges.
- **Engine and database** tests run the migrations on a disposable PostgreSQL database and check field selection, invalid rules, replay, tampering, recovery and the runner.
- **Browser** tests use synthetic users and check role permissions. They simulate the wallet, facilitator and chain response. They create no live accounts and submit no paid jobs.
- **Evaluator** tests use real key encapsulation, authenticated encryption and signatures with simulated hardware evidence. They cannot certify a production enclave.
- **Settlement** tests cover a recorded finalised devnet transfer, wallet signatures, database guards, duplicate sends, lost responses, failed transactions and network isolation. They never broadcast a transfer or debit an account.

For optional read-only checks against the configured exchange, public Meteora feed and model catalogue, run `SOURCE_ONLINE=1 npm run test:browser`. Set `NOLI_CHROME` to use an existing Chrome executable.

### Additional checks

- `npm run test:connected` uses a disposable PostgreSQL exchange with the repository migrations and real public feeds. It never needs a hosted database key.
- `npm run test:sdk` builds the standalone tarball, installs it in a fresh consumer and runs the synthetic 13-case example.
- `npm run test:ollama` needs local Ollama with cloud disabled and qwen2.5:0.5b installed. Set NOLI_OLLAMA_MODEL for another local model.
- `npm run test:devnet` reads a historical receipt, checks the live devnet quote and reconciles the same payment twice with disposable storage. It never requests a signature or submits a new payment.

## Project map

| Location | Responsibility |
| --- | --- |
| `src/ui` | React and TypeScript screens, editor, private review, account and vault controls |
| `src/styles`, `src/app.css` | Monochrome type system, controls, responsive layouts and reduced motion |
| `src/canvas`, `src/pixel` | Local interface scenes and pixel sprites |
| `src/engine`, `src/lib/robustness.mjs` | Portable rule interpreter, admission checks, scoring and replay |
| `src/vault` | Browser cryptography and recovery |
| `server`, `supabase` | Node delivery, database policies and write-time validation |
| `runner`, `sdk` | Private inference, exchange and agent clients |
| `connect` | Local pairing, imports, MCP, Phala worker and x402 seller |
| `tests`, `e2e` | Automated protocol, database and browser tests |
| [`docs/art`](docs/art) | Cassette artwork, animation and interface preview |

---

<p align="center"><strong>NOLI ME DELERE</strong> · <em>Do not erase me.</em> · <a href="LICENSE">MIT licence</a></p>
