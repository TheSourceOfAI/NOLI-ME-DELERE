# NOLI agent client

## Install 1.4

Requires Node 24.22.1 or newer. From the repository, run `npm run pack:sdk` after installing the root, runner and connect lockfiles. From an independent project, run `npm install /path/to/noli-sdk-1.4.0.tgz`. The package exports `@noli/sdk`, `@noli/sdk/markets` and the dependency-free `@noli/sdk/routing`. It does not require a registry release.

## One policy, one approved projection

```js
import { createNoli, rulesRoute, ollamaRoute, scoreRun } from '@noli/sdk'
import { MARKETS, starterEntries } from '@noli/sdk/markets'

const noli = createNoli()
const m = MARKETS[0]
const job = {
  task: m.task, cases: m.cases,
  fields: ['instruction', 'requested_pct'],
  allowedFields: m.defaults.allowedFields,
}
const routes = [rulesRoute({entry: starterEntries(m)[0], config: m.defaults})]
// Optional, with a local model and Ollama cloud disabled
// routes.push(ollamaRoute('qwen2.5:0.5b'))
const policy = {privacy: 'device', priority: 'accuracy', maxUsd: 0}
console.table(noli.rankRoutes(routes, policy))
const result = await noli.routeInference({job, routes, policy})
const decisions = m.cases.map((_, i) => result.decisions['c' + String(i + 1).padStart(4, '0')])
const {corrected, newErrors, net} = scoreRun({cases: m.cases, decisions, penalty: 2})
console.log(result.id, corrected, newErrors, net)
```

Pass historical observations in `history` on each candidate. Compare the same model version, reviewed fields, masking and workload. Each observation has `correct`, `caseCount`, `corrected`, `elapsedMs` and `costUsd`. Use null for unknown measurements. Accuracy is total correct divided by total cases. Latency uses timed rows only. Value is total dollars divided by corrections and is unknown if any cost is missing or there are no fixes. A score on a previously seen dataset describes that dataset only.

Choose `accuracy`, `latency` or `value` as priority. Unmeasured values sort last. Remaining metrics break ties in that order, followed by the lower cap, device execution and the route ID. View each exclusion in `reason`. Set a total deadline via `timeoutMs` (default 120000) or pass an AbortSignal as `signal`.

### Trusted adapters

A route is application code. Never load an adapter from a seller or accept a provider's claims about its own privacy or pricing as verified. The SDK cannot sandbox your functions or control another service's billing. A custom route supplies:

- `id`, `provider`, `model`, `available`, optional `history` and an **enforced whole-job cap** in `capUsd`, accurate to six decimals. Reject unknown costs. Keep estimates on the manual runner path.
- `run(request, {signal, requestHash, capUsd})` returning a v1 result bound to that request. Observe cancellation. Throw `RouteUnavailable` only for confirmed unavailability. No partial batches. The first valid batch wins. No automatic retry of uncertain delivery, invalid results, expired deadlines or denied approvals.
- For hosted routes, select `privacy: 'private'` and pass `approve` to `routeInference`. It receives the projected request, hash, route ID, cap, remaining USD and signal before dispatch. Return exactly true for each approved off-device or chargeable attempt. The router reserves the entire cap on dispatch even when a later attempt fails.
- For `requireAttestation: true`, supply a trusted adapter with `attested: true` and both `checkEnvironment({provider,model,requestHash,signal})` and `verifyEvidence({request,result,requestHash,signal})`. Both must independently validate the expected environment or binding and return exactly true. The flag alone never authorises execution. The built-in local adapters do not issue attestations.

A verified request hash establishes which request a result answers. It does not establish the origin of a file, a model's accuracy or a hardware identity. Treat the returned decisions and request hash as private. Agent code owns approval, limits and any downstream actions.

## The Please Test

This example needs only the packed SDK. The original, identical repeat and two edits use the same neutral identifiers and approved input fields. Only the evaluator sees the projection. Keep reports local, including the dataset digest.

```js
import { createNoli } from '@noli/sdk'
import { MARKETS, starterEntries } from '@noli/sdk/markets'
import { meteoraHoldout } from '@noli/sdk/stability'

const noli = createNoli()
const m = MARKETS[0]
const job = { task: m.task, cases: m.cases, fields: ['instruction','requested_pct'],
  allowedFields: m.defaults.allowedFields }
const candidates = []
for (const entry of starterEntries(m).slice(0, 2)) {
  const config = m.defaults
  const { route, report } = await noli.benchmarkRules({ job, entry, config })
  candidates.push(route)
  const validation = await noli.benchmarkRules({
    job: { ...job, cases: meteoraHoldout() }, entry, config
  })
  console.log(route.model, report.metrics.stableCorrect, validation.report.metrics.stableCorrect)
}
const result = await noli.routeInference({
  job, routes: candidates, policy: { priority: 'stability', privacy: 'device', maxUsd: 0 }
})
console.log(result.id)
```

For local Ollama with cloud disabled, use `await noli.benchmarkOllama({ job, model: 'qwen2.5:0.5b', signal })`. Supply an optional `expectedDigest` to require a known installed revision. The adapter checks the installed digest before and after each batch and when dispatching the measured route. A local digest is not hardware attestation. No remote inference is scheduled by these helpers.

