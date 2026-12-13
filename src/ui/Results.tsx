import { useState } from 'react'
import { type Report } from '../engine/scoring.js'
import { analyzeWinner, frontier } from '../lib/robustness.mjs'
import { download, message, money, useDesk } from '../models'
import { Panel, Sprite } from './parts'
import { CloseChallenge } from './Exchange'

export function Results({ report }: { report: Report }) {
  const { desk, notify, save } = useDesk()
  const { result: r } = report
  const [current, select] = useState(r.winnerId ?? r.ranking[0] ?? r.entries[0]?.id)
  const [limit, setLimit] = useState(20)
  const pick = r.entries.find((e) => e.id === current)
  const win = r.entries.find((e) => e.id === r.winnerId)
  const stats = pick?.perCase.length
    ? analyzeWinner(
        pick.perCase.map((p) => (p.outcome === 'fix' ? 1 : p.outcome === 'regression' ? -1 : 0)),
        r.config.regressionPenalty
      )
    : null
  const best = frontier(
    r.entries
      .filter((e) => e.status === 'scored' && e.priceUsd !== null)
      .map((e) => ({ id: e.id, price: e.priceUsd, score: e.score, fields: e.fieldsDeclared }))
  )
  const order = [...r.ranking, ...r.entries.filter((e) => e.status === 'excluded').map((e) => e.id)]
  return (
    <section id="results" className="results stack">
      <div className="row-between">
        <div>
          <div className="label kicker">Local result / {r.caseCount} cases</div>
          <h2 className="h2">
            {win
              ? win.label + ' wins'
              : r.verdict === 'no_eligible_entries'
                ? 'No eligible specialists'
                : 'No improvement'}
          </h2>
        </div>
        <div className="row">
          <button
            className="btn btn-ink"
            onClick={() => save('run', report.market.title, report).catch((e) => notify(message(e)))}
          >
            <Sprite name="lock" /> Save to vault
          </button>
          <button
            className="btn"
            onClick={() => {
              if (
                confirm(
                  'The report contains readable private cases, answers and rule sets. Download it to this device?'
                )
              )
                download('source-report.json', report)
            }}
          >
            Download report
          </button>
        </div>
      </div>
      <p>
        Original agent · {r.baseline.correct} correct, {r.baseline.errors} errors. A specialist must
        score above zero to win.
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Specialist</th>
              <th>Fixes</th>
              <th>New errors</th>
              <th>Fields</th>
              <th>Quote</th>
              <th>Score</th>
            </tr>
          </thead>
          <tbody>
            {order.map((id) => {
              const e = r.entries.find((x) => x.id === id)!
              return (
                <tr key={id} data-selected={id === current}>
                  <td>
                    <button
                      className="textbtn"
                      onClick={() => {
                        select(id)
                        setLimit(20)
                      }}
                    >
                      {id === r.winnerId ? '★ ' : ''}
                      {e.label}
                    </button>
                    {e.kind === 'decisions' && <small> · Imported</small>}
                  </td>
                  {e.status === 'excluded' ? (
                    <td colSpan={5}>Excluded · {e.exclusions.map((x) => x.detail).join(' · ')}</td>
                  ) : (
                    <>
                      <td>{e.fixes}</td>
                      <td>{e.regressions}</td>
                      <td>{e.fieldsDeclared.length}</td>
                      <td>{money(e.priceUsd)}</td>
                      <td>
                        <b>{e.score}</b>
                      </td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="small">
        Select a specialist to inspect its decisions. Ties favour fewer new errors, then lower price,
        fewer fields and finally the entry ID.
      </p>
      {pick && stats && (
        <Panel
          title={pick.label}
          action={
            <span className="label">
              {best.includes(pick.id)
                ? 'Competitive terms'
                : pick.kind === 'decisions'
                  ? 'User supplied'
                  : 'Alternative'}
            </span>
          }
        >
          <div className="pair">
            <div>
              <h3 className="h3">Would it hold up?</h3>
              <p>
                {stats.stable === null
                  ? 'More than one case is needed.'
                  : 'The specialist still beats your agent in ' +
                    stats.stable +
                    ' of ' +
                    stats.n +
                    ' checks when one case is left out at a time.'}
              </p>
            </div>
            <div>
              <h3 className="h3">Cost of a mistake</h3>
              <p>
                {stats.breakEven === null
                  ? 'No new errors on these cases.'
                  : 'At a penalty of ' +
                    stats.breakEven.toFixed(2) +
                    ' per new error, this score reaches zero.'}
              </p>
            </div>
          </div>
          <p className="small">
            Declared fields · {pick.fieldsDeclared.join(', ') || 'None'}
            {best.includes(pick.id) &&
              '. No other quote improves the price, score or permissions without giving something up.'}
          </p>
          <details className="case">
            <summary>Case evidence · {r.caseCount} decisions</summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Case</th>
                    <th>Agent</th>
                    <th>Specialist</th>
                    <th>Answer</th>
                    <th>Change</th>
                    <th>Rule</th>
                  </tr>
                </thead>
                <tbody>
                  {pick.perCase.slice(0, limit).map((c, i) => (
                    <tr key={c.caseId}>
                      <td>{c.caseId}</td>
                      <td>{String(c.baseline)}</td>
                      <td>{String(c.decision)}</td>
                      <td>{String(report.cases[i].label)}</td>
                      <td>{c.outcome.replace('_', ' ')}</td>
                      <td>{c.ruleId ?? (pick.kind === 'decisions' ? 'Imported' : 'Default')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pick.perCase.length > limit && (
              <button className="btn btn-sm" onClick={() => setLimit(limit + 50)}>
                More cases
              </button>
            )}
          </details>
        </Panel>
      )}
      {desk.challenge && <CloseChallenge challenge={desk.challenge} report={report} />}
      <details className="case">
        <summary>Reproducibility · {r.engineVersion}</summary>
        <p>Input SHA-256 · {report.inputsDigest}</p>
        <p>Result SHA-256 · {report.resultDigest}</p>
        <p>{report.notice}</p>
      </details>
    </section>
  )
}
