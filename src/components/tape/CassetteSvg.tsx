import type { RefObject } from 'react'

export type SvgReels = {
  supply: RefObject<SVGGElement | null>
  takeup: RefObject<SVGGElement | null>
  supplyPack: RefObject<SVGCircleElement | null>
  takeupPack: RefObject<SVGCircleElement | null>
}

const TEETH = [0, 60, 120, 180, 240, 300]

function Hub({ kind }: { kind: 'dots' | 'wedge' }) {
  return (
    <>
      <circle r="6.4" fill="#000" />
      <circle r="5.8" fill="#fff" />
      <circle r="4.1" fill="#000" />
      {TEETH.map((a) => (
        <rect
          key={a}
          x="-0.9"
          y="-4.4"
          width="1.8"
          height="1.8"
          fill="#fff"
          transform={`rotate(${a})`}
        />
      ))}
      {kind === 'dots' ? (
        [20, 140, 260].map((a) => (
          <circle key={a} cx="4.95" r="0.5" fill="#000" transform={`rotate(${a})`} />
        ))
      ) : (
        <>
          <path d="M4.5 -0.9 L5.6 -1.3 L5.6 1.3 L4.5 0.9 Z" fill="#000" />
          <path d="M-4.95 -1.6 A5.2 5.2 0 0 0 -4.95 1.6" fill="none" stroke="#000" strokeWidth="0.5" />
        </>
      )}
    </>
  )
}

/**
 * The same mechanism drawn flat, for browsers without WebGL. The transport moves
 * the two reel groups and the tape radii through the refs.
 */
export function CassetteSvg({
  reels,
  supplyRadius,
  takeupRadius,
}: {
  reels: SvgReels
  supplyRadius: number
  takeupRadius: number
}) {
  return (
    <svg
      className="deck-svg"
      viewBox="-62 -44 124 88"
      role="img"
      aria-label="Cassette labelled NOLI ME DELERE. Its two reels turn while the tape plays."
    >
      <defs>
        <clipPath id="deck-window">
          <rect x="-25" y="-11.5" width="50" height="13" rx="6.5" />
        </clipPath>
        <pattern id="deck-dots" width="3" height="3" patternUnits="userSpaceOnUse">
          <circle cx="0.7" cy="0.8" r="0.32" fill="#000" />
          <circle cx="2.2" cy="2.3" r="0.26" fill="#000" />
        </pattern>
      </defs>
      <g transform="rotate(6)" stroke="#000" strokeLinejoin="round">
        <rect
          x="-53.5"
          y="-30"
          width="100"
          height="64"
          rx="5"
          fill="url(#deck-dots)"
          strokeWidth="1.1"
        />
        <rect x="-50" y="-32" width="100" height="64" rx="5" fill="#fff" strokeWidth="1.1" />
        <rect x="-41" y="-24" width="82" height="42" rx="3" fill="#fff" strokeWidth="0.9" />
        <line x1="-32" x2="32" y1="-20.5" y2="-20.5" strokeWidth="0.7" />
        <rect x="-30" y="-16" width="60" height="22" rx="11" fill="#fff" strokeWidth="0.75" />
        <rect
          x="-25"
          y="-11.5"
          width="50"
          height="13"
          rx="6.5"
          fill="url(#deck-dots)"
          strokeWidth="0.9"
        />
        <g clipPath="url(#deck-window)" stroke="none">
          <circle ref={reels.supplyPack} cx="-15" cy="-5" r={supplyRadius} fill="#000" />
          <circle ref={reels.takeupPack} cx="15" cy="-5" r={takeupRadius} fill="#000" />
          <g transform="translate(-15 -5)">
            <g ref={reels.supply}>
              <Hub kind="dots" />
            </g>
          </g>
          <g transform="translate(15 -5)">
            <g ref={reels.takeup}>
              <Hub kind="wedge" />
            </g>
          </g>
        </g>
        <rect x="-25" y="-11.5" width="50" height="13" rx="6.5" fill="none" strokeWidth="0.9" />
        <rect x="-37" y="7.75" width="74" height="7.5" rx="0.8" fill="#fff" strokeWidth="0.75" />
        <text
          x="0"
          y="13.2"
          textAnchor="middle"
          stroke="none"
          fill="#000"
          fontSize="4.4"
          letterSpacing="0.5"
          style={{ fontFamily: 'var(--font-type)' }}
        >
          NOLI ME DELERE
        </text>
        <path d="M-25 18.9 H25 L31 29.3 H-31 Z" fill="#fff" strokeWidth="0.9" />
        {[
          [0, 21.9],
          [-17, 26],
          [-9.5, 25.2],
          [9.5, 25.2],
          [17, 26],
        ].map(([x, y]) => (
          <circle key={`${x}`} cx={x} cy={y} r="1.7" fill="#000" stroke="none" />
        ))}
        <rect x="-31" y="29.3" width="62" height="5" fill="#fff" strokeWidth="0.9" />
        {[
          [-24.5, 9],
          [-11.1, 3],
          [-5, 10],
          [8.1, 3],
          [15.5, 9],
        ].map(([x, w]) => (
          <rect key={`${x}`} x={x} y="30.6" width={w} height="2.4" fill="#000" stroke="none" />
        ))}
        {[
          [-45.6, -27.4],
          [45.6, -27.4],
          [-45.6, 27.4],
          [45.6, 27.4],
        ].map(([x, y]) => (
          <g key={`${x}${y}`} transform={`translate(${x} ${y})`}>
            <circle r="1.9" fill="#fff" strokeWidth="0.6" />
            <path d="M-1.1 0 H1.1 M0 -1.1 V1.1" strokeWidth="0.45" />
          </g>
        ))}
      </g>
    </svg>
  )
}
