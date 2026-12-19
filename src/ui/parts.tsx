import { useEffect, useRef, type ReactNode } from 'react'
import { LOGO_ROWS, SPRITES, spriteSize, rowsToPath } from '../pixel/sprites.js'
import { message, useDesk } from '../models'
const extraSprites = {
  tape: [
    '##################',
    '#................#',
    '#..############..#',
    '#.#............#.#',
    '#.#.##.####.##.#.#',
    '#.#.##.####.##.#.#',
    '#.#............#.#',
    '#..############..#',
    '#................#',
    '#..############..#',
    '#.#..#..##..#..#.#',
    '##################',
  ],
  // adversary: a pine and its hollow mirror image, split down the middle
  mirror: [
    '....#..#....',
    '...##..##...',
    '..###..#.#..',
    '...##..##...',
    '..###..#.#..',
    '.####..#..#.',
    '..###..#.#..',
    '.####..#..#.',
    '#####..#####',
    '....#..#....',
    '....#..#....',
    '...##..##...',
  ],
}
export function Sprite({ name, size = 18 }: { name: string; size?: number }) {
  const rows =
    name === 'pine'
      ? LOGO_ROWS
      : name === 'mirror' || name === 'tape'
        ? extraSprites[name]
        : (SPRITES[name] ?? SPRITES.dot)
  const { width, height } = spriteSize(rows)
  return (
    <svg className="px" aria-hidden viewBox={'0 0 ' + width + ' ' + height} width={size} height={size}>
      <path d={rowsToPath(rows)} />
    </svg>
  )
}
export function Head({ no, title, children }: { no: string; title: string; children: ReactNode }) {
  return (
    <div className="pagehead">
      <div>
        <div className="label kicker">NOLI / {no}</div>
        <h1 className="display">{title}</h1>
      </div>
      <div className="lede">{children}</div>
    </div>
  )
}
export function Panel({
  no,
  title,
  children,
  action,
}: {
  no?: string
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h2 className="h3">
          {no && <span className="panel-no">{no}</span>}
          {title}
        </h2>
        {action}
      </header>
      <div className="panel-body stack">{children}</div>
    </section>
  )
}
export function Upload({
  children,
  onRead,
  limit = 10000000,
}: {
  children: ReactNode
  onRead: (data: string) => void | Promise<void>
  limit?: number
}) {
  const f = useRef<HTMLInputElement>(null)
  const { notify } = useDesk()
  return (
    <>
      <input
        hidden
        type="file"
        accept=".json,.txt,.vault,.secret"
        ref={f}
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          try {
            if (file.size > limit) throw Error('File too large. Maximum ' + limit / 1000000 + ' MB.')
            await onRead(await file.text())
          } catch (err) {
            notify(message(err))
          }
        }}
      />
      <button type="button" className="btn btn-sm" onClick={() => f.current?.click()}>
        {children}
      </button>
    </>
  )
}
export function Modal({
  close,
  title,
  children,
}: {
  close: () => void
  title: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} aria-label={title} onCancel={close}>
      <div className="row-between">
        <h2 className="h2">{title}</h2>
        <button className="btn btn-sm" onClick={close} aria-label="Close">
          ✕
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Price({
  label,
  value,
  set,
  max = 100000,
}: {
  label: string
  value: number
  set: (value: number) => void
  max?: number
}) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <input
        className="input"
        required
        type="number"
        min={0}
        max={max}
        step="any"
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => set(e.target.valueAsNumber)}
      />
    </label>
  )
}
export function InlineError({ text }: { text: string }) {
  return text ? (
    <p className="error-line" role="alert">
      {text}
    </p>
  ) : null
}
