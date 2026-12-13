// "Lone pine, third ridge" — the SOURCE flagship artwork.
// A hand-composed 1-bit scene rendered at 320×288 and scaled with hard pixels.
// Pure ES module. The scene core (createScene) has no DOM dependency and is
// deterministic for a given (frame, pointer); mountLandscape() drives a canvas.
//
// Layers, back to front, each with its own parallax depth:
//   sky (moon, stars, cirrus, birds) → ridge A → ridge B → ridge C + far forest
//   → valley floor, tree lines, river → bluff, rocks, explorer, the pine
//   → foreground bank and boulders → wind-borne needles
// Motion is stepped (12 fps) on purpose: nothing eases, everything ticks.

import { LOGO_ROWS } from '../pixel/sprites.js'

export const W = 320
export const H = 288
export const FPS = 12
const PAD = 12
const LW = W + PAD * 2
const K = 1 // ink
const P = 2 // paper (opaque)

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const tone = (x, y, level) => BAYER[((y & 3) << 2) | (x & 3)] < level
function hash(n) {
  n = n ^ 61 ^ (n >>> 16)
  n = (n + (n << 3)) | 0
  n ^= n >>> 4
  n = Math.imul(n, 0x27d4eb2d)
  n ^= n >>> 15
  return n >>> 0
}

class Layer {
  constructor() {
    this.d = new Uint8Array(LW * H)
  }
  set(x, y, v) {
    const lx = x + PAD
    if (lx >= 0 && lx < LW && y >= 0 && y < H) this.d[y * LW + lx] = v
  }
  get(x, y) {
    const lx = x + PAD
    return lx >= 0 && lx < LW && y >= 0 && y < H ? this.d[y * LW + lx] : 0
  }
}

/** Piecewise profile through hand-placed points, with small stepped facets. */
function profile(points, seed, jag) {
  const ys = new Int16Array(LW)
  for (let lx = 0; lx < LW; lx++) {
    const x = lx - PAD
    let i = 0
    while (i < points.length - 2 && x > points[i + 1][0]) i++
    const [x0, y0] = points[i]
    const [x1, y1] = points[i + 1]
    const t = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)))
    const step = jag ? (hash(seed + ((x + 400) >> 2)) % (jag + 1)) - (jag >> 1) : 0
    ys[lx] = Math.round(y0 + (y1 - y0) * t) + step
  }
  return (x) => ys[Math.min(LW - 1, Math.max(0, x + PAD))]
}

function drawPine(layer, cx, baseY, h, level) {
  const top = baseY - h
  for (let i = 0; i < h - 1; i++) {
    const hw = Math.floor(i / 3) + (i % 3)
    const y = top + i
    for (let dx = -hw; dx <= hw; dx++) {
      const x = cx + dx
      if (level >= 16 || tone(x, y, level)) layer.set(x, y, K)
      else if (h > 9) layer.set(x, y, P)
    }
    // moonlit left edge on the widest row of each tier, larger pines only
    if (h >= 13 && i % 3 === 2 && hw > 1) layer.set(cx - hw + 1, y, P)
  }
  layer.set(cx, baseY - 1, K)
  if (h >= 13) layer.set(cx, baseY, K)
}

function drawRock(layer, x0, baseY, w, h, seed) {
  for (let i = 0; i < w; i++) {
    const t = i / (w - 1)
    const shape = Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 4))
    const top = baseY - Math.max(1, Math.round(h * shape)) + (hash(seed + (i >> 2)) % 2)
    for (let y = top; y <= baseY; y++) {
      const x = x0 + i
      const edge = y === top || i === 0 || i === w - 1 || y >= baseY - 1
      let v = P
      if (edge) v = K
      else if (t > 0.42) v = tone(x, y, t > 0.7 ? 12 : 7) ? K : P
      else if (y > baseY - 4 && tone(x, y, 6)) v = K
      layer.set(x, y, v)
    }
  }
  // one short stepped crack from the crown
  let cxk = x0 + Math.round(w * 0.4)
  for (let y = baseY - h + 2; y < baseY - Math.ceil(h / 2); y++) {
    layer.set(cxk, y, K)
    if (hash(seed + y) % 2 === 0) cxk += 1
  }
}

