// Sensitivity of a head-to-head result to one omitted held-out case.
// Each outcome is +1 for a repair, -1 for a newly introduced error or 0 otherwise.
// No inputs, expected labels or notes are needed here.
export function analyzeWinner(outcomes, penalty) {
  if (!Array.isArray(outcomes) || !outcomes.length || !Number.isFinite(penalty) || penalty < 0)
    throw new TypeError('Expected non-empty decisions and a finite non-negative penalty.')
  const n = outcomes.length
  let fixes = 0,
    regressions = 0
  for (const x of outcomes) {
    if (x === 1) fixes++
    else if (x === -1) regressions++
    else if (x !== 0) throw new TypeError('Expected changes encoded as -1, 0 or 1.')
  }
  const net = fixes - penalty * regressions
  // Removing an improved case always gives the worst remaining net value.
  const worst = n <= 1 ? null : net - (fixes > 0 ? 1 : fixes === 0 && regressions === n ? -penalty : 0)
  const stable =
    n <= 1 ? null : outcomes.reduce((n, x) => n + Number(net - (x === -1 ? -penalty : x) > 0), 0)
  return {
    n,
    fixes,
    regressions,
    net,
    stable,
    worst,
    rawDelta: (fixes - regressions) / n,
    breakEven: regressions > 0 ? fixes / regressions : null,
  }
}

// Determine non-dominated terms. A contender with different fields is incomparable,
// even when the two providers ask for the same NUMBER of fields.
export function frontier(entries) {
  const prepared = entries.map((item) => ({ ...item, allowed: new Set(item.fields) }))
  return prepared
    .filter(
      (a) =>
        !prepared.some((b) => {
          if (a === b || b.score < a.score || b.price > a.price || b.allowed.size > a.allowed.size)
            return false
          for (const name of b.allowed) if (!a.allowed.has(name)) return false
          return b.score > a.score || b.price < a.price || b.allowed.size < a.allowed.size
        })
    )
    .map((item) => item.id)
}
