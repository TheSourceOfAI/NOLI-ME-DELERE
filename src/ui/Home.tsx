import { useState } from 'react'
import { TapeDeck } from '../components/tape/TapeDeck'
import { CATEGORIES, MARKETS } from '../engine/markets.js'
import { useDesk, fresh, money } from '../models'
import { Sprite } from './parts'

export function Home() {
  const { go, setDesk } = useDesk()
  const [filter, setFilter] = useState('all')
  function start(m = MARKETS[0]) {
    setDesk(fresh(m))
    go('playground')
  }
  return (
    <>
      <section className="hero">
        <div className="story">
          <div className="eyebrow">
            <span className="bullet" /> Private inference market · 1.4
          </div>
          <h1 className="display">
            Replay what <br />
            your agent
            <br />
            missed<span>.</span>
          </h1>
          <p>
            Test competing specialists on private cases. See what they fix, what they break and what
            they need to see.
          </p>
          <div className="row hero-actions">
            <button className="btn btn-ink btn-lg" onClick={() => start()}>
              Run a challenge <span>↗</span>
            </button>
            <button className="btn btn-lg" onClick={() => go('playground/replay')}>
              <Sprite name="tape" size={19} /> Try Replay
            </button>
            <button className="btn btn-lg" onClick={() => go('playground/adversary')}>
              <Sprite name="mirror" size={17} /> Try Adversary
            </button>
            <button
              className="btn btn-lg"
              onClick={() =>
                document.getElementById('list')?.scrollIntoView({
                  behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
                    ? 'instant'
                    : 'smooth',
                })
              }
            >
              Browse markets ↓
            </button>
          </div>
        </div>
        <TapeDeck />
      </section>
      <section id="list">
        <div className="divider">
          <span className="label">01</span>
          <div className="ticks" />
        </div>
        <div className="row-between marketsHead">
          <div>
            <h2 className="h2">Starter markets</h2>
            <p className="small">Example cases · Run locally without an account</p>
          </div>
          <div className="row filters">
            {CATEGORIES.map((c) => (
              <button
                className="chip"
                key={c.id}
                aria-pressed={c.id === filter}
                onClick={() => setFilter(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>
        <div className="list-header market-cols label">
          <span>Market</span>
          <span>Cases</span>
          <span>Specialists</span>
          <span>Review cap</span>
          <span>Open</span>
        </div>
        {MARKETS.filter((m) => filter === 'all' || m.category === filter).map((m) => (
          <button key={m.id} className="market-cols market-link" onClick={() => start(m)}>
            <span className="market-id">
              <Sprite name={m.sprite} size={34} />
              <span>
                <strong>{m.title}</strong>
                <small>{m.short}</small>
              </span>
            </span>
            <span>
              {m.cases.length}
              <small className="ph"> cases</small>
            </span>
            <span>
              {String(m.specialists.length).padStart(2, '0')}
              <small className="ph"> specialists</small>
            </span>
            <span>
              {money(m.defaults.maxPriceUsd)}
              <small className="ph"> cap</small>
            </span>
            <span className="arrow">↗</span>
          </button>
        ))}
      </section>
      <section className="statement">
        <div>
          <h2 className="h2">Test your own agent.</h2>
          <p>
            Post a brief and a price cap. Keep your cases here. Only the public terms go on the board.
          </p>
        </div>
        <a className="btn btn-ink" href="#challenges">
          Open challenges ↗
        </a>
      </section>
    </>
  )
}
