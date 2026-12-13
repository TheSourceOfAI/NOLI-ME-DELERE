import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeWinner, frontier } from '../src/lib/robustness.mjs'
test('a single repair vanishes when that case is removed', () => {
  const { n, stable, worst, breakEven } = analyzeWinner([0, 1, 0], 2)
  assert.deepEqual({ n, stable, worst, breakEven }, { n: 3, stable: 2, worst: 0, breakEven: null })
})
test('penalty threshold, accuracy change and leave-one-out remain distinct', () => {
  const r = analyzeWinner([1, 1, 1, 0, -1], 2)
  assert.equal(r.stable, 2)
  assert.equal(r.net, 1)
  assert.equal(r.breakEven, 3)
  assert.equal(r.rawDelta, 0.4)
  assert.equal(analyzeWinner([-1], 1).stable, null)
  assert.equal(analyzeWinner([-1, -1], 2).worst, -2)
  assert.throws(() => analyzeWinner([2, 0], 1))
})
test('a lower field count does not imply a smaller disclosure', () => {
  const set = [
    { id: 'winner', price: 1, fields: ['size', 'type'], score: 4 },
    { id: 'few', price: 1, fields: ['size'], score: 4 },
    { id: 'diff', price: 1, fields: ['type', 'status'], score: 4 },
    { id: 'expensive', price: 3, fields: ['size', 'type'], score: 5 },
    { id: 'weak', price: 2, fields: ['size', 'type'], score: 1 },
  ]
  assert.deepEqual(frontier(set), ['few', 'diff', 'expensive'])
})
