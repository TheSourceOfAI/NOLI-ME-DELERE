import { useDesk, download as downloadText, message as errorText } from '../models'
import { fileStamp, type ReviewDraft } from './review'
import { HUNT_KEY } from '../engine/hunt.js'
import { useMemo, useState } from 'react'
import { Sprite } from './parts'
import { regressionSet, type Counterexample } from '../engine/adversary.js'
import { huntSet, huntTerms, type HuntSet } from '../engine/hunt.js'
import type { ChallengeConfig, Entry, LabelledCase } from '../engine/scoring.js'

/**
 * Failure hunt: a separate detector competition built from confirmed misses and the buyer's
 * correctly handled cases. The private set stays in this tab, the vault or a file the buyer
 * asks for; only field names and counts are staged for the new-challenge form.
 */
export function HuntTool({
  entry,
  config,
  confirmed,
  controls,
  name,
  offerChallengeDraft,
}: {
  offerChallengeDraft: (draft: ReviewDraft) => void
  entry: Entry
  config: ChallengeConfig
  confirmed: Counterexample[]
  /** The buyer's loaded cases, or the example's own sample cases. */
  controls: LabelledCase[]
  name: string
}) {
  const { notify: say, save } = useDesk()
  const [open, setOpen] = useState(false)
  const [askPlain, setAskPlain] = useState(false)
  const [kept, setKept] = useState<HuntSet | null>(null)
  // built only while the section is open, from what is confirmed right now
  const built = useMemo((): { hunt: HuntSet } | { error: string } | null => {
    if (!open) return null
    if (controls.length === 0)
      return {
        error:
          'Load the cases this rule set handles correctly first. A hunt needs controls as well as misses.',
      }
    const set = regressionSet(confirmed)
    if (!set.ok) return { error: set.error }
    try {
      return { hunt: huntSet({ target: entry, config, controls, confirmed: set.cases }) }
    } catch (error) {
      const text = error instanceof Error ? error.message : 'The hunt could not be built.'
      // seen through the fields this rule set reads, two cases can look identical
      return {
        error: text.startsWith('The same visible input')
          ? `${text} Through the fields this rule set reads, a confirmed miss and a correct case look identical, so no detector could tell them apart.`
          : text,
      }
    }
  }, [open, entry, config, controls, confirmed])
  const hunt = built && 'hunt' in built ? built.hunt : null
  const penalty = hunt ? Math.min(100, Math.max(hunt.minPenalty, config.regressionPenalty)) : 0

  return (
    <details className="adv-more" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Create a failure hunt · find failures for a reward</summary>
      {open && (
        <div className="stack adv-more-body" style={{ ['--gap' as string]: '10px' }}>
          <p className="small">
            A separate competition from the correction challenge above. Sellers do not say what the
            decision should be. Their rule sets predict where this rule set is{' '}
            <span className="strong">wrong</span>: true flags an input as a miss, false passes it.
          </p>
          {built && 'error' in built && (
            <p className="error-line" role="alert">
              {built.error}
            </p>
          )}
          {hunt && (
            <>
              <dl className="kv" aria-label="Failure hunt set">
                <dt>Confirmed misses</dt>
                <dd>{hunt.bad}</dd>
                <dt>Correct controls</dt>
                <dd>{hunt.good}</dd>
                <dt>Detectors may read</dt>
                <dd>{hunt.fields.join(', ')}</dd>
                <dt>False alarm cost</dt>
                <dd>
                  {penalty} per control flagged · minimum {hunt.minPenalty}
                </dd>
              </dl>
              <p className="small">
                <span className="strong">How it scores.</span> The baseline passes every input. Each
                miss a detector flags scores +1. Each control it flags is a false alarm and costs the
                penalty. Flagging all {hunt.bad + hunt.good} inputs scores {hunt.bad} minus {hunt.good}{' '}
                × {penalty} = {hunt.bad - hunt.good * penalty}, so it loses. Controls this rule set gets
                wrong that you have not reviewed are left out. Cases are ordered by their input and
                renamed audit-1, audit-2 and so on, so neither the name nor the position tells a miss
                from a control.
              </p>
              <div className="adv-note">
                <Sprite name="lock" size={24} />
                <div className="stack small" style={{ ['--gap' as string]: '6px' }}>
                  <p>
                    <span className="strong">Keep the private set.</span> These {hunt.cases.length}{' '}
                    cases with their answers exist only in this tab. To score bids you load them in the
                    new listing via Load cases, or open the vault record and choose Review Playground
                    cases. Without them the hunt cannot be scored.
                  </p>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-sm btn-ink"
                      onClick={async () => {
                        try {
                          await save(
                            'cases',
                            `${name} · failure hunt set · ${hunt.cases.length} cases`,
                            {
                              marketId: HUNT_KEY,
                              cases: hunt.cases,
                              config: {
                                allowedFields: hunt.fields,
                                maxPriceUsd: config.maxPriceUsd,
                                regressionPenalty: penalty,
                              },
                            }
                          )
                          setKept(hunt)
                        } catch (error) {
                          say(errorText(error))
                        }
                      }}
                    >
                      Seal hunt set in vault
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-expanded={askPlain}
                      onClick={() => setAskPlain((v) => !v)}
                    >
                      Export private JSON…
                    </button>
                    {kept === hunt && <span className="tag tag-ink">Kept</span>}
                  </div>
                  {askPlain && (
                    <>
                      <p>
                        <span className="strong">Unencrypted file.</span> It holds the inputs and which
                        ones are misses, in the clear. Anyone who gets it can win the hunt without
                        finding anything. Never send it to a seller.
                      </p>
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            downloadText(
                              `source-failure-hunt-private-${fileStamp()}.json`,
                              JSON.stringify(hunt.cases, null, 2)
                            )
                            setKept(hunt)
                            setAskPlain(false)
                          }}
                        >
                          Export in the clear
                        </button>
                        <button type="button" className="link small" onClick={() => setAskPlain(false)}>
                          cancel
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    offerChallengeDraft(
                      huntTerms({
                        fields: hunt.fields,
                        misses: hunt.bad,
                        controls: hunt.good,
                        minPenalty: hunt.minPenalty,
                        maxPriceUsd: config.maxPriceUsd,
                        regressionPenalty: config.regressionPenalty,
                      })
                    )
                  }
                >
                  Review public terms for a failure hunt
                </button>
                {kept !== hunt && <span className="small strong">The set is not kept yet.</span>}
              </div>
              <p className="small">
                That opens the new-challenge form with a neutral title and brief, the field names, the
                counts, the cap and the penalty. No input, answer, rule or name goes with it. Nothing is
                posted or signed for you, and the challenge you are looking at does not change. A reward
                is the winning bid's price, paid through the usual approval and optional USDC step. It
                is not escrow and it is not a promise to pay.
              </p>
            </>
          )}
        </div>
      )}
    </details>
  )
}