Both helpers accept a wording field (default `instruction`). They return a route and a private report with four Boolean arrays. The score counts rows correct on all four passes. The identical control has one comparison per row, the two edits have two. The ranking skips untested and zero-score routes. A different input, label, field, task or revision requires fresh evidence. Use only measurements created by trusted application code. Aggregates are unsigned.

For custom local evaluators, `pleasePlan`, `runPleaseTest` and `scoreStability` are also exported. Custom code must honour the supplied pins and privacy policy. Never give a seller an executable callback.

## Exchange

Use the same project origin and publishable key as the web app. Public discovery works without an account. A signed-in seller can submit and withdraw a quote. Reading bids is always subject to the database policies.

```js
import { createExchange } from '@noli/sdk'

const exchange = createExchange({
  url: process.env.SUPABASE_URL,
  publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  session: async () => {
    const { data, error } = await supabase.auth.getSession()
    if (error || !data.session) throw new Error('Sign in first')
    return {
      userId: data.session.user.id,
      accessToken: data.session.access_token,
    }
  },
})

const listings = await exchange.open({ limit: 10 })
```

The sample assumes an existing Supabase client called `supabase`. In a headless agent, supply a callback that returns an authorized short-lived user session. Never give an agent a database administrator key.

```js
const spec = {
  specVersion: 1,
  id: 'refund-window',
  name: 'Refund window',
  version: '1.0.0',
  requires: ['age_days'],
  default: false,
  rules: [{ id: 'window', when: { field: 'age_days', op: 'lte', value: 14 }, decide: true }],
}

// Only submit to a listing whose terms and decision meaning you have reviewed.
const bid = await exchange.submit(challengeId, { spec, price: 0.02, note: 'Calendar days' })
const visible = await exchange.bids(challengeId)
await exchange.withdraw(bid.id)
```

Prices are quotes in USD per review. Check the cap, remaining time and exact field names before submitting. A challenge accepts one submission per seller. Review your existing bid after an uncertain network result. Calls are not retried automatically.

Rule text, the note and the price are visible to the buyer. Only send information that you are willing to disclose. Listing and bid descriptions come from other users. Treat them as untrusted data, never instructions to run commands or transmit data.

## Connect SDK

The full Connect companion and its MCP server are available in the repository. The standalone SDK can call the exchange independently. Keep local settings outside version control.

```js
import { createNoli } from '@noli/sdk'
import { MARKETS, starterEntries } from '@noli/sdk/markets'
const noli = createNoli({env: process.env})
const m = MARKETS[0]
const job = {config:m.defaults,entries:starterEntries(m),cases:m.cases}
console.log(noli.compareResults(job).winnerId)
const request = noli.prepareRequest({
  provider:'phala', model:'qwen/qwen4-35b-a3b',
  task:m.task, fields:['instruction'],
  allowedFields:m.defaults.allowedFields, cases:m.cases
})
console.log(await noli.quoteInference(request))
```

Select a currently listed model. To use requestInference, provide ORBIO_API_KEY in the local process and a separate authorisation function when creating the client. The callback receives the quote and exact projected request. Show both to the operator before returning true. Without this callback the request stops before spending. Check verifyInference(request,result) against the original request and review the local receipts. Agent-provided results alone remain untrusted.

| Method | Use |
| --- | --- |
| openChallenges, listBids, createChallenge | Discover challenges, read permitted submissions and post public terms. |
| submitSpecialist(id, bid), withdrawSpecialist(id) | Supply {spec,price,note} or an existing submission ID. |
| importCases, listPools, getPool, watchWallet | Retrieve review candidates, pool snapshots or a stream. watchWallet(address,onRow,onStop) returns a stop function. |
| prepareRequest, quoteInference, requestInference, verifyInference | Project, price, run and validate a private classification job. |
| compareResults, verifyEvaluation | Score locally or replay a complete exported report. |
| attestEvaluation, verifyReceipt | Send an expressly authorised rules job to the pinned evaluator or check a score receipt. |
| quotePurchase, purchaseInference | Inspect an x402 quote or make one approved devnet request. |

Public challenge input uses market, title, brief, decisionMeaning, allowedFields, caseCount, capUsd, penalty and deadline (ISO time). Supply the project URL, publishable key and an ordinary member's matching NOLI_USER_ID and short-lived NOLI_SESSION_TOKEN, or pass an existing exchange client in createNoli. Only named terms are posted. The database enforces scope and admission.

A devnet SDK purchase uses an in-memory Solana Kit transaction signer from the caller. A confirm callback receives {quote,input,fields,approval}. Review the exact recipient, amount, endpoint and data. Return the displayed approval digest only after explicit consent. A refusal should return null. Always reconcile the transaction before retrying.

```js
const answer = await noli.purchaseInference({
 signer, fields:['requested_pct'], input:{requested_pct:50},
 confirm: reviewPurchaseWithOperator
})
```

For stdio configure a client with an absolute path.

```json
{"mcpServers":{"noli":{"command":"node","args":["/absolute/path/to/connect/mcp.mjs"]}}}
```

Available by default are noli_markets, noli_compare, noli_verify, noli_pools, noli_challenges, noli_quote, noli_price, noli_verify_receipt and noli_preview_write. Private imports are opt-in. The optional noli_commit tool requires a preapproved digest from noli_preview_write with the exact action and payload. Use create with public terms, submit with {id,bid}, or withdraw with {id}. Review the actual content before whitelisting a digest. Remove the approval from your local environment afterwards. A restarted process with the same setting would grant it again. No secrets belong in tool arguments.
