// The cassette as real geometry: an extruded, bevelled shell with an open window,
// two toothed reels on their own axles inside it, and ink contours drawn as black
// backing shapes and inverted hulls. Shading is stipple only; there are no lights.
import {
  BackSide,
  BoxGeometry,
  CanvasTexture,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  Path,
  PerspectiveCamera,
  PlaneGeometry,
  RepeatWrapping,
  RingGeometry,
  Scene,
  Shape,
  SRGBColorSpace,
  type Texture,
  LinearFilter,
  WebGLRenderer,
} from 'three'
import type { TapeFrame } from './transport'

export type CassetteScene = {
  /** Draw one frame. Tilt is added to the resting angle of the drawing, in radians. */
  update(frame: TapeFrame, tiltX: number, tiltY: number): void
  resize(): void
  dispose(): void
}

/** The resting pose of the supplied artwork: tipped clockwise, seen from the lower left. */
const POSE = { x: -0.36, y: 0.42, z: 0.03 }
const HALF_WIDTH = 51.5
const HALF_HEIGHT = 41
const FOV = 24
const TAU = Math.PI * 2

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function roundRect<T extends Path>(path: T, w: number, h: number, r: number, cx = 0, cy = 0): T {
  const radius = Math.min(r, Math.min(w, h) / 2 - 0.002)
  const x = cx - w / 2
  const y = cy - h / 2
  path.moveTo(x + radius, y)
  path.lineTo(x + w - radius, y)
  path.absarc(x + w - radius, y + radius, radius, -Math.PI / 2, 0, false)
  path.lineTo(x + w, y + h - radius)
  path.absarc(x + w - radius, y + h - radius, radius, 0, Math.PI / 2, false)
  path.lineTo(x + radius, y + h)
  path.absarc(x + radius, y + h - radius, radius, Math.PI / 2, Math.PI, false)
  path.lineTo(x, y + radius)
  path.absarc(x + radius, y + radius, radius, Math.PI, Math.PI * 1.5, false)
  return path
}
const pill = <T extends Path>(path: T, w: number, h: number, cx = 0, cy = 0) =>
  roundRect(path, w, h, h / 2, cx, cy)
const circle = (cx: number, cy: number, r: number) => new Path().absarc(cx, cy, r, 0, TAU, true)

function polygon<T extends Path>(path: T, points: [number, number][]): T {
  points.forEach(([x, y], i) => (i === 0 ? path.moveTo(x, y) : path.lineTo(x, y)))
  path.closePath()
  return path
}

