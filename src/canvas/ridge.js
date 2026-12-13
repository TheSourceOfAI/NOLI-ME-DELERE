// A monochrome landscape drawn on a fixed logical pixel grid. All terrain is seeded.
export function drawRidge(canvas, tick = 0, pan = 0) {
  const W = 400,
    H = 256
  if (canvas.width !== W) canvas.width = W
  if (canvas.height !== H) canvas.height = H
  const c = canvas.getContext('2d', { alpha: false })
  let seed = 28905
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const int = (n) => Math.floor(random() * n)
  const box = (x, y, w = 1, h = 1, ink = 1) => {
    c.fillStyle = ink ? '#090909' : '#fff'
    c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
  }
  box(0, 0, W, H, 0)
  const line = (x, y, u, v, ink = 1, weight = 1) => {
    const n = Math.max(Math.abs(x - u), Math.abs(y - v), 1)
    for (let k = 0; k <= n; k++) box(x + ((u - x) * k) / n, y + ((v - y) * k) / n, weight, weight, ink)
  }
  const pattern = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
  const shade = (x, y, d) => pattern[(x & 3) + 4 * (y & 3)] < d
  function disk(x, y, r, ink) {
    for (let k = -r; k <= r; k++) {
      const d = Math.round(Math.sqrt(r * r - k * k))
      box(x - d, y + k, 2 * d + 1, 1, ink)
    }
  }
  // Drifting strata and a cut-out moon.
  const shift = Math.round(pan * 2)
  disk(145 + shift, 45, 21, 1)
  disk(153 + shift, 39, 20, 0)
  for (const [x, y, w] of [
    [4, 60, 90],
    [36, 35, 55],
    [158, 73, 68],
    [318, 60, 90],
    [106, 83, 50],
    [354, 39, 19],
  ]) {
    for (let k = 0; k < 5; k++) {
      const l = int(w / 2)
      const start = x + int(w - l) + shift
      for (let j = 0; j < l; j++) if ((j + k) % 2 || k === 2) box(start + j, y + 2 * k)
    }
  }
  function star(x, y, size) {
    box(x - size, y, size * 2 + 1)
    box(x, y - size, 1, size * 2 + 1)
    if (size > 2) {
      box(x - 1, y - 1, 3, 3)
      box(x, y, 1, 1, 0)
    }
  }
  for (const [x, y, r] of [
    [43, 26, 1],
    [84, 58, 2],
    [179, 22, 1],
    [213, 49, 3],
    [344, 17, 2],
    [364, 72, 1],
    [109, 16, 1],
    [243, 8, 1],
  ])
    star(x + shift, y, r)
  const bird = (x, y, w, k) => {
    const t = (tick + k) % 12,
      flap = t < 5 ? -2 : t < 7 ? -1 : t < 10 ? 1 : -1
    line(x - w, y + flap, x - 2, y - 1)
    line(x - 2, y - 1, x, y + 1)
    line(x, y + 1, x + 2, y - 1)
    line(x + 2, y - 1, x + w, y + flap)
  }
  bird(186 + shift, 54, 5, 4)
  bird(201 + shift, 62, 4, 0)
  bird(176 + shift, 65, 3, 1)
  // Build a broken mountain crest using octave displacement along the ridge.
  function height(points, roughness) {
    const result = []
    function split(x, a, x2, b, r) {
      if (x2 - x < 2) {
        result[x] = Math.round(a)
        result[x2] = Math.round(b)
        return
      }
      const m = Math.floor((x + x2) / 2),
        h = (a + b) / 2 + (random() - 0.5) * r
      split(x, a, m, h, r * 0.64)
      split(m, h, x2, b, r * 0.64)
    }
    for (let i = 1; i < points.length; i++) split(...points[i - 1], ...points[i], roughness)
    return result
  }
  function mountains(points, density, rough) {
    const crest = height(points, rough)
    const noise = height(
      [
        [0, 0],
        [200, 2],
        [400, 0],
      ],
      10
    )
    for (let y = 53; y < 175; y++) {
      for (let x = 0; x < W; x++) {
        if (y < crest[x]) continue
        const depth = y - crest[x]
        const i = Math.max(6, Math.min(394, Math.floor(x + (y - 110) * 0.59 + noise[y * 2] * 0.7)))
        const blackSlope = crest[i + 5] - crest[i - 5]
        const blade = crest[i + 1] - crest[i - 1]
        const value = blackSlope * 1.1 + blade * 2.2 + noise[i] * 0.4
        let d = depth === 0 ? 12 : depth === 1 ? 6 : 1
        if (depth > 1) d += Math.max(0, Math.min(density, value * 1.65 + depth / 7 - 3))
        if (y > 125) d *= Math.max(0.15, (166 - y) / 40)
        box(x, y, 1, 1, shade(x, y, d))
      }
    }
  }
  mountains(
    [
      [0, 100],
      [44, 85],
      [68, 103],
      [98, 79],
      [124, 102],
      [147, 92],
      [161, 110],
      [200, 90],
      [222, 99],
      [263, 73],
      [286, 91],
      [345, 77],
      [382, 87],
      [400, 70],
    ],
    6,
    14
  )
  mountains(
    [
      [0, 90],
      [21, 99],
      [56, 69],
      [66, 84],
      [73, 81],
      [104, 117],
      [116, 109],
      [161, 136],
      [191, 112],
      [202, 115],
      [238, 82],
      [255, 105],
      [278, 117],
      [315, 101],
      [351, 89],
      [361, 92],
      [400, 64],
    ],
    13,
    10
  )
  function sapling(x, y, h, ink = 1) {
    box(x, y - h, 1, h, ink)
    for (let k = 1; k <= h * 0.93; k += 2 + int(3)) {
      const d = Math.round(k * (0.09 + 0.14 * random()))
      for (let j = -d; j <= d; j++)
        box(x + j, y - h + k + Math.floor(Math.abs(j) * 0.7), 1, 1 + int(3), ink)
    }
  }
  function forest(points, base, size, tone) {
    const crest = height(points, 7)
    for (let x = 0; x < W; x++) {
      const bottom = base + Math.round(Math.sin(x / 30) * 2)
      if (crest[x] >= bottom) continue
      for (let y = crest[x]; y <= bottom; y++) box(x, y, 1, 1, shade(x, y, tone))
      if (int(2)) sapling(x, crest[x] + 2 + int(4), 3 + int(size))
    }
  }
  forest(
    [
      [0, 132],
      [69, 148],
      [131, 157],
      [185, 163],
      [221, 145],
      [294, 134],
      [400, 122],
    ],
    167,
    8,
    5
  )
  forest(
    [
      [0, 126],
      [43, 145],
      [80, 156],
      [113, 154],
      [159, 169],
      [193, 178],
      [238, 155],
      [313, 145],
      [400, 115],
    ],
    174,
    13,
    10
  )
  // Lake and the thin stepped moonlight trail.
  for (let y = 167; y < 256; y++) {
    const start = Math.max(0, 145 - 3 * (y - 175))
    for (let i = 0; i < 19; i++) {
      const x = int(400)
      if (x < start && y < 175) continue
      if (Math.abs(x - 143) < (y - 160) / 2 + int(12) && (x + y) % 4 !== 0) continue
      box(x, y, 1 + int(13))
    }
  }
  for (let j = 0; j < 120; j++) {
    const x = int(153)
    box(x, 172 + Math.round((152 - x) * random() * 0.24), int(23))
  }
  for (let x = 0; x < 124; x += 2 + int(4)) {
    const y = 181 - Math.round(x * 0.07)
    const h = Math.round((124 - x) * 0.28 * random()) + 4
    sapling(x, y, h)
  }
  for (let i = 0; i < 24; i++) {
    const x = int(202),
      y = 186 + int(69)
    if ((tick + i * 7) % 29 < 2) star(x, y, 1)
  }
  const cliff = height(
    [
      [0, 231],
      [42, 220],
      [71, 226],
      [121, 252],
      [144, 251],
      [172, 230],
      [188, 214],
      [209, 211],
      [229, 204],
      [264, 205],
      [280, 201],
      [309, 196],
      [337, 201],
      [371, 181],
      [400, 179],
    ],
    6
  )
  for (let x = 0; x < W; x++) {
    const y = cliff[x]
    box(x, y, 1, H - y)
    if (int(2)) box(x, y - int(4), 1, 5)
    if (x < 156 || x > 239) if (!int(4)) line(x, y, x + int(6) - 3, y - 2 - int(6))
    if (!int(5)) box(x, y + 1 + int(4), 1 + int(5), 1, 0)
  }
  for (let i = 0; i < 235; i++) {
    const x = int(W),
      y = cliff[x] + 5 + int(34),
      w = 1 + int(8)
    for (let j = 0; j < w; j++) if (int(3)) box(x - j, y + j + int(2), 1, 1 + int(4), 0)
  }
  for (const [x, h] of [
    [19, 48],
    [38, 24],
    [5, 39],
    [60, 32],
    [74, 22],
    [350, 46],
    [376, 68],
    [394, 81],
    [366, 35],
    [332, 20],
    [96, 15],
  ])
    sapling(x, cliff[x] + 1, h)
  // Asymmetric, wind-swept pine. Build each bough as a chain of needle clusters.
  const x0 = 286,
    base = 202,
    h = 177
  for (let j = 0; j < h; j++) {
    const d = Math.ceil(1 + j * 0.022)
    const x = x0 + Math.round(2 * Math.sin(j / 19))
    box(x - d, base - h + j, d * 2, 1)
    if (j > 120 && int(5)) box(x - d + 1, base - h + j, 1, 1, 0)
  }
  const pine = (x, y, dir, length, drop) => {
    const step = drop / length
    for (let k = 0; k < length; k++) {
      const px = x + k * dir,
        py = y + Math.floor(k * step + Math.sin(k / 7) * 1.5)
      const r = 1 + Math.floor((1 - k / length) * 5)
      box(px, py - r, 1, r + 1)
      if (!int(3)) {
        const len = 2 + int(6) + Math.round(r * 0.7)
        line(px, py, px + dir * len, py - len + int(5))
        for (let q = 0; q < len; q++) {
          const yy = py - q + int(3)
          box(px + dir * q, yy, dir * (1 + int(4)), 1 + int(4))
        }
      }
      if (!int(3)) box(px, py, 1, int(5) + 1)
      if (!int(13)) box(px, py - 3, dir * int(8), 1, 0)
    }
  }
  for (let j = 0; j < 14; j++) {
    const y = base - h + 8 + j * 10
    for (const dir of [-1, 1])
      pine(
        x0,
        y + int(4),
        dir,
        Math.floor(2 + j * (1.8 + random() * 2.36)),
        int(4) + Math.round(j * 0.92)
      )
  }
  for (let j = 0; j < 11; j++) line(x0, base - 8 + int(9), x0 + int(50) - 25, base + int(2))
  for (let j = 0; j < 27; j++) box(x0 + int(96) - 48, 40 + int(124), 2 + int(15), 1 + int(2), int(2))
  // A tiny traveller looking out across the water.
  const traveller = [
    '     #####    ',
    '    ##...##   ',
    '   ##.....##  ',
    '   #..##...#  ',
    '  #.####...#  ',
    '  ##.#.##..#  ',
    '  #######.##  ',
    '   #.....##   ',
    '   #######    ',
    '  ##.###.###  ',
    '  #..#.#.#.#  ',
    '  #.####.#.#  ',
    '  ###.####.#  ',
    '  ##.#######  ',
    '   ###.###    ',
    '   ##   ##    ',
    '  ###  ###    ',
  ]
  for (let y = 0; y < traveller.length; y++)
    for (let x = 0; x < traveller[y].length; x++) {
      const a = traveller[y][x]
      if (a !== ' ') box(207 + x, 194 + y, 1, 1, a === '#')
    }
  line(217, 202, 224, 200)
  line(224, 200, 229, 200 + Math.round(Math.sin(tick * 0.6)))
  for (let i = 0; i < 16; i++) {
    const x = (int(390) + tick * ((i % 3) + 1)) % 400,
      y = (int(173) + tick * ((i % 2) + 1)) % 192
    if (Math.abs(x - x0) > 24 && y > 42) box(x, y, i % 3 === 0 ? 2 : 1)
  }
}