// ───────────────────────────────────────────────────────────── static layers

function buildSky() {
  const L = new Layer()
  // crescent
  const mx = 58,
    my = 46
  for (let y = my - 26; y <= my + 26; y++) {
    for (let x = mx - 26; x <= mx + 26; x++) {
      const d = Math.hypot(x - mx, y - my)
      const cut = Math.hypot(x - (mx + 7), y - (my - 4))
      if (d <= 15 && cut > 13.2) L.set(x, y, K)
      else if (d > 19 && d <= 25 && tone(x, y, d > 22 ? 1 : 2)) L.set(x, y, K)
    }
  }
  // cirrus: stepped dashes in thin bands
  const bands = [
    [8, 76, 120],
    [150, 22, 110],
    [210, 34, 96],
    [0, 18, 44],
    [96, 60, 70],
  ]
  bands.forEach(([bx, by, len], b) => {
    for (let row = 0; row < 3; row++) {
      const inset = row * 9 + (hash(b * 7 + row) % 6)
      for (let x = bx + inset; x < bx + len - inset; x++) {
        const seg = hash(b * 131 + row * 17 + ((x - bx) >> 3))
        if (seg % 5 !== 0 && (row !== 1 || (x & 1) === 0)) L.set(x, by + row * 2, K)
      }
    }
  })
  return L
}

const STARS = (() => {
  const out = []
  for (let i = 0; out.length < 30 && i < 200; i++) {
    const x = hash(i * 3 + 11) % W
    const y = hash(i * 5 + 29) % 104
    if (Math.hypot(x - 58, y - 46) < 30) continue
    out.push({ x, y, big: out.length % 5 === 0, phase: hash(i) % 24 })
  }
  return out
})()

function buildRidge(points, seed, base, lit, shade, forest) {
  const L = new Layer()
  const top = profile(points, seed, 2)
  for (let x = -PAD; x < W + PAD; x++) {
    const t = top(x)
    for (let y = t; y < base; y++) {
      const depth = y - t
      if (depth === 0) {
        L.set(x, y, K)
        continue
      }
      const shaded = t - top(x - 5 - (depth >> 1)) > 0
      const fade = Math.max(0, base - y - 1)
      let level = shaded ? shade : lit
      if (!shaded && depth < 4) level = 0 // snow-lit crest
      if (fade < 9) level = Math.round((level * fade) / 9) // valley mist
      // strata: a darker stepped seam every few pixels of depth
      if (depth % 9 === 5 && hash(seed + (x >> 3) + depth) % 3 !== 0) level = Math.min(16, level + 5)
      L.set(x, y, tone(x, y, level) ? K : P)
    }
  }
  if (forest) {
    for (let x = -PAD; x < W + PAD; x += 4 + (hash(seed + x) % 5)) {
      if (hash(seed + (x >> 4)) % 5 === 0) continue
      drawPine(L, x, top(x) + 2, 4 + (hash(seed * 3 + x) % 4), 16)
    }
  }
  return L
}

const HORIZON = 152
const RIVER_PTS = [
  [152, 150],
  [160, 172],
  [172, 140],
  [188, 98],
  [204, 122],
  [224, 86],
  [250, 42],
  [288, 26],
]
function riverAt(y) {
  let i = 0
  while (i < RIVER_PTS.length - 2 && y > RIVER_PTS[i + 1][0]) i++
  const [y0, x0] = RIVER_PTS[i]
  const [y1, x1] = RIVER_PTS[i + 1]
  const t = Math.min(1, Math.max(0, (y - y0) / (y1 - y0)))
  // stepped smoothing keeps the bends from looking ruled
  const s = t * t * (3 - 2 * t)
  const depth = (y - HORIZON) / (H - HORIZON)
  return { cx: Math.round(x0 + (x1 - x0) * s), hw: Math.round(1 + depth * depth * 54) }
}

