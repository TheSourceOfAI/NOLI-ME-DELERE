# SOURCE Connect

Connect a browser to services on a computer you control. No credentials go in the site or the pairing box. The paired page can read data from enabled services for 30 minutes. Use only a trusted deployment. Stop the process to invalidate the code.

## First run

With Node 24 installed, open the folder containing `connect/`, `runner/` and `src/`. Install from the two lockfiles once.

```sh
npm ci --prefix runner
npm ci --prefix connect
node connect/start.mjs http://127.0.0.1:4173
```

For a hosted build, replace the URL with the exact origin shown under **Playground → Connect**, including scheme and port. Open the same page and pair with the temporary terminal code. If prompted, allow that page to access loopback. The listener binds only to IPv4 loopback on port 4767. The browser can block this connection. The command line and the file-based model workflow are alternatives.

Start with **Meteora → Read live pools** or choose the code review market, select GitHub and preview a public pull request. Neither needs a key. A filled status square reports configuration, not a successful provider request. Review every field, select candidates and set the agent decision and correct answer before replacing current cases. Save existing cases in the encrypted vault first if you need them again. Compare, inspect the evidence and seal the new cases.

For any additional service, copy `connect/.env.example` to `connect/.env.local`, restrict it to your user and set only the values needed. Restart Connect after changes. Environment variables take precedence. Do not use a shared server. A session can read information from multiple sources. Use separate processes and credentials for different projects.

## One-call private inference check

After installing the two lockfiles, run `node connect/probe.mjs` on your own computer. Open the temporary 127.0.0.1 URL printed in the terminal. Verify the estimate, the synthetic record and the route. Use a short-lived, limited Orbio API key in that form only. Do not send it to the site or paste it into a message. The form expires in five minutes and accepts one approval. It checks the quote again, sends at most one generation request through the Incognito SDK and displays a redacted receipt fingerprint. No secret or receipt is written to disk by the probe. Close the tab and revoke the test key afterwards. If interrupted, check provider billing before starting another test.

The paired catalogue operation reads public Orbio model metadata only. The companion checks current prices again for every private request.

## Data sources

