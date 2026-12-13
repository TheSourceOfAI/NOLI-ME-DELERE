import { createExchange } from './exchange.mjs'
import { validateSpec } from '../src/engine/rules.js'
import { evaluateChallenge, reproduceReport } from '../src/engine/scoring.js'
import { verifyResult, buildRequest } from '../src/engine/protocol.js'
import { importRows } from '../connect/imports.mjs'
import { quote, infer, orbio } from '../connect/orbio.mjs'
import { attest, verifyProof } from '../connect/attest.mjs'
import { pools, pool, watch } from '../connect/solana.mjs'
import { paymentQuote, purchaseInference } from '../connect/payments.mjs'
import { check } from '../connect/common.mjs'

export function createSource({ env = {}, exchange, authorize = async () => false } = {}) {
  const client = () =>
    exchange ??
    createExchange({
      url: env.SUPABASE_URL,
      publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
      session: () => ({ userId: env.SOURCE_USER_ID, accessToken: env.SOURCE_SESSION_TOKEN }),
    })
  return Object.freeze({
    createChallenge: (terms) => client().createChallenge(terms),
    openChallenges: (options) => client().open(options),
    listBids: (id) => client().bids(id),
    submitSpecialist: (id, bid) => {
      check(validateSpec(bid?.spec).ok, 'Invalid specialist.')
      return client().submit(id, bid)
    },
    withdrawSpecialist: (id) => client().withdraw(id),
    importCases: (params) => importRows(params, env),
    listPools: () => pools(),
    getPool: (id) => pool(id),
    watchWallet: (address, onRow, onStop) => watch(address, env, onRow, onStop),
    prepareRequest: buildRequest,
    quoteInference: (request) => quote(request),
    requestInference: (request, signal) => infer(request, { env, signal, authorize, auth: orbio(env) }),
    verifyInference: verifyResult,
    compareResults: evaluateChallenge,
    verifyEvaluation: reproduceReport,
    attestEvaluation: (job) => attest(job, env),
    verifyReceipt: (proof) => verifyProof(proof, env),
    quotePurchase: () => paymentQuote(env),
    purchaseInference: (options) => purchaseInference({ ...options, env }),
  })
}
