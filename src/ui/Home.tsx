import { useState, useRef, useEffect } from 'react'
import { CATEGORIES, MARKETS } from '../engine/markets.js'
import { mountLandscape } from '../canvas/landscape.js'
import { drawRidge } from '../canvas/ridge.js'
import { useDesk, fresh, money } from '../models'
import { Sprite } from './parts'

function Viewfinder() {
  const ref = useRef<HTMLCanvasElement>(null)
  const [pause, setPause] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [index, setIndex] = useState(0)
  const frame = useRef(0)
  useEffect(() => {
    const canvas = ref.current!
    if (index === 1) {
      const scene = mountLandscape(canvas, { reducedMotion: pause })
      scene.setPaused(pause)
      const move = (e: PointerEvent) => scene.setPointer((e.offsetX / canvas.clientWidth) * 2 - 1)
      if (!pause) canvas.addEventListener('pointermove', move)
      return () => {
        scene.destroy()
        canvas.removeEventListener('pointermove', move)
      }
    }
    let pan = 0
    const move = (e: PointerEvent) => {
      pan = (e.offsetX / canvas.clientWidth) * 2 - 1
    }
    drawRidge(canvas, frame.current, pan)
    if (pause) return
    const timer = setInterval(() => {
      if (!document.hidden && canvas.getBoundingClientRect().bottom > 0)
        drawRidge(canvas, ++frame.current, pan)
    }, 160)
    canvas.addEventListener('pointermove', move)
    return () => {
      clearInterval(timer)
      canvas.removeEventListener('pointermove', move)
    }
  }, [index, pause])
  return (
    <figure className="finder">
      <div className="screen">
        <canvas
          ref={ref}
          key={index}
          aria-label="A lone traveller by a snowy mountain lake under the crescent moon"
          role="img"
        />
      </div>
      <figcaption>
        <button className="scene" onClick={() => setIndex(1 - index)} title="Switch landscape">
          <span className="crosshair">✛</span> FIELD{' '}
          {index === 0 ? '01 / SILENT PINES' : '02 / THIRD RIDGE'} <span>⇄</span>
        </button>
        <div className="dash" />
        <button
          className="motion"
          aria-label={pause ? 'Play landscape' : 'Pause landscape'}
          onClick={() => setPause(!pause)}
        >
          <Sprite name={pause ? 'play' : 'pause'} size={13} />
        </button>
      </figcaption>
    </figure>
  )
}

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
            <span className="bullet" /> Private inference market
          </div>
          <h1 className="display">
            Find what <br />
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
        <Viewfinder />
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