| Provider | Local setup and behaviour |
| --- | --- |
| [Orbio](https://www.orbio.so/developers/docs) | Register a public client with the exact callback `http://localhost:4767/orbio/callback` and set ORBIO_CLIENT_ID. Choose Prepare sign-in, follow the link and refresh status. PKCE requests balance and inference. Tokens stay in RAM. Alternatively set a local ORBIO_API_KEY. In Orbio Incognito review the exact request, then confirm the hash in the terminal with RUN. The price is an estimate. Receipts go under ~/.source/receipts by default. If interrupted reconcile the account before retrying. Disconnecting the panel clears its state. Revoke the grant in Orbio to end access. |
| [Langfuse](https://langfuse.com/docs/api-and-data-platform/features/public-api) | Configure the project host and public and secret keys. Enter one trace ID. Observations v2 needs structured input with the selected market’s field names and boolean output or a decision property. Scores v3 uses an observation-level BOOLEAN named source_expected by default, holding the actual expected decision. A correctness flag has different semantics. Missing and conflicting labels stay blank. The reader limits each query to 400 items. |
| [GitHub](https://docs.github.com/en/rest/checks/runs) | GITHUB_READ_TOKEN is optional for public repositories. Grant read access to Pull Requests and Checks for private repos. Uses the PR title, change size, first 100 file names and latest check runs. Patches and comments never enter the draft. A failed check does not establish a regression. For posting, set GITHUB_CHECKS_REPO and a separate short-lived GitHub App installation token with Checks write in GITHUB_CHECKS_TOKEN. Run the check command below to review and confirm a neutral aggregate on a specific commit. No posting occurs on import. |
| [Zendesk](https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_audits/) | Configure the subdomain only, agent email and narrowly scoped API token. Set ZENDESK_FIELDS to JSON mapping SOURCE field names to numeric custom field IDs. Example `{"reason":1001,"days_since_purchase":1002,"baseline":1003,"label":1004}`. Map decisions only to explicit true / false fields. Use only inputs known before the decision. The reader uses the ticket and one audit page. Bodies, comments and identities are excluded. |
| [Helius](https://www.helius.dev/docs/parsed-streams) | Set HELIUS_API_KEY. Supply a public address for a 50-transaction finalized history window. The separate watch command uses Parsed Streams at confirmed commitment. The service may charge credits. It deduplicates recent notifications, stops on disconnect and never signs transactions. Backfill after a gap. Confirm that the address participated in the intended role. |
| [Meteora DLMM](https://dlmm.datapi.meteora.ag/swagger-ui/) | Public pool snapshots include address, pair, bin step and price. Chain activity recognises fee claims, liquidity removals and rebalances. These actions cannot establish what the operator intended. Supply instruction, original decision and independent expected answer. |

Text scrubbing is best effort. Fields and text can contain private information. Inspect them before reuse. Draft context, audit references and provider IDs stay out of the resulting inputs. The vault is available in the browser for records you explicitly seal. Plain JSON exports, terminal history, saved receipts and MCP client logs are separate.

## Commands

Run from the same root. Output from import and watch can include private records. Use a protected directory. An import parameter file can contain `{"provider":"github","marketId":"code-regression-review","repo":"MeteoraAg/dlmm-sdk","pr":330}`. Other provider and argument pairs are langfuse and traceId, helius and wallet, zendesk and ticket. The valid markets are meteora-lp-intent, code-regression-review and refund-exceptions.

```sh
node connect/cli.mjs pools
node connect/cli.mjs watch PUBLIC_ADDRESS
node connect/cli.mjs import private/params.json
node connect/cli.mjs check private/report.json OWNER/REPO COMMIT_SHA
node connect/cli.mjs attest private/job.json private/receipt.json
node connect/cli.mjs verify private/receipt.json
node connect/cli.mjs price
node --test connect/tests/*.test.mjs
```

## Phala evaluator

This is an optional separate service. Use a confidential VM with Intel TDX and the dstack v0 guest quote API. Build the supplied Dockerfile from the source root, for example `docker build -f connect/worker.Dockerfile -t source-evaluator .`. The container expects access to /var/run/dstack.sock as the node user. Grant the minimum required socket permission. Run a single instance behind an HTTPS endpoint with request limits. Sessions are in memory and expire in two minutes. Pin the reviewed image by digest in deployment. Do not expose the socket, mount host secrets or enable debugging. The worker needs no provider keys.

Set PHALA_WORKER_URL to its origin. Obtain the expected measurements from an independently reviewed release and trusted deployment configuration under the [Phala attestation process](https://docs.phala.com/phala-cloud/attestation/overview). Pin five comma-separated hex values in PHALA_TDX_PINS, each 96 characters, in order MRTD, RTMR0, RTMR1, RTMR2, RTMR3. Never copy unverified measurements from the endpoint. A new image or deployment can change them.

The companion verifies the Intel quote with DCAP, requires current TCB status, rejects debug mode and checks all pins plus a nonce and two session keys bound into report data. The collateral service can see attestation metadata. After approval it encrypts the job to the worker with ML-KEM-768, HKDF and AES-256-GCM. The approved worker sees projected inputs, correct labels, original decisions and owned rule specs. It returns signed totals. The client checks the signature and compares a local replay. A receipt contains the signed result, salted job digest and attestation, with no cases. Offline files can be checked against current collateral using the verify command. That establishes a signed computation, not label quality, historical freshness or independence. Ed25519 and the platform attestation are classical signatures. No claims of end-to-end quantum resistance.

## x402 on Solana devnet

The seller is separate from the challenge board. It runs one explicitly selected rules file per request. It does not implement escrow or pay a winning bid. For the seller, set X402_PAY_TO to your devnet recipient, X402_PRICE_UNITS to the exact micro-USDC charge (1000 means 0.001), X402_SPEC_FILE to a rule spec JSON file and X402_FACILITATOR to a trusted HTTPS facilitator supporting Solana devnet exact v2. Run `node connect/seller.mjs`. It binds to 127.0.0.1:4788. Use HTTPS and suitable access controls for external deployments.

For a buyer set X402_SELLER_URL to `http://127.0.0.1:4788/v1/decision` or the trusted HTTPS endpoint, pin X402_PAY_TO and set X402_MAX_UNITS (maximum 1000000). X402_DEVNET_RPC optionally overrides the default RPC. The browser and MCP only fetch prices. SDK purchases require an external signer and an explicit matching digest per request. Only send approved public or synthetic inputs to a seller. This flow sends input to the seller over HTTP(S) and is separate from the encrypted Orbio and Phala channels. A seller receipt is not independent on-chain confirmation. Check the transaction separately before retrying.

## Agent access

Use `node connect/mcp.mjs` over stdio. Supply absolute paths in the client. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY for exchange discovery. Never pass a service role. The SDK guide explains the optional user session. The MCP host sees its tool inputs and outputs. Imports require SOURCE_MCP_IMPORTS=yes. Writes require the operator to approve one exact SHA-256 in the local environment before starting a fresh server. The server supplies no payment signer and cannot publish GitHub checks.