function buildValley() {
  const L = new Layer()
  const river = new Uint8Array(LW * H)
  for (let y = HORIZON; y < H; y++) {
    const { cx, hw } = riverAt(y)
    const depth = (y - HORIZON) / (H - HORIZON)
    for (let x = -PAD; x < W + PAD; x++) {
      L.set(x, y, P)
      if (Math.abs(x - cx) <= hw) river[y * LW + x + PAD] = 1
      else {
        // meadow: short stepped strokes, longer as they near the viewer
        const len = 1 + Math.floor(depth * 4)
        const cell = hash(((x + 600) / (len + 2)) | 0) ^ hash(y * 977)
        if (y % 3 === 0 && cell % (23 - Math.floor(depth * 9)) === 0) L.set(x, y, K)
      }
    }
  }
  L.set(0, HORIZON, K)
  for (let x = -PAD; x < W + PAD; x++) if ((x & 3) !== 3) L.set(x, HORIZON, K)
  const isRiver = (x, y) => {
    const lx = x + PAD
    return lx >= 0 && lx < LW && y >= HORIZON && y < H && river[y * LW + lx] === 1
  }
  // banks and the dark band of reflected shoreline under the far bank
  for (let y = HORIZON; y < H; y++) {
    const depth = (y - HORIZON) / (H - HORIZON)
    const band = 1 + Math.floor(depth * 9)
    for (let x = -PAD; x < W + PAD; x++) {
      if (!isRiver(x, y)) {
        if (isRiver(x - 1, y) || isRiver(x + 1, y) || isRiver(x, y + 1) || isRiver(x, y - 1))
          L.set(x, y, K)
        continue
      }
      let above = 0
      while (above <= band && isRiver(x, y - above - 1)) above++
      if (above <= band && tone(x, y, 13 - Math.floor((above / (band + 1)) * 11))) L.set(x, y, K)
    }
  }
  // tree lines receding along both banks; drawn far to near
  const rows = [
    [158, 6, 3],
    [165, 8, 4],
    [174, 11, 6],
    [186, 14, 8],
    [202, 19, 11],
  ]
  rows.forEach(([y, h, gap], r) => {
    for (let x = -PAD; x < W + PAD; x += gap + (hash(r * 91 + x) % gap)) {
      const { cx, hw } = riverAt(y)
      const clear = hw + 5 + r * 2
      if (Math.abs(x - cx) < clear) continue
      // clumps: leave meadow gaps so the lines read as groves, not a hedge
      if (hash(r * 13 + ((x + 300) >> 5)) % 4 === 0) continue
      if (x > 120 - r * 4 && r >= 1) continue // open ground behind the pine and the bluff
      const hh = h + (hash(x * 7 + r) % 4)
      drawPine(L, x, y + (hash(x + r * 5) % 3), hh, r < 2 ? 10 : 16)
    }
  })
  return { layer: L, river }
}

const BLUFF_PTS = [
  [96, 266],
  [104, 252],
  [118, 245],
  [150, 241],
  [200, 238],
  [240, 239],
  [270, 234],
  [300, 229],
  [332, 225],
]