export async function createCassetteScene(
  canvas: HTMLCanvasElement,
  options: { onLost: () => void }
): Promise<CassetteScene> {
  // the label is lettered in the site's typewriter face; wait for it so the texture is drawn once
  try {
    await Promise.race([
      document.fonts.load('64px "Special Elite"', 'NOLI ME DELERE'),
      new Promise((done) => setTimeout(done, 1500)),
    ])
  } catch {
    /* the fallback face is used */
  }

  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'low-power',
  })
  if (renderer.getContext().isContextLost()) {
    renderer.dispose()
    throw new Error('WebGL context unavailable')
  }
  renderer.setClearColor(0xffffff, 1)
  const anisotropy = renderer.capabilities.getMaxAnisotropy()

  const textures: Texture[] = []
  const materials: Material[] = []
  const geometries: { dispose(): void }[] = []

  function texture(
    size: [number, number],
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
    repeat?: number
  ) {
    const el = document.createElement('canvas')
    el.width = size[0]
    el.height = size[1]
    const ctx = el.getContext('2d')
    if (ctx) draw(ctx, size[0], size[1])
    const tex = new CanvasTexture(el)
    tex.colorSpace = SRGBColorSpace
    tex.anisotropy = anisotropy
    if (repeat) {
      // dots stay ink-black instead of averaging to grey
      tex.generateMipmaps = false
      tex.minFilter = LinearFilter
      tex.wrapS = tex.wrapT = RepeatWrapping
      tex.repeat.set(1 / repeat, 1 / repeat)
    }
    textures.push(tex)
    return tex
  }

  /** A tiling field of ink dots. `density` is the share of the surface that is ink. */
  function stipple(density: number, seed: number, ink = '#000', paper = '#fff') {
    return texture(
      [256, 256],
      (ctx, w, h) => {
        const next = rng(seed)
        ctx.fillStyle = paper
        ctx.fillRect(0, 0, w, h)
        ctx.fillStyle = ink
        const count = Math.round((density * w * h) / (Math.PI * 1.65 * 1.65))
        for (let i = 0; i < count; i++) {
          const x = next() * w
          const y = next() * h
          const r = 1.1 + next() * 1.1
          for (const dx of [-w, 0, w]) {
            for (const dy of [-h, 0, h]) {
              ctx.beginPath()
              ctx.arc(x + dx, y + dy, r, 0, TAU)
              ctx.fill()
            }
          }
        }
      },
      30
    )
  }

  function basic(params: ConstructorParameters<typeof MeshBasicMaterial>[0]) {
    const m = new MeshBasicMaterial(params)
    materials.push(m)
    return m
  }
  const ink = basic({ color: 0x000000 })
  const inkHull = basic({ color: 0x000000, side: BackSide })
  const paper = basic({ color: 0xffffff })
  const face = basic({ map: stipple(0.035, 11) })
  const plateFace = basic({ map: stipple(0.008, 12) })
  const floor = basic({ map: stipple(0.16, 13) })
  const side = basic({ map: stipple(0.4, 14) })
  const under = basic({ map: stipple(0.22, 15) })

  const model = new Group()

  function add<M extends Mesh | Group>(object: M, parent: Group = model): M {
    parent.add(object)
    return object
  }
  function extrude(
    shape: Shape,
    z0: number,
    z1: number,
    material: Material | Material[],
    bevel = 0,
    parent: Group = model
  ) {
    const geometry = new ExtrudeGeometry(shape, {
      depth: z1 - z0 - bevel * 2,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelOffset: -bevel,
      bevelSegments: 2,
      curveSegments: 20,
    })
    geometry.translate(0, 0, z0 + bevel)
    geometries.push(geometry)
    return add(new Mesh(geometry, material), parent)
  }
  function disc(
    radius: number,
    z0: number,
    z1: number,
    material: Material | Material[],
    parent: Group = model,
    x = 0,
    y = 0
  ) {
    const geometry = new CylinderGeometry(radius, radius, z1 - z0, 48)
    geometry.rotateX(Math.PI / 2)
    geometry.translate(x, y, (z0 + z1) / 2)
    geometries.push(geometry)
    return add(new Mesh(geometry, material), parent)
  }
  function box(
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    material: Material,
    parent: Group = model
  ) {
    const geometry = new BoxGeometry(w, h, d)
    geometries.push(geometry)
    const mesh = add(new Mesh(geometry, material), parent)
    mesh.position.set(x, y, z)
    return mesh
  }

  // ── shell: floor, walls and a lid with a real opening ─────────────────────
  const W = 100
  const H = 64
  const WINDOW = { w: 50, h: 13, y: 5 }
  const outline = () => roundRect(new Shape(), W, H, 5)

  const hull = extrude(outline(), -4.5, 4.5, inkHull, 0.5)
  hull.scale.set(1.022, 1.034, 1.22)

  extrude(outline(), -4.5, -3.5, [floor, side])
  const walls = outline()
  walls.holes.push(roundRect(new Path(), 92, 54, 3, 0, 1))
  extrude(walls, -3.5, 1.9, [face, side])
  const lid = outline()
  lid.holes.push(pill(new Path(), WINDOW.w, WINDOW.h, 0, WINDOW.y))
  extrude(lid, 1.9, 4.5, [face, side], 0.45)

  // ── raised label panel, its window frame and the ruled line ───────────────
  const opening = () => pill(new Path(), WINDOW.w + 1.2, WINDOW.h + 1.2, 0, WINDOW.y)
  const panelBack = roundRect(new Shape(), 83.8, 43.8, 3.9, 0, 3)
  panelBack.holes.push(opening())
  extrude(panelBack, 4.5, 5, ink)
  const panel = roundRect(new Shape(), 82, 42, 3, 0, 3)
  panel.holes.push(opening())
  extrude(panel, 4.5, 5.1, [plateFace, ink], 0.15)

  const innerRim = pill(new Shape(), WINDOW.w + 2.8, WINDOW.h + 2.8, 0, WINDOW.y)
  innerRim.holes.push(opening())
  extrude(innerRim, 5.1, 5.3, ink)
  const outerRim = pill(new Shape(), 60, 22, 0, WINDOW.y)
  outerRim.holes.push(pill(new Path(), 58.5, 20.5, 0, WINDOW.y))
  extrude(outerRim, 5.1, 5.25, ink)
  box(64, 0.7, 0.2, 0, 20.5, 5.2, ink)

  // stipple that gathers along the top edge and the right side of the panel, as in the drawing
  const shade = texture([1024, 524], (ctx, w, h) => {
    const next = rng(21)
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#000'
    const unit = w / 82
    for (let i = 0; i < 5200; i++) {
      const x = next() * w
      const y = next() * h
      const top = y / unit
      const right = (w - x) / unit
      const bottom = (h - y) / unit
      const weight =
        0.9 * Math.exp(-top / 2.6) +
        0.55 * Math.exp(-right / 3.2) +
        0.3 * Math.exp(-bottom / 2) * (x / w)
      if (next() > weight) continue
      ctx.beginPath()
      ctx.arc(x, y, 1.1 + next() * 1.3, 0, TAU)
      ctx.fill()
    }
  })
  const shadeMaterial = basic({ map: shade, transparent: true, depthWrite: false })
  const shadeGeometry = new PlaneGeometry(81, 41)
  geometries.push(shadeGeometry)
  const shadePlane = add(new Mesh(shadeGeometry, shadeMaterial))
  shadePlane.position.set(0, 3, 5.115)

  // ── the narrow label under the spools ─────────────────────────────────────
  const LABEL = { w: 74, h: 7.5, y: -11.5 }
  extrude(roundRect(new Shape(), LABEL.w + 1.5, LABEL.h + 1.5, 1.3, 0, LABEL.y), 5.1, 5.3, ink)
  extrude(roundRect(new Shape(), LABEL.w, LABEL.h, 0.8, 0, LABEL.y), 5.1, 5.45, [paper, ink])
  const lettering = texture([1024, 96], (ctx, w, h) => {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#000'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '64px "Special Elite", "Courier New", Courier, monospace'
    if ('letterSpacing' in ctx)
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '6px'
    ctx.lineWidth = 1.6
    ctx.strokeStyle = '#000'
    ctx.strokeText('NOLI ME DELERE', w / 2, h / 2 + 5)
    ctx.fillText('NOLI ME DELERE', w / 2, h / 2 + 5)
  })
  const letteringGeometry = new PlaneGeometry(72, 6.75)
  geometries.push(letteringGeometry)
  const letteringPlane = add(new Mesh(letteringGeometry, basic({ map: lettering })))
  letteringPlane.position.set(0, LABEL.y, 5.47)

  // ── lower trapezoid with its five holes ───────────────────────────────────
  extrude(
    polygon(new Shape(), [
      [-26.1, -18.1],
      [26.1, -18.1],
      [32.2, -29.3],
      [-32.2, -29.3],
    ]),
    4.5,
    5.75,
    ink
  )
  const trapezoid = polygon(new Shape(), [
    [-25, -18.9],
    [25, -18.9],
    [31, -29.3],
    [-31, -29.3],
  ])
  for (const [x, y] of [
    [0, -21.9],
    [-17, -26],
    [-9.5, -25.2],
    [9.5, -25.2],
    [17, -26],
  ] as const)
    trapezoid.holes.push(circle(x, y, 1.8))
  extrude(trapezoid, 4.5, 5.9, [face, side], 0.2)

  // ── head block along the bottom edge, with open tape ports ────────────────
  const block = new Shape()
  polygon(block, [
    [-31, -5.2],
    [31, -5.2],
    [31, 6.4],
    [-31, 6.4],
  ])
  for (const [x, w, z0, z1] of [
    [-20, 9, -2.8, 3.2],
    [-9.6, 3, -1, 1.8],
    [0, 10, -2.8, 3.2],
    [9.6, 3, -1, 1.8],
    [20, 9, -2.8, 3.2],
  ] as const) {
    block.holes.push(
      polygon(new Path(), [
        [x - w / 2, z0],
        [x + w / 2, z0],
        [x + w / 2, z1],
        [x - w / 2, z1],
      ])
    )
  }
  const blockGeometry = new ExtrudeGeometry(block, { depth: 3.4, bevelEnabled: false })
  blockGeometry.rotateX(Math.PI / 2)
  blockGeometry.translate(0, -29.2, 0)
  geometries.push(blockGeometry)
  add(new Mesh(blockGeometry, [under, face]))
  box(63.8, 4.6, 13.2, 0, -30.9, 0.6, inkHull)
  box(60, 1.2, 9.6, 0, -31.7, 0.4, ink) // the tape seen through the ports, just inside the block
  box(4.4, 0.5, 2.6, 0, -32.2, 0.2, paper) // pressure pad
  box(62.4, 0.3, 0.3, 0, -32.6, 6.4, ink) // inked edges of the block
  box(0.45, 3.4, 0.45, -31, -30.9, 6.4, ink)
  box(0.45, 3.4, 0.45, 31, -30.9, 6.4, ink)

  // ── screws ────────────────────────────────────────────────────────────────
  const turn = rng(31)
  for (const [x, y] of [
    [-45.6, 27.4],
    [45.6, 27.4],
    [-45.6, -27.4],
    [45.6, -27.4],
  ] as const) {
    const screw = add(new Group())
    screw.position.set(x, y, 0)
    disc(2.25, 4.4, 4.75, ink, screw)
    disc(1.7, 4.4, 5.1, [ink, paper, ink], screw)
    const slots = add(new Group(), screw)
    slots.position.z = 5.12
    slots.rotation.z = turn() * Math.PI
    box(2.7, 0.5, 0.1, 0, 0, 0, ink, slots)
    box(0.5, 2.7, 0.1, 0, 0, 0, ink, slots)
  }

  // ── reels: tape pack, toothed hub and marks, each on its own axle ─────────
  const tapeTop = texture([512, 512], (ctx, w) => {
    const next = rng(41)
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, w)
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'
    ctx.lineWidth = 1.2
    for (let r = 40; r < w / 2; r += 13 + next() * 9) {
      ctx.beginPath()
      ctx.arc(w / 2, w / 2, r, next() * TAU, next() * TAU + 1.2 + next() * 2.4)
      ctx.stroke()
    }
    ctx.fillStyle = '#fff'
    for (let i = 0; i < 620; i++) {
      const a = next() * TAU
      const r = Math.sqrt(next()) * (w / 2)
      ctx.beginPath()
      ctx.arc(w / 2 + Math.cos(a) * r, w / 2 + Math.sin(a) * r, 0.9 + next() * 1.9, 0, TAU)
      ctx.fill()
    }
  })
  const packTop = basic({ map: tapeTop })
  const packGeometry = new CylinderGeometry(1, 1, 3.6, 72)
  packGeometry.rotateX(Math.PI / 2)
  geometries.push(packGeometry)

  const hubShape = new Shape().absarc(0, 0, 6, 0, TAU, false)
  const teeth = new Path()
  const TEETH = 6
  for (let k = 0; k < TEETH; k++) {
    const a = (k / TEETH) * TAU
    const step = TAU / TEETH
    const points: [number, number][] = []
    for (let i = 0; i <= 5; i++) points.push([4.2, a + step * 0.56 * (i / 5)]) // root arc
    points.push([2.9, a + step * 0.66], [2.9, a + step * 0.9]) // one tooth
    for (const [r, angle] of points) {
      const x = Math.cos(angle) * r
      const y = Math.sin(angle) * r
      if (k === 0 && r === 4.2 && angle === a) teeth.moveTo(x, y)
      else teeth.lineTo(x, y)
    }
  }
  teeth.closePath()
  hubShape.holes.push(teeth)

  function reel(x: number, marks: (group: Group) => void) {
    const axle = add(new Group())
    axle.position.set(x, WINDOW.y, 0)
    const pack = add(new Mesh(packGeometry, [ink, packTop, ink]), axle)
    pack.position.z = -1.4
    disc(6.55, 0.42, 0.6, ink, axle)
    extrude(hubShape, -3, 1.25, [paper, ink], 0, axle)
    const top = add(new Group(), axle)
    top.position.z = 1.27
    marks(top)
    return { axle, pack }
  }
  function flat(geometry: RingGeometry, parent: Group) {
    geometries.push(geometry)
    return add(new Mesh(geometry, ink), parent)
  }
  // left hub: three round index dots; right hub: one wedge and a broken band
  const supply = reel(-15, (top) => {
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU + 0.5
      const dot = flat(new RingGeometry(0, 0.55, 20), top)
      dot.position.set(Math.cos(a) * 5.1, Math.sin(a) * 5.1, 0)
    }
  })
  const takeup = reel(15, (top) => {
    flat(new RingGeometry(4.45, 5.75, 16, 1, 0.2, 0.62), top)
    flat(new RingGeometry(4.95, 5.3, 24, 1, 2.2, 1.5), top)
    flat(new RingGeometry(4.95, 5.3, 24, 1, 4.3, 1.5), top)
  })

  // ── stage ─────────────────────────────────────────────────────────────────
  const pivot = new Group()
  pivot.rotation.order = 'ZXY'
  model.position.set(0, 0.6, 0)
  pivot.add(model)
  const scene = new Scene()
  scene.add(pivot)
  const camera = new PerspectiveCamera(FOV, 1, 10, 2000)

  function resize() {
    const width = Math.max(1, canvas.clientWidth)
    const height = Math.max(1, canvas.clientHeight)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    const tan = Math.tan((FOV * Math.PI) / 360)
    // the cassette spans about 86% of the stage width unless the stage is too short for that
    camera.position.set(
      0,
      0,
      Math.max(HALF_WIDTH / (0.86 * tan * camera.aspect), HALF_HEIGHT / (0.86 * tan))
    )
    camera.updateProjectionMatrix()
  }

  let disposed = false
  const onLost = (event: Event) => {
    event.preventDefault()
    if (!disposed) options.onLost()
  }
  canvas.addEventListener('webglcontextlost', onLost)
  resize()

  return {
    update(frame, tiltX, tiltY) {
      if (disposed) return
      supply.axle.rotation.z = frame.supplyAngle
      takeup.axle.rotation.z = frame.takeupAngle
      supply.pack.scale.set(frame.supplyRadius, frame.supplyRadius, 1)
      takeup.pack.scale.set(frame.takeupRadius, frame.takeupRadius, 1)
      pivot.rotation.set(POSE.x + tiltX, POSE.y + tiltY, POSE.z)
      renderer.render(scene, camera)
    },
    resize,
    dispose() {
      if (disposed) return
      disposed = true
      canvas.removeEventListener('webglcontextlost', onLost)
      geometries.forEach((g) => g.dispose())
      materials.forEach((m) => m.dispose())
      textures.forEach((t) => t.dispose())
      renderer.dispose()
    },
  }
}
