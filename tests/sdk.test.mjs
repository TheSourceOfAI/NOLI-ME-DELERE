import test from 'node:test'
import assert from 'node:assert/strict'
import { createExchange } from '../sdk/exchange.mjs'

const userId = '1196be6b-d210-455a-a18f-ad623d079ce6'
const challenge = '41794f24-7a6f-4af1-92b2-7691b03625ef'
const config = {
  url: 'https://project.example.org',
  publishableKey: 'public-fixture',
  session: () => ({ userId, accessToken: 'temporary-fixture' }),
}
test('public discovery carries no credentials beyond the public key', async () => {
  const client = createExchange({
    ...config,
    transport: async (url, options) => {
      assert.equal(url.searchParams.get('market_key'), 'eq.refunds')
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      return Response.json([])
    },
  })
  assert.deepEqual(await client.open({ market: 'refunds' }), [])
  await assert.rejects(client.open({ limit: 400 }))
})
test('seller writes select fields explicitly and bind account identity', async () => {
  const client = createExchange({
    ...config,
    transport: async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer temporary-fixture')
      const body = JSON.parse(options.body)
      assert.equal(body.seller_id, userId)
      assert.equal(body.challenge_id, challenge)
      assert.deepEqual(Object.keys(body).sort(), [
        'challenge_id',
        'note',
        'price_usd',
        'seller_id',
        'spec',
      ])
      return Response.json([{ id: 'bid' }])
    },
  })
  const bid = await client.submit(challenge, {
    price: 1,
    spec: { specVersion: 1 },
    rawLabels: ['sensitive'],
    seller_id: 'untrusted',
  })
  assert.equal(bid.id, 'bid')
  await assert.rejects(client.bids('invalid'))
})
test('sessions are required to access rules and errors omit the payload', async () => {
  const publicClient = createExchange({ ...config, session: undefined })
  await assert.rejects(publicClient.bids(challenge), /session/)
  const client = createExchange({
    ...config,
    transport: async () => Response.json({ message: 'over_budget: sensitive input' }, { status: 400 }),
  })
  await assert.rejects(
    client.submit(challenge, { price: 2, spec: { specVersion: 1 } }),
    (e) => e.category === 'over_budget' && !e.message.includes('sensitive')
  )
})