function buildBluff() {
  const L = new Layer()
  const top = profile(BLUFF_PTS, 77, 1)
  // facets: uneven vertical columns of rock
  const facetOf = new Int16Array(LW)
  let facet = 0
  let next = 0
  for (let lx = 0; lx < LW; lx++) {
    if (lx >= next) {
      facet++
      next = lx + 9 + (hash(facet * 19) % 15)
    }
    facetOf[lx] = facet
  }
  for (let x = 97; x < W + PAD; x++) {
    const t = top(x)
    const fct = facetOf[x + PAD]
    const base = [2, 6, 4, 9, 3, 11][hash(fct * 7) % 6]
    for (let y = t; y < H; y++) {
      const depth = y - t
      const wobble = (depth / 6) | 0
      const seam =
        facetOf[Math.min(LW - 1, x + PAD + 1 + (wobble & 1))] !==
        facetOf[Math.min(LW - 1, x + PAD + (wobble & 1))]
      let v
      if (depth === 0) v = K
      else if (depth <= 3)
        v = P // lit lip
      else if (seam && depth > 4) v = K
      else {
        const ledge = (depth + (hash(fct) % 13)) % 23
        if (ledge === 0) v = K
        else if (ledge === 22 || ledge === 21) v = P
        else v = tone(x, y, Math.min(14, base + (depth >> 3))) ? K : P
      }
      L.set(x, y, v)
    }
    if (x === 97) for (let y = t; y < H; y++) L.set(x, y, K)
  }
  // tufts along the crown
  for (let x = 100; x < W + PAD; x += 4 + (hash(x * 3) % 7)) {
    const t = top(x)
    L.set(x, t - 1, K)
    L.set(x - 1, t - 2, K)
    if (hash(x) % 2) L.set(x + 1, t - 2, K)
  }
  drawRock(L, 160, top(168) + 1, 20, 9, 5)
  drawRock(L, 246, top(256) + 1, 30, 13, 9)
  drawRock(L, 281, top(288) + 1, 16, 7, 14)
  drawRock(L, 196, top(200) + 1, 11, 5, 21)
  return { layer: L, top }
}

function buildForeground() {
  const L = new Layer()
  const left = profile(
    [
      [-12, 262],
      [10, 258],
      [30, 267],
      [52, 274],
      [72, 284],
      [88, 289],
    ],
    5,
    1
  )
  for (let x = -PAD; x < 88; x++) {
    const t = left(x)
    for (let y = t; y < H; y++) {
      const depth = y - t
      L.set(x, y, depth === 1 && (x & 3) !== 0 ? P : K)
    }
    // reeds
    if (hash(x * 11) % 4 === 0) {
      const h = 5 + (hash(x * 7) % 9)
      const lean = hash(x) % 3 === 0 ? 1 : 0
      for (let i = 1; i <= h; i++) L.set(x + (i > h - 3 ? lean : 0), t - i, K)
      if (h > 9) {
        L.set(x + lean - 1, t - h, K)
        L.set(x + lean - 1, t - h + 1, K)
      }
    }
  }
  const right = profile(
    [
      [228, 289],
      [244, 278],
      [262, 272],
      [286, 276],
      [308, 264],
      [332, 259],
    ],
    9,
    1
  )
  for (let x = 230; x < W + PAD; x++) {
    const t = right(x)
    for (let y = t; y < H; y++) {
      const depth = y - t
      let v = K
      if (depth === 1 && x % 5 !== 0) v = P
      else if (depth > 2 && depth < 7 && tone(x + depth, y, 3)) v = P
      L.set(x, y, v)
    }
  }
  return L
}

// ───────────────────────────────────────────────────────────── the pine

const CELL = 8
const TW = LOGO_ROWS[0].length * CELL // 152
const TH = LOGO_ROWS.length * CELL + 3 // 171 with fringe
const TOPCUT = [2, 0, 1, 3, 1, 0, 2, 1]
const BOTCUT = [1, 3, 0, 2, 1, 3, 0, 2]
const SIDECUT = [3, 3, 2, 2, 1, 1, 0, 0]

