import { useCallback, useEffect, useRef, useState } from 'react'
import poster from '../../../docs/art/noli-me-delere.webp'
import { Sprite } from '../../ui/parts'
import './tape.css'
import type { CassetteScene } from './CassetteScene'
import { CassetteSvg } from './CassetteSvg'
import { advanceTape, clockText, counterText, TAPE, tapeFrame, type TapeMode } from './transport'

type Engine = 'poster' | 'webgl' | 'svg'

const MAX_TILT = 0.16
const STATE_LABEL: Record<TapeMode, string> = {
  stop: 'STOPPED',
  play: 'PLAYING',
  rew: 'REWINDING',
  ff: 'WINDING ON',
}
const DEGREES = 180 / Math.PI

/**
 * The home page figure: a cassette built as 3D geometry with a working transport.
 * The supplied drawing is shown until the model is ready; without WebGL a flat
 * drawing of the same mechanism takes over, driven by the same transport.
 */
export function TapeDeck() {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const counter = useRef<HTMLSpanElement>(null)
  const clock = useRef<HTMLSpanElement>(null)
  const supply = useRef<SVGGElement>(null)
  const takeup = useRef<SVGGElement>(null)
  const supplyPack = useRef<SVGCircleElement>(null)
  const takeupPack = useRef<SVGCircleElement>(null)

  const [engine, setEngine] = useState<Engine>('poster')
  const [mode, setModeState] = useState<TapeMode>('stop')
  const [reduced, setReduced] = useState(false)

  // everything the frame loop reads lives in refs so the loop never restarts on render
  const live = useRef({
    position: TAPE.start as number,
    mode: 'stop' as TapeMode,
    scene: null as CassetteScene | null,
    tilt: { x: 0, y: 0, tx: 0, ty: 0 },
    onScreen: true,
    reduced: false,
    frame: 0,
    last: 0,
    dirty: true,
  })

  const draw = useCallback(() => {
    const now = live.current
    const frame = tapeFrame(now.position)
    now.scene?.update(frame, now.tilt.x, now.tilt.y)
    // the flat drawing turns the same way: counter-clockwise is a negative angle in SVG
    supply.current?.setAttribute('transform', `rotate(${(-frame.supplyAngle * DEGREES) % 360})`)
    takeup.current?.setAttribute('transform', `rotate(${(-frame.takeupAngle * DEGREES) % 360})`)
    supplyPack.current?.setAttribute('r', frame.supplyRadius.toFixed(2))
    takeupPack.current?.setAttribute('r', frame.takeupRadius.toFixed(2))
    if (counter.current) counter.current.textContent = counterText(frame)
    if (clock.current) clock.current.textContent = clockText(frame.seconds)
    now.dirty = false
  }, [])

  const kick = useCallback(() => {
    const now = live.current
    if (now.frame) return
    now.last = 0
    const step = (time: number) => {
      now.frame = 0
      const dt = now.last ? Math.min(0.1, (time - now.last) / 1000) : 0
      now.last = time
      const moved = advanceTape(now.position, now.mode, dt)
      now.position = moved.position
      if (moved.mode !== now.mode) {
        now.mode = moved.mode
        setModeState(moved.mode)
      }
      const ease = Math.min(1, dt * 7)
      now.tilt.x += (now.tilt.tx - now.tilt.x) * ease
      now.tilt.y += (now.tilt.ty - now.tilt.y) * ease
      const settling = Math.abs(now.tilt.tx - now.tilt.x) + Math.abs(now.tilt.ty - now.tilt.y) > 0.0005
      if (!settling) {
        now.tilt.x = now.tilt.tx
        now.tilt.y = now.tilt.ty
      }
      draw()
      // nothing is drawn while the figure is off screen, the tab is hidden or the tape is still
      if ((now.mode !== 'stop' || settling) && now.onScreen && !document.hidden)
        now.frame = requestAnimationFrame(step)
    }
    now.frame = requestAnimationFrame(step)
  }, [draw])

  const setMode = useCallback(
    (next: TapeMode) => {
      live.current.mode = next
      setModeState(next)
      kick()
    },
    [kick]
  )

  useEffect(() => {
    const now = live.current
    const el = stage.current
    const view = canvas.current
    if (!el || !view) return
    let gone = false

    const query =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    if (!query) return
    const applyMotion = () => {
      now.reduced = query.matches
      setReduced(query.matches)
      if (query.matches) {
        now.tilt.tx = now.tilt.ty = 0
        setMode('stop')
      }
    }
    applyMotion()
    query.addEventListener('change', applyMotion)
    if (!query.matches) setMode('play')

    const fallBack = () => {
      now.scene?.dispose()
      now.scene = null
      if (gone) return
      setEngine('svg')
      requestAnimationFrame(() => {
        draw()
        kick()
      })
    }
    import('./CassetteScene')
      .then(({ createCassetteScene }) => createCassetteScene(view, { onLost: fallBack }))
      .then((scene) => {
        if (gone) return scene.dispose()
        now.scene = scene
        draw()
        setEngine('webgl')
        kick()
      })
      .catch(fallBack)

    const seen =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            now.onScreen = entry?.isIntersecting ?? true
            if (now.onScreen) kick()
          })
    seen?.observe(el)
    const sized =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            now.scene?.resize()
            draw()
          })
    sized?.observe(el)
    const onVisibility = () => {
      if (!document.hidden) kick()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      gone = true
      query.removeEventListener('change', applyMotion)
      document.removeEventListener('visibilitychange', onVisibility)
      seen?.disconnect()
      sized?.disconnect()
      if (now.frame) cancelAnimationFrame(now.frame)
      now.frame = 0
      now.scene?.dispose()
      now.scene = null
    }
  }, [draw, kick, setMode])

  const lean = (event: React.PointerEvent<HTMLDivElement>) => {
    const now = live.current
    if (now.reduced) return
    const box = event.currentTarget.getBoundingClientRect()
    const x = Math.min(1, Math.max(-1, ((event.clientX - box.left) / box.width) * 2 - 1))
    const y = Math.min(1, Math.max(-1, ((event.clientY - box.top) / box.height) * 2 - 1))
    now.tilt.ty = x * MAX_TILT
    now.tilt.tx = y * MAX_TILT * 0.7
    kick()
  }
  const settle = () => {
    live.current.tilt.tx = live.current.tilt.ty = 0
    kick()
  }

  const playing = mode === 'play'
  const press = (next: TapeMode) => {
    const now = live.current
    if (next === 'play' && now.position >= 1) now.position = 0 // a finished side starts again from the top
    setMode(mode === next ? 'stop' : next)
    draw()
  }
  const start = tapeFrame(TAPE.start)

  return (
    <figure className="hero-art">
      <div
        ref={stage}
        className="hero-stage"
        data-engine={engine}
        onPointerMove={lean}
        onPointerLeave={settle}
        onPointerCancel={settle}
        onPointerUp={(event) => event.pointerType !== 'mouse' && settle()}
      >
        <img
          className="hero-poster"
          src={poster}
          width={960}
          height={960}
          alt={engine === 'poster' ? 'Ink drawing of a cassette labelled NOLI ME DELERE.' : ''}
          aria-hidden={engine === 'poster' ? undefined : true}
          fetchPriority="high"
          decoding="async"
          draggable={false}
        />
        <canvas
          ref={canvas}
          className="hero-canvas"
          role="img"
          aria-hidden={engine === 'webgl' ? undefined : true}
          aria-label="Three-dimensional cassette labelled NOLI ME DELERE. Through its window two toothed reels turn at different speeds while the tape plays."
        />
        {engine === 'svg' && (
          <CassetteSvg
            reels={{ supply, takeup, supplyPack, takeupPack }}
            supplyRadius={start.supplyRadius}
            takeupRadius={start.takeupRadius}
          />
        )}
        <div className="ticks hero-ticks" aria-hidden />
        <div className="ticks-v hero-ticks-v" aria-hidden />
      </div>
      <figcaption className="deck">
        <div className="deck-keys" role="group" aria-label="Tape transport">
          <button
            type="button"
            className="btn btn-sm deck-key"
            aria-label="Rewind"
            title="Rewind"
            aria-pressed={mode === 'rew'}
            onClick={() => press('rew')}
          >
            <span aria-hidden>◀︎◀︎</span>
          </button>
          <button
            type="button"
            className="btn btn-sm deck-key deck-play"
            aria-label={playing ? 'Pause tape' : 'Play tape'}
            onClick={() => press('play')}
          >
            <Sprite name={playing ? 'pause' : 'play'} size={15} />
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            className="btn btn-sm deck-key"
            aria-label="Fast forward"
            title="Fast forward"
            aria-pressed={mode === 'ff'}
            onClick={() => press('ff')}
          >
            <span aria-hidden>▶︎▶︎</span>
          </button>
        </div>
        <p className="deck-read">
          <span className="sr-only">Tape counter </span>
          <span ref={counter} className="deck-counter num">
            {counterText(start)}
          </span>
          <span className="deck-clock num">
            <span className="sr-only">, time played </span>
            <span ref={clock}>{clockText(start.seconds)}</span>
            <span className="deck-total"> / {clockText(TAPE.seconds)}</span>
          </span>
        </p>
        <p className="deck-cap type">
          Fig. 01 · C60, side A ·{' '}
          <span data-testid="deck-state">
            {reduced && mode === 'stop' ? 'STILL, REDUCED MOTION' : STATE_LABEL[mode]}
          </span>
        </p>
      </figcaption>
    </figure>
  )
}