function buildTree() {
  const d = new Uint8Array(TW * TH)
  const cell = (r, c) => r >= 0 && r < LOGO_ROWS.length && c >= 0 && c < 19 && LOGO_ROWS[r][c] === '1'
  const put = (x, y, v) => {
    if (x >= 0 && x < TW && y >= 0 && y < TH) d[y * TW + x] = v
  }
  for (let r = 0; r < LOGO_ROWS.length; r++) {
    for (let c = 0; c < 19; c++) {
      if (!cell(r, c)) continue
      const x0 = c * CELL
      const y0 = r * CELL
      if (r >= 17) {
        // trunk: four pixels wide, moonlit seam, bark ticks, flared foot
        for (let py = 0; py < CELL; py++) {
          const y = y0 + py
          const foot = r === 20 ? Math.max(0, py - 4) : 0
          for (let px = 1 - foot; px <= 6 + foot; px++) {
            const seam = (px === 2 || (px === 3 && y % 3 === 0)) && y % 7 !== 2 && foot === 0
            put(x0 + px, y, seam ? P : K)
          }
        }
        continue
      }
      if (r <= 1) {
        // leader: a thin spike
        for (let py = r === 0 ? 2 : 0; py < CELL; py++) {
          const wide = r === 1 && py >= 4
          for (let px = wide ? 2 : 3; px <= (wide ? 5 : 4); px++) put(x0 + px, y0 + py, K)
        }
        continue
      }
      const up = cell(r - 1, c)
      const down = cell(r + 1, c)
      const left = cell(r, c - 1)
      const right = cell(r, c + 1)
      const seed = hash(r * 31 + c * 17)
      const lit = !left || !cell(r, c - 2)
      for (let py = 0; py < CELL; py++) {
        for (let px = 0; px < CELL; px++) {
          if (!up && py < TOPCUT[(px + seed) & 7]) continue
          if (!down && py > 7 - BOTCUT[(px + (seed >> 3)) & 7]) continue
          if (!left && px < SIDECUT[py]) continue
          if (!right && 7 - px < SIDECUT[py]) continue
          const gx = x0 + px
          const gy = y0 + py
          // needle strokes: short diagonal highlights on the moonlit side
          const stroke = (((gx - gy) % 6) + 6) % 6 === 0 && (gx + gy) % 4 < 2
          put(gx, gy, lit && stroke ? P : K)
        }
      }
      if (!down) {
        // drooping needle tips under the bough
        for (let px = 0; px < CELL; px++) {
          const k = (px + seed) & 7
          if (k === 1 || k === 5) put(x0 + px, y0 + 8, K)
          if (k === 1) put(x0 + px, y0 + 9, K)
        }
      }
    }
  }
  return d
}

const EXPLORER = [
  '....####......',
  '...######...#.',
  '..#o######.#o#',
  '..#o######..#.',
  '..#o######..#.',
  '...#o####...#.',
  '..##o#####..#.',
  '.##o#######.#.',
  '.#o##########.',
  '.#o########.#.',
  '##o########.#.',
  '#o#########.#.',
  '#o#########.#.',
  '#o#########.#.',
  '#o##########..',
  '##o#########..',
  '.##########.#.',
  '..##.##.###.#.',
  '..##....##..#.',
  '.###...###..#.',
]
const BIRD = [
  ['#...#', '.#.#.', '..#..'],
  ['.....', '##.##', '..#..'],
  ['..#..', '.#.#.', '#...#'],
]
const BIRDS = [
  { x: 150, y: 34, s: 3, p: 0 },
  { x: 168, y: 41, s: 3, p: 1 },
  { x: 139, y: 44, s: 3, p: 2 },
  { x: 268, y: 58, s: 4, p: 1 },
  { x: 96, y: 22, s: 5, p: 0 },
]

/**
 * Build the scene once. render(frame, pointer, still) returns a W×H Uint8Array
 * of 0 (paper) and 1 (ink) — strictly one bit per pixel.
 */
export function createScene() {
  const sky = buildSky()
  const ridgeA = buildRidge(
    [
      [-12, 118],
      [20, 104],
      [46, 112],
      [70, 92],
      [96, 108],
      [120, 98],
      [150, 84],
      [176, 104],
      [204, 96],
      [232, 110],
      [262, 90],
      [292, 106],
      [332, 98],
    ],
    3,
    152,
    2,
    4,
    false
  )
  const ridgeB = buildRidge(
    [
      [-12, 138],
      [14, 126],
      [40, 134],
      [66, 116],
      [90, 130],
      [118, 122],
      [140, 134],
      [170, 112],
      [196, 128],
      [224, 120],
      [250, 132],
      [280, 118],
      [310, 128],
      [332, 122],
    ],
    8,
    154,
    5,
    9,
    false
  )
  const ridgeC = buildRidge(
    [
      [-12, 146],
      [30, 140],
      [70, 148],
      [110, 142],
      [150, 150],
      [190, 141],
      [230, 147],
      [270, 139],
      [332, 145],
    ],
    14,
    156,
    6,
    10,
    true
  )
  const valley = buildValley()
  const bluff = buildBluff()
  const fg = buildForeground()
  const tree = buildTree()
  const frame = new Uint8Array(W * H)

  const TREE_X = 139
  const TREE_Y = bluff.top(223) - (TH - 3) + 2
  const EXP_X = 116
  const EXP_Y = bluff.top(123) - EXPLORER.length + 1

  // fixed sparkle sites on the water
  const glints = []
  for (let i = 0; glints.length < 12 && i < 400; i++) {
    const y = 176 + (hash(i * 13 + 5) % 108)
    const { cx, hw } = riverAt(y)
    const x = cx + (hash(i * 29 + 3) % (hw * 2 + 1)) - hw
    if (x < 2 || x > W - 3 || hw < 6 || Math.abs(x - cx) > hw - 3) continue
    glints.push({ x, y, phase: hash(i * 7) % 20 })
  }

  const ink = (x, y) => {
    if (x >= 0 && x < W && y >= 0 && y < H) frame[y * W + x] = 1
  }
  const paper = (x, y) => {
    if (x >= 0 && x < W && y >= 0 && y < H) frame[y * W + x] = 0
  }
  const flip = (x, y) => {
    if (x >= 0 && x < W && y >= 0 && y < H) frame[y * W + x] ^= 1
  }
  function blit(layer, shift) {
    const d = layer.d
    for (let y = 0; y < H; y++) {
      const row = y * LW + PAD - shift
      const out = y * W
      for (let x = 0; x < W; x++) {
        const v = d[row + x]
        if (v === K) frame[out + x] = 1
        else if (v === P) frame[out + x] = 0
      }
    }
  }
  function stamp(rows, x0, y0) {
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y]
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '#') ink(x0 + x, y0 + y)
        else if (row[x] === 'o') paper(x0 + x, y0 + y)
      }
    }
  }
  const plus = (x, y, fn) => {
    fn(x, y)
    fn(x - 1, y)
    fn(x + 1, y)
    fn(x, y - 1)
    fn(x, y + 1)
  }

  function render(f, pointer = 0, still = false) {
    frame.fill(0)
    const px = Math.max(-1, Math.min(1, pointer)) + (still ? 0 : 0.35 * Math.sin(f / 46))
    const sh = (depth) => Math.round(px * depth)

    // sky
    blit(sky, 0)
    for (const s of STARS) {
      const tw = still ? 0 : (f + s.phase) % 24
      if (s.big && tw < 5) plus(s.x, s.y, ink)
      else if (!(s.big && tw < 8 && tw >= 5)) ink(s.x, s.y)
    }
    for (const b of BIRDS) {
      const drift = still ? 0 : Math.floor(f / b.s)
      const x = ((((b.x - drift) % (W + 40)) + W + 40) % (W + 40)) - 20
      const y = b.y + (still ? 0 : [0, 1, 0, -1][(Math.floor(f / 9) + b.p) & 3])
      stamp(BIRD[still ? 0 : (Math.floor(f / 3) + b.p) % 3], x, y)
    }

    blit(ridgeA, sh(1))
    blit(ridgeB, sh(2))
    blit(ridgeC, sh(3))

    // valley and water
    const vs = sh(4)
    blit(valley.layer, vs)
    const river = valley.river
    for (let y = HORIZON + 6; y < H; y++) {
      const depth = (y - HORIZON) / (H - HORIZON)
      const h = hash(y * 7 + 3)
      if ((y + (h & 1)) % 2 !== 0 && depth < 0.55) continue
      const period = 6 + (h % 7) + Math.floor(depth * 10)
      const len = 1 + ((h >> 3) % 2) + Math.floor(depth * 5)
      const drift = still ? 0 : Math.floor(f / (2 + ((h >> 9) % 3))) * ((h >> 12) & 1 ? 1 : -1)
      const row = y * LW + PAD - vs
      for (let x = 0; x < W; x++) {
        if (river[row + x] !== 1) continue
        if ((((x + drift + (h >> 6)) % period) + period) % period < len && (h >> 14) % 3 !== 0)
          flip(x, y)
      }
    }
    // the moon's broken reflection
    for (let y = 236; y < H; y += 2) {
      const wob = still ? 0 : [0, 1, 0, -1][(Math.floor(f / 4) + y) & 3]
      const half = 2 + ((hash(y) % 5) + ((y - 236) >> 3))
      for (let x = 52 - half + wob; x <= 52 + half + wob; x++) {
        const lx = x + PAD - vs
        if (lx >= 0 && lx < LW && river[y * LW + lx] === 1) ink(x, y)
      }
    }
    for (const g of glints) {
      const ph = still ? 9 : (f + g.phase) % 20
      const x = g.x + vs
      if (ph < 2) flip(x, g.y)
      else if (ph < 4) plus(x, g.y, flip)
      else if (ph < 5) flip(x, g.y)
    }

    // bluff, explorer, the pine
    const bs = sh(7)
    blit(bluff.layer, bs)
    const flutter = still ? 0 : Math.floor(f / 5) % 2
    stamp(EXPLORER, EXP_X + bs, EXP_Y)
    if (flutter) {
      // cloak hem lifts one pixel in the wind
      paper(EXP_X + bs, EXP_Y + 13)
      ink(EXP_X + bs - 1, EXP_Y + 14)
      ink(EXP_X + bs - 1, EXP_Y + 15)
    }
    const lamp = still ? 3 : f % 30
    if (lamp < 3) plus(EXP_X + bs + 12, EXP_Y + 2, ink)
    if (lamp === 1) {
      ink(EXP_X + bs + 12, EXP_Y)
      ink(EXP_X + bs + 14, EXP_Y + 2)
      ink(EXP_X + bs + 10, EXP_Y + 2)
    }

    // row displacement: gentle sway up top, and scheduled glitch tears
    const cycle = Math.floor(f / 34)
    const at = f % 34
    const live = !still && hash(cycle * 13 + 1) % 4 !== 0 && at < 6
    const g0 = 2 + (hash(cycle * 7 + 1) % 14)
    const gLen = 1 + (hash(cycle * 3 + 2) % 3)
    const g1 = 2 + (hash(cycle * 11 + 5) % 14)
    const dir = hash(cycle * 5 + 9) % 2 ? 1 : -1
    const kick = [8, -4, 12, -8, 4, -2][at] ?? 0
    const rowOff = new Int8Array(21)
    const rowGhost = new Int8Array(21)
    for (let r = 0; r < 17; r++) {
      if (!still) rowOff[r] = Math.round(Math.sin(f * 0.09 + r * 0.5) * ((17 - r) / 17) * 1.4)
      if (live) {
        if (r >= g0 && r < g0 + gLen) {
          rowOff[r] += kick * dir
          rowGhost[r] = -kick * dir
        } else if (r === g1 && at < 3) rowOff[r] -= (kick >> 1) * dir
      }
    }
    // knock the pine out of the landscape behind it: a two-pixel paper halo
    for (let ty = 0; ty < TH; ty++) {
      const off = rowOff[Math.min(20, (ty / CELL) | 0)]
      const y = TREE_Y + ty
      if (y >= bluff.top(223) - 1) break
      for (let tx = 0; tx < TW; tx++) {
        if (tree[ty * TW + tx] !== K) continue
        const x = TREE_X + tx + off + bs
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) paper(x + dx, y + dy)
      }
    }
    for (let ty = 0; ty < TH; ty++) {
      const r = Math.min(20, (ty / CELL) | 0)
      const off = rowOff[r]
      const ghost = rowGhost[r]
      const y = TREE_Y + ty
      const base = ty * TW
      for (let tx = 0; tx < TW; tx++) {
        const v = tree[base + tx]
        if (!v) continue
        const x = TREE_X + tx + off + bs
        if (v === K) ink(x, y)
        else paper(x, y)
        if (ghost && v === K && ((tx + ty) & 1) === 0) ink(x + ghost, y)
      }
      // a torn scanline: one row of the band drops out
      if (live && r >= g0 && r < g0 + gLen && at % 2 === 0 && ty % CELL === 3) {
        for (let tx = 0; tx < TW; tx++) if (tree[base + tx]) paper(TREE_X + tx + off + bs, y)
      }
    }

    blit(fg, sh(11))

    // wind: needles carried left to right in whole-pixel steps
    for (let i = 0; i < 18; i++) {
      const speed = 1 + (i % 3)
      const span = W + 40
      const x = (((hash(i * 17 + 2) % span) + (still ? 0 : f * speed)) % span) - 20
      const fall = still ? 0 : Math.floor((f * (1 + (i & 1))) / 3)
      const y =
        30 + ((hash(i * 5 + 7) + fall) % 230) + (still ? 0 : [0, 1, 1, 0, -1, -1][(f + i * 2) % 6])
      const spin = still ? 0 : Math.floor(f / 3 + i) % 3
      flip(x, y)
      if (spin === 0) flip(x + 1, y)
      else if (spin === 1) flip(x + 1, y + 1)
      else {
        flip(x + 1, y)
        flip(x + 1, y - 1)
      }
    }
    return frame
  }

  return { render, width: W, height: H }
}

/**
 * Drive a <canvas>. Returns controls; call destroy() on unmount.
 * Reduced motion renders one still frame and never starts the clock.
 */
export function mountLandscape(canvas, { reducedMotion = false } = {}) {
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  const scene = createScene()
  const image = ctx.createImageData(W, H)
  const px = new Uint32Array(image.data.buffer)
  let frame = 0
  let pointer = 0
  let target = 0
  let paused = reducedMotion
  let raf = 0
  let last = 0

  function paint() {
    const bits = scene.render(frame, pointer, reducedMotion)
    for (let i = 0; i < bits.length; i++) px[i] = bits[i] ? 0xff000000 : 0xffffffff
    ctx.putImageData(image, 0, 0)
  }
  function tick(now) {
    raf = requestAnimationFrame(tick)
    if (now - last < 1000 / FPS) return
    last = now
    frame++
    // pointer parallax also moves in steps
    if (pointer !== target)
      pointer += Math.sign(target - pointer) * Math.min(0.125, Math.abs(target - pointer))
    paint()
  }
  function start() {
    if (!raf && !paused && !document.hidden) raf = requestAnimationFrame(tick)
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }
  const onVisibility = () => (document.hidden ? stop() : start())
  document.addEventListener('visibilitychange', onVisibility)
  paint()
  start()

  return {
    setPaused(next) {
      paused = next || reducedMotion
      if (paused) stop()
      else start()
    },
    setPointer(value) {
      target = Math.round(Math.max(-1, Math.min(1, value)) * 8) / 8
      if (paused && !reducedMotion) {
        pointer = target
        paint()
      }
    },
    destroy() {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    },
  }
}
