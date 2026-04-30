import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export interface YurtHotspot {
  name: string
  nameLocal: string
  description: string
}

export interface YurtData {
  group: THREE.Group
  hotspots: Array<{ mesh: THREE.Mesh; info: YurtHotspot }>
  radius: number
  doorAngle: number // atan2(dx,dz) convention: 0 = door faces +Z
  yurtName: string
  yurtDescription: string
  fireLights: THREE.PointLight[]
}

// Door opens toward +Z (Three.js cylinder theta = π)
const DOOR_HALF         = 0.32
const DOOR_THETA        = Math.PI
const WALL_THETA_START  = DOOR_THETA + DOOR_HALF
const WALL_THETA_LENGTH = Math.PI * 2 - DOOR_HALF * 2

// ── Low-level helpers ─────────────────────────────────────────────────────────

/**
 * CylinderGeometry segment between two world-space points, pre-baked into
 * the geometry so it can be merged with mergeGeometries().
 */
function segGeo(a: THREE.Vector3, b: THREE.Vector3, r: number, segs = 4): THREE.BufferGeometry {
  const ab  = b.clone().sub(a)
  const len = ab.length()
  if (len < 1e-6) return new THREE.CylinderGeometry(r, r, 1e-4, segs)
  const geo = new THREE.CylinderGeometry(r, r, len, segs)
  const q   = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), ab.normalize())
  const m   = new THREE.Matrix4().makeRotationFromQuaternion(q)
  m.setPosition(a.clone().add(b).multiplyScalar(0.5))
  geo.applyMatrix4(m)
  return geo
}

// ── Kerege — diamond lattice wall ────────────────────────────────────────────

function buildKerege(group: THREE.Group, R: number, wallH: number, color: number) {
  const mat  = new THREE.MeshStandardMaterial({ color, roughness: 0.55 })
  const N    = 14      // cells around wall arc
  const M    = 5       // cells vertically
  const r    = 0.016   // strip radius
  const da   = WALL_THETA_LENGTH / N
  const dy   = wallH / M

  const node = (i: number, j: number): THREE.Vector3 => {
    const ang = WALL_THETA_START + i * da
    return new THREE.Vector3(
      (R + 0.01) * Math.sin(ang),
      j * dy,
      -(R + 0.01) * Math.cos(ang)
    )
  }

  const geos: THREE.BufferGeometry[] = []
  // "/" diagonals: (i,j) → (i+1,j+1)
  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++)
      geos.push(segGeo(node(i, j), node(i + 1, j + 1), r))
  // "\" diagonals: (i+1,j) → (i,j+1)
  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++)
      geos.push(segGeo(node(i + 1, j), node(i, j + 1), r))

  const merged = mergeGeometries(geos, false)
  geos.forEach(g => g.dispose())
  if (merged) group.add(new THREE.Mesh(merged, mat))
}

// ── Horizontal colour bands ──────────────────────────────────────────────────

function buildColorBands(
  group: THREE.Group,
  R: number,
  yStart: number,
  yEnd: number,
  colors: number[]
) {
  const n     = colors.length
  const bandH = (yEnd - yStart) / n
  for (let i = 0; i < n; i++) {
    const mat  = new THREE.MeshStandardMaterial({ color: colors[i], roughness: 0.5 })
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(R + 0.03, R + 0.03, bandH, 64, 1, true, WALL_THETA_START, WALL_THETA_LENGTH),
      mat
    )
    band.position.y = yStart + (i + 0.5) * bandH
    group.add(band)
  }
}

// ── Hanging fringe / tassels ─────────────────────────────────────────────────

function buildFringe(
  group: THREE.Group,
  R: number,
  yTop: number,
  color: number,
  count: number,
  len: number
) {
  const mat  = new THREE.MeshStandardMaterial({ color, roughness: 0.9 })
  const da   = WALL_THETA_LENGTH / count
  const geos: THREE.BufferGeometry[] = []

  for (let i = 0; i < count; i++) {
    const ang = WALL_THETA_START + (i + 0.5) * da
    const x   = (R + 0.03) * Math.sin(ang)
    const z   = -(R + 0.03) * Math.cos(ang)
    geos.push(segGeo(
      new THREE.Vector3(x, yTop, z),
      new THREE.Vector3(x, yTop - len, z),
      0.012, 3
    ))
  }

  const merged = mergeGeometries(geos, false)
  geos.forEach(g => g.dispose())
  if (merged) group.add(new THREE.Mesh(merged, mat))
}

// ── Roof ropes ────────────────────────────────────────────────────────────────

function buildRoofRopes(group: THREE.Group, R: number, wallH: number, Hr: number, color: number) {
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.8 })
  for (let i = 1; i <= 3; i++) {
    const t     = i / 4
    const coneR = R * (1 - t)
    const ring  = new THREE.Mesh(new THREE.TorusGeometry(coneR, 0.025, 5, 48), mat)
    ring.rotation.x = Math.PI / 2
    ring.position.y = wallH + Hr * t
    group.add(ring)
  }
}

// ── Detailed tunduk / shangrak ────────────────────────────────────────────────

function buildDetailedTunduk(
  group: THREE.Group,
  outerR: number,
  innerHubR: number,
  y: number,
  ringColor: number,
  spokeColor: number,
  accentColors: number[],
  spokeCount: number
) {
  const ringMat  = new THREE.MeshStandardMaterial({ color: ringColor, roughness: 0.45, metalness: 0.05 })
  const spokeMat = new THREE.MeshStandardMaterial({ color: spokeColor, roughness: 0.55 })

  // Outer ring
  const outerRing = new THREE.Mesh(new THREE.TorusGeometry(outerR, 0.055, 8, 56), ringMat)
  outerRing.rotation.x = Math.PI / 2
  outerRing.position.y = y
  outerRing.castShadow = true
  group.add(outerRing)

  // Inner hub ring
  const hubRing = new THREE.Mesh(new THREE.TorusGeometry(innerHubR, 0.04, 6, 24), ringMat)
  hubRing.rotation.x = Math.PI / 2
  hubRing.position.y = y
  group.add(hubRing)

  // Spokes (merged)
  const spokeGeos: THREE.BufferGeometry[] = []
  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2
    spokeGeos.push(segGeo(
      new THREE.Vector3(Math.sin(a) * innerHubR, y, Math.cos(a) * innerHubR),
      new THREE.Vector3(Math.sin(a) * (outerR - 0.06), y, Math.cos(a) * (outerR - 0.06)),
      0.018, 4
    ))
  }
  const mergedSpokes = mergeGeometries(spokeGeos, false)
  spokeGeos.forEach(g => g.dispose())
  if (mergedSpokes) group.add(new THREE.Mesh(mergedSpokes, spokeMat))

  // Coloured accent arcs between spokes
  const n          = accentColors.length
  const accentStep = (Math.PI * 2) / n
  for (let i = 0; i < n; i++) {
    const mat = new THREE.MeshStandardMaterial({ color: accentColors[i], roughness: 0.6 })
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(outerR * 0.68, 0.028, 5, 16, accentStep * 0.84),
      mat
    )
    arc.rotation.x = Math.PI / 2
    arc.rotation.y = i * accentStep
    arc.position.y = y
    group.add(arc)
  }
}

// ── Roof rafters (uuk) ────────────────────────────────────────────────────────

function buildRafters(
  group: THREE.Group,
  tundukR: number,
  wallR: number,
  wallH: number,
  roofH: number,
  count: number,
  color: number
) {
  const mat  = new THREE.MeshStandardMaterial({ color, roughness: 0.6 })
  const topY = wallH + roofH - 0.14
  const botY = wallH
  const geos: THREE.BufferGeometry[] = []

  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2
    geos.push(segGeo(
      new THREE.Vector3(Math.sin(a) * (tundukR - 0.05), topY, Math.cos(a) * (tundukR - 0.05)),
      new THREE.Vector3(Math.sin(a) * (wallR + 0.04),   botY, Math.cos(a) * (wallR + 0.04)),
      0.022, 4
    ))
  }

  const merged = mergeGeometries(geos, false)
  geos.forEach(g => g.dispose())
  if (merged) {
    const mesh = new THREE.Mesh(merged, mat)
    mesh.castShadow = true
    group.add(mesh)
  }
}

// ── Door assembly ─────────────────────────────────────────────────────────────

function buildDoorAssembly(
  group: THREE.Group,
  wallR: number,
  doorW: number,
  doorH: number,
  woodColor: number,
  accentColor: number
) {
  const woodMat   = new THREE.MeshStandardMaterial({ color: woodColor, roughness: 0.5 })
  const accentMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.45 })
  const goldMat   = new THREE.MeshStandardMaterial({ color: 0xD4A020, roughness: 0.4 })
  const z         = wallR + 0.01

  // Top beam
  const top = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.28, 0.12, 0.12), woodMat)
  top.position.set(0, doorH + 0.06, z)
  top.castShadow = true
  group.add(top)

  // Painted stripes on top beam
  for (let ci = 0; ci < 3; ci++) {
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(doorW + 0.28, 0.026, 0.02),
      ci % 2 === 0 ? accentMat : goldMat
    )
    stripe.position.set(0, doorH + 0.09 - ci * 0.05, z + 0.062)
    group.add(stripe)
  }

  // Side posts
  for (const side of [-1, 1] as const) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, doorH + 0.1, 0.12), woodMat)
    post.position.set(side * (doorW / 2 + 0.07), doorH / 2, z)
    post.castShadow = true
    group.add(post)

    const postStripe = new THREE.Mesh(new THREE.BoxGeometry(0.04, doorH * 0.72, 0.02), accentMat)
    postStripe.position.set(side * (doorW / 2 + 0.07), doorH / 2, z + 0.07)
    group.add(postStripe)
  }

  // Step threshold
  const step = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.1, 0.1, 0.28), woodMat)
  step.position.set(0, 0.05, z + 0.06)
  group.add(step)

  // Dark interior backing
  const back = new THREE.Mesh(
    new THREE.PlaneGeometry(doorW - 0.04, doorH - 0.04),
    new THREE.MeshStandardMaterial({ color: 0x080402, roughness: 1, side: THREE.DoubleSide })
  )
  back.position.set(0, doorH / 2, z - 0.07)
  back.rotation.y = Math.PI
  group.add(back)

  // Felt curtain — pushed to one side as if door is open
  const curtainMat = new THREE.MeshStandardMaterial({
    color: 0xB82018,
    roughness: 0.9,
    side: THREE.DoubleSide,
  })
  const curtain = new THREE.Mesh(new THREE.PlaneGeometry(doorW * 0.56, doorH * 0.82), curtainMat)
  curtain.position.set(doorW * 0.18, doorH * 0.49, z - 0.05)
  curtain.rotation.y = 0.22
  group.add(curtain)
}

// ── Chiy inner reed lining ────────────────────────────────────────────────────

function buildChiyLining(group: THREE.Group, R: number, wallH: number) {
  const N    = 48
  const r    = R - 0.08
  const da   = WALL_THETA_LENGTH / N
  const geosA: THREE.BufferGeometry[] = []
  const geosB: THREE.BufferGeometry[] = []

  for (let i = 0; i < N; i++) {
    const ang    = WALL_THETA_START + (i + 0.5) * da
    const stripW = r * da * 1.04
    const geo    = new THREE.BoxGeometry(stripW, wallH * 1.02, 0.022)
    // Rotate so strip face is tangent to the cylinder
    const m = new THREE.Matrix4()
    m.makeRotationY(-ang)
    m.setPosition(r * Math.sin(ang), wallH / 2, -r * Math.cos(ang))
    geo.applyMatrix4(m)
    if (i % 2 === 0) geosA.push(geo)
    else geosB.push(geo)
  }

  const matA    = new THREE.MeshStandardMaterial({ color: 0xBE9050, roughness: 0.9 })
  const matB    = new THREE.MeshStandardMaterial({ color: 0x7A4A1A, roughness: 0.9 })
  const mergedA = mergeGeometries(geosA, false)
  geosA.forEach(g => g.dispose())
  if (mergedA) group.add(new THREE.Mesh(mergedA, matA))

  const mergedB = mergeGeometries(geosB, false)
  geosB.forEach(g => g.dispose())
  if (mergedB) group.add(new THREE.Mesh(mergedB, matB))
}

// ── Wall hangings (tush kiyiz / shyrdak) ─────────────────────────────────────

function buildWallHangings(
  group: THREE.Group,
  R: number,
  wallH: number,
  bgColor: number,
  stripeColors: number[]
) {
  const r = R - 0.14

  // Place a PlaneGeometry panel on the interior wall at cylinder angle `ang`
  // rotation.y = -ang orients the front face (+Z) to face inward
  const placePanel = (ang: number, w: number, h: number, yC: number, color: number) => {
    const mat  = new THREE.MeshStandardMaterial({ color, roughness: 0.88 })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat)
    mesh.position.set(r * Math.sin(ang), yC, -r * Math.cos(ang))
    mesh.rotation.y = -ang
    group.add(mesh)
  }

  // Main tush kiyiz — back wall (ang=0 → at -Z, facing interior/+Z toward door)
  const backAng = 0
  const panelW  = R * 0.9
  const panelH  = wallH * 0.78
  const yC      = wallH * 0.48
  placePanel(backAng, panelW, panelH, yC, bgColor)

  const nS = stripeColors.length
  const sH = panelH / nS
  for (let i = 0; i < nS; i++) {
    placePanel(backAng, panelW * 0.86, sH * 0.82, yC - panelH / 2 + (i + 0.5) * sH, stripeColors[i])
  }

  // Two side panels at quarter-points along the wall
  for (const ang of [
    WALL_THETA_START + WALL_THETA_LENGTH * 0.27,
    WALL_THETA_START + WALL_THETA_LENGTH * 0.73,
  ]) {
    const sw  = R * 0.52
    const sh  = wallH * 0.64
    const syC = wallH * 0.42
    placePanel(ang, sw, sh, syC, bgColor)
    for (let i = 0; i < Math.min(3, nS); i++) {
      placePanel(ang, sw * 0.82, sh * 0.2, syC - sh * 0.28 + i * sh * 0.22, stripeColors[i])
    }
  }
}

// ── Interior furnishings ──────────────────────────────────────────────────────
//   accent1 = primary rug / textile color  (RED for Kyrgyz, ORANGE for Kazakh)
//   accent2 = secondary color             (BLUE for both)

function buildInteriorFurnishings(
  group: THREE.Group, R: number, wallH: number,
  woodColor: number, accent1: number, accent2: number
) {
  const woodMat = new THREE.MeshStandardMaterial({ color: woodColor, roughness: 0.7 })

  // ─ Shyrdak / tekemet carpet overlay (on top of circular rug) ────────────
  // 8 alternating pie wedges in accent1 / cream — creates spinning shyrdak look
  for (let i = 0; i < 8; i++) {
    const color = i % 2 === 0 ? accent1 : 0xF5EDD0
    const wedge = new THREE.Mesh(
      new THREE.CircleGeometry(R * 0.60, 8, (i / 8) * Math.PI * 2, Math.PI / 4),
      new THREE.MeshStandardMaterial({ color, roughness: 0.9 })
    )
    wedge.rotation.x = -Math.PI / 2
    wedge.position.y = 0.022
    group.add(wedge)
  }

  // Border band
  const borderRing = new THREE.Mesh(
    new THREE.RingGeometry(R * 0.61, R * 0.65, 48),
    new THREE.MeshStandardMaterial({ color: accent2, roughness: 0.9 })
  )
  borderRing.rotation.x = -Math.PI / 2
  borderRing.position.y = 0.023
  group.add(borderRing)

  // 4 dot medallions at compass points
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4
    const cx = Math.sin(a) * R * 0.39
    const cz = Math.cos(a) * R * 0.39

    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(R * 0.072, 10),
      new THREE.MeshStandardMaterial({ color: accent2, roughness: 0.9 })
    )
    dot.rotation.x = -Math.PI / 2
    dot.position.set(cx, 0.025, cz)
    group.add(dot)

    const inner = new THREE.Mesh(
      new THREE.CircleGeometry(R * 0.032, 8),
      new THREE.MeshStandardMaterial({ color: 0xF5EDD0, roughness: 0.9 })
    )
    inner.rotation.x = -Math.PI / 2
    inner.position.set(cx, 0.026, cz)
    group.add(inner)
  }

  // Central medallion
  const medallion = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.13, 12),
    new THREE.MeshStandardMaterial({ color: accent2, roughness: 0.9 })
  )
  medallion.rotation.x = -Math.PI / 2
  medallion.position.y = 0.027
  group.add(medallion)

  const innerMed = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.055, 10),
    new THREE.MeshStandardMaterial({ color: 0xF5EDD0, roughness: 0.9 })
  )
  innerMed.rotation.x = -Math.PI / 2
  innerMed.position.y = 0.028
  group.add(innerMed)

  // ─ Tor (raised guest platform) at back of yurt ──────────────────────────
  const torW = R * 1.05
  const torD = R * 0.36
  const torH = 0.16
  const torZ = -(R - torD * 0.5 - 0.22)

  const torMesh = new THREE.Mesh(new THREE.BoxGeometry(torW, torH, torD), woodMat)
  torMesh.position.set(0, torH / 2, torZ)
  torMesh.receiveShadow = true
  group.add(torMesh)

  // Rolled quilts on tor (right side)
  const quiltColors = [0xA0200F, 0x1A4A8C]
  for (let i = 0; i < 2; i++) {
    const mat   = new THREE.MeshStandardMaterial({ color: quiltColors[i], roughness: 0.95 })
    const quilt = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, torW * 0.38, 8), mat)
    quilt.rotation.z = Math.PI / 2
    quilt.position.set(torW * (i === 0 ? 0.15 : 0.36), torH + 0.16, torZ)
    group.add(quilt)
  }

  // Pillows on tor
  const pillowMat = new THREE.MeshStandardMaterial({ color: 0xD09028, roughness: 0.9 })
  for (let i = 0; i < 3; i++) {
    const pillow = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.22), pillowMat)
    pillow.position.set((i - 1) * 0.33, torH + 0.06, torZ + 0.06)
    group.add(pillow)
  }

  // Sandyk (painted chest) on tor — right side
  const chestMat = new THREE.MeshStandardMaterial({ color: 0x5A2C10, roughness: 0.6 })
  const chest    = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.36, 0.34), chestMat)
  chest.position.set(torW * 0.38, torH + 0.18, torZ)
  chest.castShadow = true
  group.add(chest)

  const lid = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.055, 0.34), chestMat)
  lid.position.set(torW * 0.38, torH + 0.36 + 0.028, torZ - 0.1)
  lid.rotation.x = -0.3
  group.add(lid)

  const chestFront = new THREE.Mesh(
    new THREE.PlaneGeometry(0.4, 0.28),
    new THREE.MeshStandardMaterial({ color: 0xCC4010, roughness: 0.5 })
  )
  chestFront.position.set(torW * 0.38, torH + 0.18, torZ + 0.172)
  group.add(chestFront)

  // ─ Korpe stack — folded blankets on left side of tor ────────────────────
  const KORPE_COLORS = [accent1, accent2, 0xF0ECD0, accent1, 0xD09020] as const
  for (let k = 0; k < 5; k++) {
    const korpe = new THREE.Mesh(
      new THREE.BoxGeometry(torW * 0.34, 0.07, torD * 0.84),
      new THREE.MeshStandardMaterial({ color: KORPE_COLORS[k], roughness: 0.95 })
    )
    korpe.position.set(torW * -0.33, torH + 0.035 + k * 0.075, torZ)
    group.add(korpe)

    // Gold trim strip on front edge of each blanket
    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(torW * 0.34, 0.011, 0.028),
      new THREE.MeshStandardMaterial({ color: 0xD4A020, roughness: 0.7 })
    )
    trim.position.set(torW * -0.33, torH + 0.072 + k * 0.075, torZ + torD * 0.42 + 0.01)
    group.add(trim)
  }

  // ─ Dastarkhan — low round table with food spread ─────────────────────────
  const tblH = 0.28
  const tblX = -R * 0.44
  const tblZ = -R * 0.08

  const table = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.40, tblH, 8), woodMat)
  table.position.set(tblX, tblH / 2, tblZ)
  group.add(table)

  // White tablecloth disc
  const tablecloth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.42, 0.007, 8),
    new THREE.MeshStandardMaterial({ color: 0xF2EDD8, roughness: 0.92 })
  )
  tablecloth.position.set(tblX, tblH + 0.004, tblZ)
  group.add(tablecloth)

  // Teapot body (flattened sphere)
  const teapotMat = new THREE.MeshStandardMaterial({ color: 0x882211, roughness: 0.5 })
  const teapotBody = new THREE.Mesh(new THREE.SphereGeometry(0.092, 8, 6), teapotMat)
  teapotBody.scale.y = 0.76
  teapotBody.position.set(tblX, tblH + 0.071, tblZ)
  group.add(teapotBody)

  // Teapot lid
  const teapotLid = new THREE.Mesh(new THREE.SphereGeometry(0.036, 6, 4), teapotMat)
  teapotLid.scale.y = 0.52
  teapotLid.position.set(tblX, tblH + 0.143, tblZ)
  group.add(teapotLid)

  // Teapot spout — angled cylinder baked into world transform
  const spoutGeo = new THREE.CylinderGeometry(0.013, 0.022, 0.10, 5)
  const spoutM   = new THREE.Matrix4()
  spoutM.makeRotationZ(0.58)
  spoutM.setPosition(tblX + 0.088, tblH + 0.084, tblZ)
  spoutGeo.applyMatrix4(spoutM)
  group.add(new THREE.Mesh(spoutGeo, teapotMat))

  // 5 small cups around teapot
  const cupMat = new THREE.MeshStandardMaterial({ color: 0xD07830, roughness: 0.42 })
  for (let i = 0; i < 5; i++) {
    const ca  = (i / 5) * Math.PI * 2
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.025, 0.050, 6), cupMat)
    cup.position.set(tblX + Math.sin(ca) * 0.235, tblH + 0.025, tblZ + Math.cos(ca) * 0.235)
    group.add(cup)
  }

  // Naan bread (flat disk)
  const naan = new THREE.Mesh(
    new THREE.CylinderGeometry(0.108, 0.108, 0.022, 10),
    new THREE.MeshStandardMaterial({ color: 0xD4A060, roughness: 0.95 })
  )
  naan.position.set(tblX + 0.20, tblH + 0.011, tblZ + 0.14)
  group.add(naan)

  // 3 small fruit spheres
  const fruitMat = new THREE.MeshStandardMaterial({ color: 0xBB3822, roughness: 0.6 })
  for (let f = 0; f < 3; f++) {
    const fa    = (f / 3) * Math.PI * 2 + 0.6
    const fruit = new THREE.Mesh(new THREE.SphereGeometry(0.040, 6, 5), fruitMat)
    fruit.position.set(tblX - 0.17 + Math.sin(fa) * 0.055, tblH + 0.040, tblZ + Math.cos(fa) * 0.055)
    group.add(fruit)
  }

  // ─ Cooking tripod + pot ─────────────────────────────────────────────────
  const tX        = -R * 0.5
  const tZ        = -R * 0.48
  const tripodMat = new THREE.MeshStandardMaterial({ color: 0x181818, roughness: 0.8 })
  const tripGeos: THREE.BufferGeometry[] = []
  for (let i = 0; i < 3; i++) {
    const la = (i / 3) * Math.PI * 2
    tripGeos.push(segGeo(
      new THREE.Vector3(tX + Math.sin(la) * 0.3, 0, tZ + Math.cos(la) * 0.3),
      new THREE.Vector3(tX, 1.1, tZ),
      0.022, 4
    ))
  }
  const mergedTrip = mergeGeometries(tripGeos, false)
  tripGeos.forEach(g => g.dispose())
  if (mergedTrip) group.add(new THREE.Mesh(mergedTrip, tripodMat))

  const pot = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 8, 6),
    new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.7 })
  )
  pot.scale.y = 0.82
  pot.position.set(tX, 0.93, tZ)
  group.add(pot)

  // ─ Saddle on stand (men's side — right / +X) ────────────────────────────
  const sX        = R * 0.6
  const sZ        = R * 0.08
  const standGeos: THREE.BufferGeometry[] = []
  for (const [dx, dz] of [[-0.2, 0.15], [0.2, 0.15], [0, -0.22]] as [number, number][]) {
    standGeos.push(segGeo(
      new THREE.Vector3(sX + dx, 0, sZ + dz),
      new THREE.Vector3(sX, 0.64, sZ),
      0.024, 4
    ))
  }
  const mergedStand = mergeGeometries(standGeos, false)
  standGeos.forEach(g => g.dispose())
  if (mergedStand) group.add(new THREE.Mesh(mergedStand, woodMat))

  const saddle = new THREE.Mesh(
    new THREE.BoxGeometry(0.48, 0.12, 0.28),
    new THREE.MeshStandardMaterial({ color: 0x5A2C0A, roughness: 0.8 })
  )
  saddle.position.set(sX, 0.67, sZ)
  saddle.rotation.z = 0.06
  group.add(saddle)

  // ─ Pottery shelf (left / rear quadrant) ─────────────────────────────────
  const shX = -R * 0.70
  const shZ = -R * 0.40
  const shW = 0.76
  const shD = 0.22

  // Two horizontal planks
  for (let s = 0; s < 2; s++) {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(shW, 0.04, shD), woodMat)
    plank.position.set(shX, 0.46 + s * 0.44, shZ)
    group.add(plank)
  }

  // Vertical side supports
  const suppGeos: THREE.BufferGeometry[] = []
  for (const dx of [-shW / 2 + 0.03, shW / 2 - 0.03]) {
    suppGeos.push(segGeo(
      new THREE.Vector3(shX + dx, 0, shZ),
      new THREE.Vector3(shX + dx, 0.95, shZ),
      0.022, 4
    ))
  }
  const mergedSupp = mergeGeometries(suppGeos, false)
  suppGeos.forEach(g => g.dispose())
  if (mergedSupp) group.add(new THREE.Mesh(mergedSupp, woodMat))

  // 3 ceramic jugs on bottom shelf (y ≈ 0.50)
  const ceramicColors = [0xC06030, 0x884422, 0xB04020] as const
  for (let j = 0; j < 3; j++) {
    const jx   = shX + (j - 1) * 0.24
    const jy0  = 0.50
    const cMat = new THREE.MeshStandardMaterial({ color: ceramicColors[j], roughness: 0.52 })
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.082, 0.19, 8), cMat)
    body.position.set(jx, jy0 + 0.095, shZ)
    group.add(body)
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.052, 0.068, 8), cMat)
    neck.position.set(jx, jy0 + 0.224, shZ)
    group.add(neck)
  }

  // Glazed items on top shelf (y ≈ 0.94): tall vase + 2 bowls
  const glazedMat = new THREE.MeshStandardMaterial({ color: 0x2255AA, roughness: 0.3, metalness: 0.1 })
  for (let b = 0; b < 3; b++) {
    const bx = shX + (b - 1) * 0.24
    if (b === 1) {
      const vase = new THREE.Mesh(new THREE.SphereGeometry(0.082, 8, 6), glazedMat)
      vase.scale.y = 1.52
      vase.position.set(bx, 0.94 + 0.082, shZ)
      group.add(vase)
    } else {
      const bowl = new THREE.Mesh(
        new THREE.SphereGeometry(0.072, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.52),
        glazedMat
      )
      bowl.position.set(bx, 0.94 + 0.033, shZ)
      group.add(bowl)
    }
  }

  // ─ Hanging oil lamp from tunduk ─────────────────────────────────────────
  const lampY    = wallH + 0.45
  const chainMat = new THREE.MeshStandardMaterial({ color: 0x504030, roughness: 0.7 })
  const chain    = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.75, 4), chainMat)
  chain.position.set(0, lampY + 0.375, 0)
  group.add(chain)

  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 8, 5),
    new THREE.MeshStandardMaterial({
      color: 0xD09028,
      roughness: 0.4,
      metalness: 0.25,
      emissive: new THREE.Color(0xFFAA00),
      emissiveIntensity: 0.55,
    })
  )
  lamp.scale.y = 0.68
  lamp.position.set(0, lampY, 0)
  group.add(lamp)
}

// ── Firepit ───────────────────────────────────────────────────────────────────

function buildFirepit(group: THREE.Group): THREE.PointLight {
  // Stone ring
  const ring = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.34, 0.14, 12),
    new THREE.MeshStandardMaterial({ color: 0x3A3530, roughness: 0.95 })
  )
  ring.position.y = 0.07
  group.add(ring)

  // Ash bed
  const ash = new THREE.Mesh(
    new THREE.CircleGeometry(0.24, 12),
    new THREE.MeshStandardMaterial({ color: 0x888480, roughness: 1 })
  )
  ash.rotation.x = -Math.PI / 2
  ash.position.y = 0.142
  group.add(ash)

  // Crossed logs (merged)
  const logMat  = new THREE.MeshStandardMaterial({ color: 0x4A2A10, roughness: 0.9 })
  const logGeos: THREE.BufferGeometry[] = []
  for (let i = 0; i < 2; i++) {
    const a = (i / 2) * Math.PI
    logGeos.push(segGeo(
      new THREE.Vector3( Math.cos(a) * 0.28, 0.15,  Math.sin(a) * 0.28),
      new THREE.Vector3(-Math.cos(a) * 0.28, 0.15, -Math.sin(a) * 0.28),
      0.04, 5
    ))
  }
  const mergedLogs = mergeGeometries(logGeos, false)
  logGeos.forEach(g => g.dispose())
  if (mergedLogs) group.add(new THREE.Mesh(mergedLogs, logMat))

  // Embers
  const ember = new THREE.Mesh(
    new THREE.CircleGeometry(0.18, 12),
    new THREE.MeshStandardMaterial({
      color: 0xFF3300,
      emissive: new THREE.Color(0xFF2200),
      emissiveIntensity: 1.8,
      roughness: 1,
    })
  )
  ember.rotation.x = -Math.PI / 2
  ember.position.y = 0.155
  group.add(ember)

  // Flame cones
  const flameMat = new THREE.MeshStandardMaterial({
    color: 0xFF7700,
    emissive: new THREE.Color(0xFF5500),
    emissiveIntensity: 1.4,
    transparent: true,
    opacity: 0.82,
    roughness: 1,
  })
  for (let i = 0; i < 3; i++) {
    const fa    = (i / 3) * Math.PI * 2
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.28 + i * 0.04, 5), flameMat)
    flame.position.set(Math.sin(fa) * 0.08, 0.26, Math.cos(fa) * 0.08)
    group.add(flame)
  }
  const centerFlame = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.36, 5), flameMat)
  centerFlame.position.set(0, 0.3, 0)
  group.add(centerFlame)

  // Fire point light
  const fireLight = new THREE.PointLight(0xFF6633, 2.5, 8, 2)
  fireLight.position.set(0, 0.5, 0)
  group.add(fireLight)
  return fireLight
}

// ── Hotspot helper ────────────────────────────────────────────────────────────

function addHotspot(
  group: THREE.Group,
  hotspots: YurtData['hotspots'],
  pos: THREE.Vector3,
  name: string,
  nameLocal: string,
  description: string
) {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.55, 8, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  )
  mesh.position.copy(pos)
  group.add(mesh)
  hotspots.push({ mesh, info: { name, nameLocal, description } })
}

// ─── KYRGYZ YURT ─────────────────────────────────────────────────────────────

export function buildKyrgyzYurt(position: THREE.Vector3): YurtData {
  const group = new THREE.Group()

  const R    = 4.2    // wall radius — wider, imposing
  const Hw   = 1.58   // wall height — lower
  const Hr   = 3.1    // roof dome height — steep
  const Tr   = 0.82   // tunduk outer ring (very large — national symbol)
  const THub = 0.22   // tunduk hub ring radius

  const FELT  = 0xEEE8D5
  const WOOD  = 0x7B4510
  const RED   = 0xC01820
  const BLUE  = 0x1428A0
  const GREEN = 0x1A7A28
  const GOLD  = 0xD4A020

  // ── Floor ────────────────────────────────────────────────────────────────
  const floorM = new THREE.Mesh(
    new THREE.CircleGeometry(R - 0.05, 64),
    new THREE.MeshStandardMaterial({ color: 0x3D2B1A, roughness: 0.95 })
  )
  floorM.rotation.x = -Math.PI / 2
  floorM.receiveShadow = true
  group.add(floorM)

  // ── Felt wall ─────────────────────────────────────────────────────────────
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R, Hw, 72, 1, true, WALL_THETA_START, WALL_THETA_LENGTH),
    new THREE.MeshStandardMaterial({ color: FELT, roughness: 0.82, side: THREE.DoubleSide })
  )
  wall.position.y = Hw / 2
  wall.castShadow = true
  wall.receiveShadow = true
  group.add(wall)

  // ── Felt roof ─────────────────────────────────────────────────────────────
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(R + 0.06, Hr, 72, 1, true),
    new THREE.MeshStandardMaterial({ color: FELT, roughness: 0.78, side: THREE.DoubleSide })
  )
  roof.position.y = Hw + Hr / 2
  roof.castShadow = true
  group.add(roof)

  // ── Kerege diamond lattice ────────────────────────────────────────────────
  buildKerege(group, R, Hw, WOOD)

  // ── Colour bands — lower (wall base) and upper (wall-roof junction) ───────
  buildColorBands(group, R, 0.06, 0.44, [RED, BLUE, RED, GREEN])
  buildColorBands(group, R, Hw + 0.05, Hw + 0.34, [RED, GOLD, BLUE, RED])

  // ── Hanging fringe ────────────────────────────────────────────────────────
  buildFringe(group, R, 0.18, RED,  52, 0.12)
  buildFringe(group, R, 0.44, BLUE, 40, 0.07)

  // ── Roof binding ropes ────────────────────────────────────────────────────
  buildRoofRopes(group, R, Hw, Hr, WOOD)

  // ── Tunduk — large RED crown ring (Kyrgyz national symbol) ───────────────
  buildDetailedTunduk(
    group, Tr, THub, Hw + Hr - 0.12,
    RED, WOOD,
    [RED, 0xFFFFFF, BLUE, 0xFFFFFF, RED, 0xFFFFFF, BLUE, 0xFFFFFF],
    16
  )

  // ── Uuk rafters ────────────────────────────────────────────────────────
  buildRafters(group, Tr, R, Hw, Hr, 32, WOOD)

  // ── Outer vertical poles (visible kerege suggestion) ─────────────────────
  const poleGeos: THREE.BufferGeometry[] = []
  const poleMat = new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.7 })
  for (let i = 0; i < 18; i++) {
    const a    = (i / 18) * Math.PI * 2
    const diff = Math.abs(((a - DOOR_THETA + Math.PI * 3) % (Math.PI * 2)) - Math.PI)
    if (diff < DOOR_HALF + 0.1) continue
    poleGeos.push(segGeo(
      new THREE.Vector3(Math.sin(a) * (R + 0.03), 0,  -Math.cos(a) * (R + 0.03)),
      new THREE.Vector3(Math.sin(a) * (R + 0.03), Hw, -Math.cos(a) * (R + 0.03)),
      0.026, 4
    ))
  }
  const mergedPoles = mergeGeometries(poleGeos, false)
  poleGeos.forEach(g => g.dispose())
  if (mergedPoles) {
    const pm = new THREE.Mesh(mergedPoles, poleMat)
    pm.castShadow = true
    group.add(pm)
  }

  // ── Door assembly ─────────────────────────────────────────────────────────
  buildDoorAssembly(group, R, 0.92, 1.64, WOOD, RED)

  // ── Chiy inner reed lining ────────────────────────────────────────────────
  buildChiyLining(group, R, Hw)

  // ── Wall hangings ─────────────────────────────────────────────────────────
  buildWallHangings(group, R, Hw, RED, [GOLD, 0xF5F5F0, BLUE, GREEN, RED])

  // ── Interior furnishings ──────────────────────────────────────────────────
  buildInteriorFurnishings(group, R, Hw, WOOD, RED, BLUE)

  // ── Interior rugs ─────────────────────────────────────────────────────────
  const rug = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.72, 8),
    new THREE.MeshStandardMaterial({ color: 0xA0200F, roughness: 0.95 })
  )
  rug.rotation.x = -Math.PI / 2
  rug.position.y = 0.01
  group.add(rug)

  const innerRug = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.32, 8),
    new THREE.MeshStandardMaterial({ color: 0x1A4A8C, roughness: 0.95 })
  )
  innerRug.rotation.x = -Math.PI / 2
  innerRug.position.y = 0.02
  group.add(innerRug)

  // ── Firepit ───────────────────────────────────────────────────────────────
  const fireLight = buildFirepit(group)

  // ── Hotspots ──────────────────────────────────────────────────────────────
  const hotspots: YurtData['hotspots'] = []

  addHotspot(group, hotspots,
    new THREE.Vector3(0, Hw + Hr - 0.18, 0),
    'Crown Ring', 'Тундук (Tunduk)',
    'The sacred tunduk crowns every Kyrgyz yurt — a circular wooden ring open to the sky. Smoke escapes upward through it and sunlight streams in. Its radiating pattern represents the cosmos and has been chosen as the centerpiece of the national flag of Kyrgyzstan, making it a symbol of the entire nation.'
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(0, 0.25, 0),
    'Central Hearth', 'Ортосу (Ortosu)',
    'The hearth sits directly beneath the tunduk — smoke rises naturally to the sky. No one may step over the fire; this is an ancient prohibition. The fire is never fully extinguished, symbolizing continuity of the family line. Special foods are offered to the fire during celebrations and rites of passage.'
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(0, 1.0, R),
    'Yurt Door', 'Эшик (Eshik)',
    "A Kyrgyz yurt door faces east or south to welcome the morning sun. Doors are carved from walnut or apricot wood — the intricacy of carvings reveals the family's wealth and lineage. Guests bow slightly upon entering as a sign of respect, and no one may stand in the doorway, as this blocks the household's luck."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(R - 0.3, 0.85, 0),
    'Lattice Walls', 'Кереге (Kerege)',
    'The expandable wooden lattice forms the cylindrical base of the yurt. Made from flexible willow or birch, the kerege folds like a scissor trellis for transport by camel or horse. A standard Kyrgyz yurt has 4–8 kerege panels ("kanat" or wings). More wings meant greater wealth and social standing on the steppe.'
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(R * 0.45, 0.02, R * 0.28),
    'Shyrdak Carpet', 'Шырдак (Shyrdak)',
    "Shyrdak is the crown jewel of Kyrgyz felt craftsmanship. Two sheets of colored felt are cut simultaneously in mirror-image patterns — typically the iconic ram's horn (kochkor muiz) or spiraling cloudbursts — then swapped and stitched together. The interlocking pieces create bold geometric compositions in contrasting colors. Each shyrdak takes weeks to make and is treasured across generations as an irreplaceable family heirloom."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-R * 0.44, 0.42, -R * 0.08),
    'Dastarkhan', 'Дасторкон (Dastokon)',
    "The dastarkhan — literally 'spread tablecloth' — is the heart of Kyrgyz hospitality. Guests are seated around a low table laden with lepyoshka (round bread), kumiss (fermented mare's milk), shoro, and sweets. The most honored guest sits at the tor, opposite the door. Refusing offered food is considered impolite. The ritual of pouring tea for elders before oneself signals respect for the household hierarchy."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-R * 0.35, 0.42, -(R * 0.82 - 0.22)),
    'Sleeping Korpe', 'Көрпе (Körpe)',
    "The korpe is a padded quilted blanket that serves as both bedding and furniture. Stacks of korpe are displayed at the tor — the taller the pile and richer the embroidery, the wealthier the family. By day korpe are folded and stacked decoratively; by night spread as sleeping mats. A bride's korpe set is among the most treasured preparations for marriage, hand-stitched by the women of her family."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-R * 0.70, 0.72, -R * 0.40),
    'Ceramic Vessels', 'Кумуз Ыдыс (Kumuz Ydys)',
    "Nomadic pottery was acquired through trade with settled communities — precious cargo carried on horseback or camel. Clay pots, jugs, and bowls held kymyz (fermented mare's milk), ayran (yogurt drink), and grain. The blue-glazed vessels reflect Central Asian ceramic traditions shaped by Persian and Chinese influences. On the steppe, broken vessels were repaired rather than discarded — ceramics were too valuable to waste."
  )

  group.position.copy(position)

  return {
    group,
    hotspots,
    radius: R,
    doorAngle: 0,
    yurtName: 'Kyrgyz Yurt',
    yurtDescription: 'Боз Үй — Boz Üy',
    fireLights: [fireLight],
  }
}

// ─── KAZAKH YURT ─────────────────────────────────────────────────────────────

export function buildKazakhYurt(position: THREE.Vector3): YurtData {
  const group = new THREE.Group()

  const R    = 3.6    // wall radius — slightly smaller
  const Hw   = 1.95   // wall height — taller
  const Hr   = 2.3    // roof dome height — flatter
  const Tr   = 0.66   // shangrak outer ring radius
  const THub = 0.18   // shangrak hub ring radius

  const FELT   = 0xE8E0C8
  const WOOD   = 0x6B3A1F
  const ORANGE = 0xCC5500
  const GOLD   = 0xD4A020
  const BLUE   = 0x1A48A0
  const WHITE  = 0xF0ECD8

  // ── Floor ────────────────────────────────────────────────────────────────
  const floorM = new THREE.Mesh(
    new THREE.CircleGeometry(R - 0.05, 64),
    new THREE.MeshStandardMaterial({ color: 0x3D2B1A, roughness: 0.95 })
  )
  floorM.rotation.x = -Math.PI / 2
  floorM.receiveShadow = true
  group.add(floorM)

  // ── Felt wall ─────────────────────────────────────────────────────────────
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R, Hw, 72, 1, true, WALL_THETA_START, WALL_THETA_LENGTH),
    new THREE.MeshStandardMaterial({ color: FELT, roughness: 0.82, side: THREE.DoubleSide })
  )
  wall.position.y = Hw / 2
  wall.castShadow = true
  wall.receiveShadow = true
  group.add(wall)

  // ── Felt roof ─────────────────────────────────────────────────────────────
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(R + 0.06, Hr, 72, 1, true),
    new THREE.MeshStandardMaterial({ color: FELT, roughness: 0.78, side: THREE.DoubleSide })
  )
  roof.position.y = Hw + Hr / 2
  roof.castShadow = true
  group.add(roof)

  // ── Kerege ────────────────────────────────────────────────────────────────
  buildKerege(group, R, Hw, WOOD)

  // ── Colour bands — three rows (Kazakh have richer ornamental banding) ────
  buildColorBands(group, R, 0.06, 0.46, [ORANGE, GOLD, BLUE, WHITE])
  buildColorBands(group, R, Hw * 0.47, Hw * 0.56, [ORANGE, GOLD, ORANGE])
  buildColorBands(group, R, Hw + 0.05, Hw + 0.32, [ORANGE, GOLD, BLUE, ORANGE])

  // ── Fringe ────────────────────────────────────────────────────────────────
  buildFringe(group, R, 0.18, ORANGE, 48, 0.12)
  buildFringe(group, R, Hw * 0.47, BLUE, 38, 0.06)

  // ── Roof ropes ────────────────────────────────────────────────────────────
  buildRoofRopes(group, R, Hw, Hr, WOOD)

  // ── Shangrak — natural wood with coloured accents ─────────────────────────
  buildDetailedTunduk(
    group, Tr, THub, Hw + Hr - 0.12,
    WOOD, WOOD,
    [ORANGE, GOLD, BLUE, ORANGE, GOLD, BLUE],
    12
  )

  // ── Uuk rafters ────────────────────────────────────────────────────────
  buildRafters(group, Tr, R, Hw, Hr, 28, WOOD)

  // ── Outer vertical poles ─────────────────────────────────────────────────
  const poleGeos: THREE.BufferGeometry[] = []
  const poleMat = new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.7 })
  for (let i = 0; i < 16; i++) {
    const a    = (i / 16) * Math.PI * 2
    const diff = Math.abs(((a - DOOR_THETA + Math.PI * 3) % (Math.PI * 2)) - Math.PI)
    if (diff < DOOR_HALF + 0.1) continue
    poleGeos.push(segGeo(
      new THREE.Vector3(Math.sin(a) * (R + 0.03), 0,  -Math.cos(a) * (R + 0.03)),
      new THREE.Vector3(Math.sin(a) * (R + 0.03), Hw, -Math.cos(a) * (R + 0.03)),
      0.026, 4
    ))
  }
  const mergedPoles = mergeGeometries(poleGeos, false)
  poleGeos.forEach(g => g.dispose())
  if (mergedPoles) {
    const pm = new THREE.Mesh(mergedPoles, poleMat)
    pm.castShadow = true
    group.add(pm)
  }

  // ── Door assembly ─────────────────────────────────────────────────────────
  buildDoorAssembly(group, R, 0.88, 1.64, WOOD, ORANGE)

  // ── Chiy inner reed lining ────────────────────────────────────────────────
  buildChiyLining(group, R, Hw)

  // ── Wall hangings ─────────────────────────────────────────────────────────
  buildWallHangings(group, R, Hw, BLUE, [ORANGE, WHITE, GOLD, ORANGE, WHITE])

  // ── Interior furnishings ──────────────────────────────────────────────────
  buildInteriorFurnishings(group, R, Hw, WOOD, ORANGE, BLUE)

  // ── Interior rugs ─────────────────────────────────────────────────────────
  const rug = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.72, 8),
    new THREE.MeshStandardMaterial({ color: 0x2E5B8C, roughness: 0.95 })
  )
  rug.rotation.x = -Math.PI / 2
  rug.position.y = 0.01
  group.add(rug)

  const innerRug = new THREE.Mesh(
    new THREE.CircleGeometry(R * 0.32, 8),
    new THREE.MeshStandardMaterial({ color: ORANGE, roughness: 0.95 })
  )
  innerRug.rotation.x = -Math.PI / 2
  innerRug.position.y = 0.02
  group.add(innerRug)

  // ── Firepit ───────────────────────────────────────────────────────────────
  const fireLight = buildFirepit(group)

  // ── Hotspots ──────────────────────────────────────────────────────────────
  const hotspots: YurtData['hotspots'] = []

  addHotspot(group, hotspots,
    new THREE.Vector3(0, Hw + Hr - 0.18, 0),
    'Crown Ring', 'Шаңырақ (Shangrak)',
    'The shangrak is the most sacred object in a Kazakh household — the crown ring passed down through generations as a family heirloom. When a Kazakh man dies, his shangrak is placed at his grave. It represents the unbroken family lineage. "Raising a shangrak" is an idiom for founding a new family home.'
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(0, 0.25, 0),
    'Central Hearth', 'Ошақ (Oshak)',
    'The oshak (stone hearth) is the spiritual axis of Kazakh family life. Custom forbids walking between a person and the fire — this would break the connection between the person and their ancestors. The fire must never be fully extinguished. Important rites, blessings, and prayers to ancestors all take place here.'
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(0, 1.0, R),
    'Yurt Door', 'Есік (Esik)',
    'The Kazakh yurt door faces east to greet the sunrise. Door frames are boldly painted with orange, gold, and red geometric ornaments. Guests entering must bow their heads — the intentionally low doorway ensures everyone, regardless of status, enters with humility. This architectural choice encodes Kazakh egalitarian values.'
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-(R - 0.3), 0.85, 0),
    'Lattice Walls', 'Кереге (Kerege)',
    "The Kazakh kerege uses a steeper lattice angle than its Kyrgyz counterpart, producing taller walls suited to the colder Kazakh steppe. Wealthy families owned yurts with 10–12 kerege sections. The number of kerege became a standard measure of prestige. A bride's yurt was the most lavishly decorated possession a family owned."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(R * 0.45, 0.02, R * 0.28),
    'Tekemet Floor Mat', 'Текемет (Tekemet)',
    "The tekemet is a Kazakh flat felt mat — pressed rather than cut-and-interlocked like the Kyrgyz shyrdak. Geometric patterns emerge by layering dyed wool onto wet felt and pressing everything together as it dries. The result is a bold, unified design with rich earth tones. Large tekemets cover the entire yurt floor; smaller ones serve as seat cushions. Creating a tekemet is a communal activity — entire families work together."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-R * 0.44, 0.42, -R * 0.08),
    'Dastarkhan', 'Дастарқан (Dastarkhan)',
    "Kazakh hospitality revolves around the dastarkhan. The ritual always begins with tea (shay) poured into wide flat cups called pialas — shallow bowls that cool the tea quickly in the arid steppe climate. Guests are served in strict order of age. The centerpiece on feast days is beshbarmak — 'five fingers' — boiled meat over flat noodles eaten communally by hand. Leaving without eating is a serious breach of etiquette."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-R * 0.35, 0.42, -(R * 0.82 - 0.22)),
    'Sleeping Quarters', 'Жатын Орын (Jatyn Oryn)',
    "The sleeping area lines the kerege wall with stacked köp (thick felt blankets) and korpe (quilted blankets). A Kazakh woman's skill was judged partly by the height and arrangement of her folded bedding. Before sleep, beds are laid out facing the shangrak opening above. Honored guests always sleep in the tor — the place opposite the door — wrapped in the finest blankets the family owns."
  )
  addHotspot(group, hotspots,
    new THREE.Vector3(-R * 0.70, 0.72, -R * 0.40),
    'Tea Vessels', 'Ыдыс (Ydys)',
    "Tea culture is central to Kazakh social life. The blue-glazed ceramic vessels hold tea, kumiss, and shubat (fermented camel's milk). Tea is always poured into pialas — wide, flat cups — never tall glasses. A piala filled only halfway signals a warm invitation to stay longer; a piala filled to the brim means 'your time here is finished.' This simple code governed hospitality across the entire steppe."
  )

  group.position.copy(position)

  return {
    group,
    hotspots,
    radius: R,
    doorAngle: 0,
    yurtName: 'Kazakh Yurt',
    yurtDescription: 'Киіз Үй — Kiyiz Üy',
    fireLights: [fireLight],
  }
}

// ─── ENVIRONMENT ─────────────────────────────────────────────────────────────

export interface EnvironmentResult {
  waterMaterials: THREE.ShaderMaterial[]
}

// Deterministic pseudo-random helper (stable scene, no Math.random jitter on reload)
const er = (n: number) => ((n * 1618033) % 1000) / 1000

// ── Tree geometry helpers ─────────────────────────────────────────────────────

// ── Procedural tree textures (Canvas 2D, no external files) ───────────────────

function makeBarkTex(): THREE.CanvasTexture {
  const W = 128, H = 256
  const cv = document.createElement('canvas')
  cv.width = W; cv.height = H
  const ctx = cv.getContext('2d')!
  // Warm gradient — lighter near top (new bark), darker at base
  const g = ctx.createLinearGradient(0, 0, 0, H)
  g.addColorStop(0, '#6B4828'); g.addColorStop(0.5, '#4A3018'); g.addColorStop(1, '#362212')
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
  // Wavy vertical grooves
  for (let i = 0; i < 24; i++) {
    const x = er(i * 7 + 1) * W
    const alpha = 0.2 + er(i * 11) * 0.45
    const dark = er(i * 13) > 0.5
    ctx.strokeStyle = dark ? `rgba(12,6,1,${alpha})` : `rgba(120,68,28,${alpha * 0.55})`
    ctx.lineWidth = 1 + er(i * 17) * 3.5
    ctx.beginPath(); ctx.moveTo(x, 0)
    ctx.bezierCurveTo(
      x + (er(i*19) - 0.5) * 14, H * 0.33,
      x + (er(i*23) - 0.5) * 14, H * 0.66,
      x + (er(i*29) - 0.5) * 10, H
    )
    ctx.stroke()
  }
  // Horizontal crack dashes
  for (let i = 0; i < 14; i++) {
    const y = er(i * 31 + 5) * H
    ctx.fillStyle = `rgba(12,5,1,${0.18 + er(i*37)*0.28})`
    ctx.fillRect(er(i*41) * W * 0.8, y, 8 + er(i*43) * 25, 1)
  }
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(1, 1.5)
  return t
}

function makeSpruceNeedleTex(): THREE.CanvasTexture {
  const S = 128
  const cv = document.createElement('canvas')
  cv.width = S; cv.height = S
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = '#122018'; ctx.fillRect(0, 0, S, S)
  // Diagonal needle band layers
  for (let i = 0; i < 34; i++) {
    const y = (er(i * 7) * 1.6 - 0.3) * S
    const h = 1.5 + er(i * 11) * 7
    ctx.fillStyle = er(i * 13) > 0.55
      ? `rgba(48,92,40,${0.28 + er(i*17)*0.38})`
      : `rgba(20,50,24,${0.18 + er(i*19)*0.28})`
    ctx.save(); ctx.translate(S/2, y + h/2); ctx.rotate(-0.28)
    ctx.fillRect(-S, -h/2, S * 3, h)
    ctx.restore()
  }
  // Highlight flecks (bright needle tips)
  for (let i = 0; i < 22; i++) {
    ctx.fillStyle = `rgba(68,128,46,${0.18 + er(i*31)*0.32})`
    ctx.beginPath()
    ctx.arc(er(i*23)*S, er(i*29)*S, 1 + er(i*37)*4, 0, Math.PI*2)
    ctx.fill()
  }
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

function makeLeafTex(autumn: boolean): THREE.CanvasTexture {
  const S = 128
  const cv = document.createElement('canvas')
  cv.width = S; cv.height = S
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = autumn ? '#965C10' : '#3A5620'
  ctx.fillRect(0, 0, S, S)
  const hi = autumn ? 'rgba(208,128,14,' : 'rgba(70,115,30,'
  const sh = autumn ? 'rgba(65,20,5,'    : 'rgba(16,36,8,'
  for (let i = 0; i < 45; i++) {
    const alpha = 0.12 + er(i*17) * 0.32
    ctx.fillStyle = (er(i*19) > 0.45 ? hi : sh) + alpha + ')'
    ctx.beginPath()
    ctx.arc(er(i*7+2)*S, er(i*11+4)*S, 3 + er(i*13)*16, 0, Math.PI*2)
    ctx.fill()
  }
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

function makeSpruceGeos(
  cx: number, cz: number, h: number, seed: number
): [THREE.BufferGeometry[], THREE.BufferGeometry[]] {
  const m      = new THREE.Matrix4()
  const trunkH = h * 0.30
  const trunk  = new THREE.CylinderGeometry(0.055, 0.20, trunkH, 7)
  m.makeTranslation(cx, trunkH / 2, cz)
  trunk.applyMatrix4(m)

  const foliage: THREE.BufferGeometry[] = []
  const LAYERS = 6
  for (let l = 0; l < LAYERS; l++) {
    const t    = l / (LAYERS - 1)
    const cH   = h * (0.40 - t * 0.16)
    const cR   = h * (0.28 - t * 0.18)
    const y    = trunkH + h * (0.08 + t * 0.66)
    const rotY = er(seed * 37 + l * 13) * Math.PI * 2   // break polygon alignment
    const offX = (er(seed * 41 + l * 7)  - 0.5) * cR * 0.18
    const offZ = (er(seed * 43 + l * 11) - 0.5) * cR * 0.18
    const geo  = new THREE.ConeGeometry(cR, cH, 8)
    m.makeRotationY(rotY); geo.applyMatrix4(m)
    m.makeTranslation(cx + offX, y, cz + offZ); geo.applyMatrix4(m)
    foliage.push(geo)
  }
  return [[trunk], foliage]
}

function makePoplarGeos(
  cx: number, cz: number, h: number, seed: number
): [THREE.BufferGeometry[], THREE.BufferGeometry[]] {
  const m      = new THREE.Matrix4()
  const trunkH = h * 0.52
  const trunk  = new THREE.CylinderGeometry(0.04, 0.12, trunkH, 6)
  m.makeTranslation(cx, trunkH / 2, cz)
  trunk.applyMatrix4(m)

  const foliage: THREE.BufferGeometry[] = []
  for (let l = 0; l < 4; l++) {
    const t    = l / 3
    const rx   = h * (0.08 + t * 0.03 + er(seed * 47 + l * 11) * 0.014)
    const ry   = h * (0.14 + t * 0.02 + er(seed * 53 + l * 13) * 0.018)
    const y    = trunkH + h * (0.12 + t * 0.18)
    const offX = (er(seed * 61 + l * 7)  - 0.5) * rx * 0.28
    const offZ = (er(seed * 67 + l * 11) - 0.5) * rx * 0.28
    const geo  = new THREE.SphereGeometry(rx, 7, 6)
    m.makeScale(1, ry / rx, 1); geo.applyMatrix4(m)
    m.makeTranslation(cx + offX, y, cz + offZ); geo.applyMatrix4(m)
    foliage.push(geo)
  }
  return [[trunk], foliage]
}

// ── Forest ────────────────────────────────────────────────────────────────────

function addForest(scene: THREE.Scene): void {
  // Generate procedural textures once
  const barkTex    = makeBarkTex()
  const needleTex  = makeSpruceNeedleTex()
  const leafTex    = makeLeafTex(false)
  const autumnTex  = makeLeafTex(true)

  // Tian Shan spruce placements — left cluster, right cluster, background row
  const SPRUCE: [number, number, number][] = [
    [-28, -18, 7.5], [-32, -12, 6.2], [-26, -10, 8.0],
    [-34, -24, 5.8], [-30, -28, 7.0], [-24, -20, 6.5], [-36, -18, 5.2],
    [ 28, -18, 7.2], [ 32, -12, 6.0], [ 26, -10, 8.2],
    [ 34, -22, 5.5], [ 30, -26, 6.8], [ 24, -20, 6.2], [ 36, -16, 5.0],
    [-15, -38, 9.0], [ -8, -42, 10.2], [0, -40, 8.5],
    [  8, -42, 9.8], [ 15, -38, 8.8], [-22, -36, 7.5], [22, -36, 7.8],
  ]

  const spTrunks:  THREE.BufferGeometry[] = []
  const spFoliage: THREE.BufferGeometry[] = []
  for (let i = 0; i < SPRUCE.length; i++) {
    const [bx, bz, bh] = SPRUCE[i]
    const jx = (er(i * 7 + 1) - 0.5) * 2
    const jz = (er(i * 11 + 3) - 0.5) * 2
    const sh = bh * (0.85 + er(i * 5) * 0.30)
    const [t, f] = makeSpruceGeos(bx + jx, bz + jz, sh, i)
    spTrunks.push(...t)
    spFoliage.push(...f)
  }

  const spTrunkMat   = new THREE.MeshStandardMaterial({ map: barkTex,   roughness: 0.97 })
  const spFoliageMat = new THREE.MeshStandardMaterial({ map: needleTex, roughness: 0.98, color: 0xCCDDCC })

  const mergedSpT = mergeGeometries(spTrunks)
  if (mergedSpT) scene.add(new THREE.Mesh(mergedSpT, spTrunkMat))
  spTrunks.forEach(g => g.dispose())

  const mergedSpF = mergeGeometries(spFoliage)
  if (mergedSpF) scene.add(new THREE.Mesh(mergedSpF, spFoliageMat))
  spFoliage.forEach(g => g.dispose())

  // Poplar avenue — flanks the path from player start toward yurts
  // [x, z, isAutumn]
  const POPLARS: [number, number, boolean][] = [
    [-6,  3, false], [ 6,  3, false],
    [-7, -3, false], [ 7, -3, false],
    [-7, -14, true], [ 7, -14, false],
    [-6, -22, false], [ 6, -22, true],
  ]

  const popTrunks:  THREE.BufferGeometry[] = []
  const popGreen:   THREE.BufferGeometry[] = []
  const popAutumn:  THREE.BufferGeometry[] = []
  for (let i = 0; i < POPLARS.length; i++) {
    const [bx, bz, autumn] = POPLARS[i]
    const h = 5.5 + er(i * 13) * 2.5
    const [t, f] = makePoplarGeos(bx, bz, h, i)
    popTrunks.push(...t)
    if (autumn) popAutumn.push(...f)
    else        popGreen.push(...f)
  }

  const popTrunkMat  = new THREE.MeshStandardMaterial({ map: barkTex,   roughness: 0.98 })
  const popGreenMat  = new THREE.MeshStandardMaterial({ map: leafTex,   roughness: 0.96 })
  const popAutumnMat = new THREE.MeshStandardMaterial({ map: autumnTex, roughness: 0.92 })

  const mergedPT = mergeGeometries(popTrunks)
  if (mergedPT) scene.add(new THREE.Mesh(mergedPT, popTrunkMat))
  popTrunks.forEach(g => g.dispose())

  const mergedPG = mergeGeometries(popGreen)
  if (mergedPG) scene.add(new THREE.Mesh(mergedPG, popGreenMat))
  popGreen.forEach(g => g.dispose())

  const mergedPA = mergeGeometries(popAutumn)
  if (mergedPA) scene.add(new THREE.Mesh(mergedPA, popAutumnMat))
  popAutumn.forEach(g => g.dispose())
}

// ── River ─────────────────────────────────────────────────────────────────────

function addRiver(scene: THREE.Scene): THREE.ShaderMaterial {
  const riverMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 f1 = vUv + vec2(uTime * 0.06, uTime * 0.18);
        vec2 f2 = vUv + vec2(-uTime * 0.04, uTime * 0.13);
        float w1 = sin(f1.x * 14.0 + f1.y * 9.0) * 0.5 + 0.5;
        float w2 = sin(f2.x * 10.0 - f2.y * 13.0 + 1.2) * 0.5 + 0.5;
        float wave = w1 * 0.6 + w2 * 0.4;
        vec3 deep    = vec3(0.12, 0.28, 0.50);
        vec3 shallow = vec3(0.34, 0.60, 0.76);
        vec3 foam    = vec3(0.84, 0.92, 0.97);
        float foamLine = smoothstep(0.82, 0.96, wave);
        vec3 color = mix(deep, shallow, wave);
        color = mix(color, foam, foamLine * 0.45);
        float bank = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
        gl_FragColor = vec4(color, 0.86 * bank);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })

  const river = new THREE.Mesh(new THREE.PlaneGeometry(6, 80, 1, 20), riverMat)
  river.rotation.x = -Math.PI / 2
  river.position.set(-22, 0.03, -28)
  scene.add(river)

  // Riverbank earth strip
  const bank = new THREE.Mesh(
    new THREE.PlaneGeometry(10, 82),
    new THREE.MeshStandardMaterial({ color: 0x7A6040, roughness: 1 })
  )
  bank.rotation.x = -Math.PI / 2
  bank.position.set(-22, 0.01, -28)
  scene.add(bank)

  // Bankside rocks
  const rockGeos: THREE.BufferGeometry[] = []
  const m = new THREE.Matrix4()
  for (let i = 0; i < 22; i++) {
    const side = i % 2 === 0 ? -1 : 1
    const z    = -48 + er(i * 7) * 42
    const rx   = -22 + side * (2.8 + er(i * 11) * 1.5)
    const s    = 0.15 + er(i * 17) * 0.25
    const geo  = new THREE.DodecahedronGeometry(s, 0)
    m.makeTranslation(rx, s * 0.5, z)
    geo.applyMatrix4(m)
    rockGeos.push(geo)
  }
  const mergedRocks = mergeGeometries(rockGeos)
  if (mergedRocks) scene.add(new THREE.Mesh(mergedRocks,
    new THREE.MeshStandardMaterial({ color: 0x8A8880, roughness: 0.9 })))
  rockGeos.forEach(g => g.dispose())

  return riverMat
}

// ── Flower patches ────────────────────────────────────────────────────────────

function addFlowerPatches(scene: THREE.Scene): void {
  const PATCHES: [number, number][] = [
    [-14, 2], [14, 2], [-18, -5], [18, -5],
    [-5, 6], [5, 6], [-12, -28], [12, -28], [0, 8],
  ]
  const COLORS = [0xE83030, 0xFFCC22, 0xF0F0F0, 0xAA44CC, 0xFF8822, 0x4488DD] as const

  const m = new THREE.Matrix4()
  const stemGeos: THREE.BufferGeometry[] = []
  const headsByColor: THREE.BufferGeometry[][] = COLORS.map(() => [])

  for (let pi = 0; pi < PATCHES.length; pi++) {
    const [px, pz] = PATCHES[pi]
    const count = 12 + Math.floor(er(pi * 7) * 8)
    for (let fi = 0; fi < count; fi++) {
      const seed   = pi * 100 + fi
      const angle  = er(seed * 3) * Math.PI * 2
      const dist   = er(seed * 5) * 3.0
      const fx     = px + Math.cos(angle) * dist
      const fz     = pz + Math.sin(angle) * dist
      const stemH  = 0.22 + er(seed * 7) * 0.18
      const headR  = 0.08 + er(seed * 11) * 0.07

      const stemGeo = new THREE.CylinderGeometry(0.012, 0.015, stemH, 4)
      m.makeTranslation(fx, stemH / 2, fz)
      stemGeo.applyMatrix4(m)
      stemGeos.push(stemGeo)

      const headGeo  = new THREE.SphereGeometry(headR, 6, 5)
      m.makeTranslation(fx, stemH + headR * 0.8, fz)
      headGeo.applyMatrix4(m)
      const ci = Math.floor(er(seed * 13) * COLORS.length)
      headsByColor[ci].push(headGeo)
    }
  }

  const mergedStems = mergeGeometries(stemGeos)
  if (mergedStems) scene.add(new THREE.Mesh(mergedStems,
    new THREE.MeshStandardMaterial({ color: 0x3A6B28, roughness: 1 })))
  stemGeos.forEach(g => g.dispose())

  COLORS.forEach((col, ci) => {
    const geos = headsByColor[ci]
    if (geos.length === 0) return
    const merged = mergeGeometries(geos)
    if (merged) scene.add(new THREE.Mesh(merged,
      new THREE.MeshStandardMaterial({ color: col, roughness: 0.45 })))
    geos.forEach(g => g.dispose())
  })
}

// ── Mountains with snow caps ──────────────────────────────────────────────────

function addMountains(scene: THREE.Scene): void {
  const PEAKS = [
    { x: -70, z: -80, h: 28, r: 18 }, { x: -40, z: -85, h: 22, r: 14 },
    { x:   0, z: -90, h: 35, r: 22 }, { x:  45, z: -82, h: 25, r: 16 },
    { x:  75, z: -75, h: 20, r: 15 }, { x: -85, z: -50, h: 18, r: 13 },
    { x:  85, z: -55, h: 24, r: 16 }, { x: -60, z:  70, h: 16, r: 12 },
    { x:  60, z:  70, h: 19, r: 13 },
    // Additional nearer peaks for depth
    { x: -52, z: -60, h: 14, r: 10 }, { x: -20, z: -65, h: 18, r: 11 },
    { x:  20, z: -65, h: 16, r: 10 }, { x:  55, z: -60, h: 15, r: 10 },
    { x: -80, z: -30, h: 12, r:  9 }, { x:  80, z: -35, h: 13, r:  9 },
  ] as const

  const bodyGeos: THREE.BufferGeometry[] = []
  const snowGeos: THREE.BufferGeometry[] = []
  const m = new THREE.Matrix4()

  for (const p of PEAKS) {
    const body = new THREE.ConeGeometry(p.r, p.h, 7)
    m.makeTranslation(p.x, p.h / 2 - 1, p.z)
    body.applyMatrix4(m)
    bodyGeos.push(body)

    // Snow cap — top 32% of height; radius at that level = r * 0.32
    const snowH = p.h * 0.32
    const snow  = new THREE.ConeGeometry(p.r * 0.32, snowH, 7)
    // Center of snow cone in world y: bottom = p.h*0.68-1, top = p.h-1
    m.makeTranslation(p.x, p.h * 0.84 - 1, p.z)
    snow.applyMatrix4(m)
    snowGeos.push(snow)
  }

  const mergedBody = mergeGeometries(bodyGeos)
  if (mergedBody) scene.add(new THREE.Mesh(mergedBody,
    new THREE.MeshStandardMaterial({ color: 0x5B6E8C, roughness: 1 })))
  bodyGeos.forEach(g => g.dispose())

  const mergedSnow = mergeGeometries(snowGeos)
  if (mergedSnow) scene.add(new THREE.Mesh(mergedSnow,
    new THREE.MeshStandardMaterial({ color: 0xEEEEF5, roughness: 0.8 })))
  snowGeos.forEach(g => g.dispose())
}

// ── Grass clumps ──────────────────────────────────────────────────────────────

function addGrass(scene: THREE.Scene): void {
  const geos: THREE.BufferGeometry[] = []
  const m = new THREE.Matrix4()
  const rng = (n: number) => (n * 0.6180339887) % 1

  for (let i = 0; i < 120; i++) {
    const angle = rng(i * 7 + 1) * Math.PI * 2
    const dist  = 14 + rng(i * 13 + 3) * 35
    const x     = Math.cos(angle) * dist
    const z     = Math.sin(angle) * dist - 8
    if (Math.abs(x + 9) < 7 && Math.abs(z + 8) < 7) continue
    if (Math.abs(x - 9) < 7 && Math.abs(z + 8) < 7) continue
    // Skip river bank strip
    if (x > -27 && x < -18 && z > -55 && z < -5) continue
    const h   = 0.28 + rng(i * 17) * 0.52
    const geo = new THREE.ConeGeometry(0.16, h, 4)
    m.makeTranslation(x, h / 2, z)
    geo.applyMatrix4(m)
    geos.push(geo)
  }

  const merged = mergeGeometries(geos)
  if (merged) scene.add(new THREE.Mesh(merged,
    new THREE.MeshStandardMaterial({ color: 0xA8853A, roughness: 1 })))
  geos.forEach(g => g.dispose())
}

// ── Wooden bridge over river ──────────────────────────────────────────────────

function addBridge(scene: THREE.Scene): void {
  const WOOD     = new THREE.MeshStandardMaterial({ color: 0x8B6340, roughness: 0.92 })
  const RAIL_MAT = new THREE.MeshStandardMaterial({ color: 0x6B4520, roughness: 0.88 })

  // Bridge sits just above water (water at Y=0.03)
  const BX       = -22     // centre over river
  const BZ       = -18     // crossing point (between yurts and river centre)
  const LEN      =  10.5   // X span: -27.25 → -16.75 (2.25 beyond each bank)
  const WID      =  2.0    // Z width of walkway
  const DECK_Y   =  0.09   // deck surface Y

  const m = new THREE.Matrix4()

  // ── Deck planks (boards run Z, perpendicular to crossing direction) ──────
  const deckGeos: THREE.BufferGeometry[] = []
  const PLANK_N  = 24
  const PLANK_SP = LEN / PLANK_N
  for (let i = 0; i < PLANK_N; i++) {
    const px  = BX - LEN / 2 + (i + 0.5) * PLANK_SP
    const geo = new THREE.BoxGeometry(PLANK_SP * 0.72, 0.06, WID)
    m.makeTranslation(px, DECK_Y, BZ)
    geo.applyMatrix4(m)
    deckGeos.push(geo)
  }
  const mergedDeck = mergeGeometries(deckGeos)
  if (mergedDeck) scene.add(new THREE.Mesh(mergedDeck, WOOD))
  deckGeos.forEach(g => g.dispose())

  // ── Side stringers (longitudinal support beams along Z edges) ────────────
  const stringerGeos: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    const gz  = BZ + side * (WID / 2 - 0.08)
    const geo = new THREE.BoxGeometry(LEN + 0.2, 0.13, 0.14)
    m.makeTranslation(BX, DECK_Y - 0.05, gz)
    geo.applyMatrix4(m)
    stringerGeos.push(geo)
  }
  const mergedStringers = mergeGeometries(stringerGeos)
  if (mergedStringers) scene.add(new THREE.Mesh(mergedStringers, WOOD))
  stringerGeos.forEach(g => g.dispose())

  // ── Cross-support beams below deck ───────────────────────────────────────
  const crossGeos: THREE.BufferGeometry[] = []
  const CROSS_N = 5
  for (let i = 0; i < CROSS_N; i++) {
    const px  = BX - LEN * 0.45 + i * (LEN * 0.9 / (CROSS_N - 1))
    const geo = new THREE.BoxGeometry(0.12, 0.12, WID + 0.3)
    m.makeTranslation(px, DECK_Y - 0.12, BZ)
    geo.applyMatrix4(m)
    crossGeos.push(geo)
  }
  const mergedCross = mergeGeometries(crossGeos)
  if (mergedCross) scene.add(new THREE.Mesh(mergedCross, WOOD))
  crossGeos.forEach(g => g.dispose())

  // ── Railing posts ─────────────────────────────────────────────────────────
  const POST_H  = 0.72
  const POST_N  = 8   // per side
  const POST_SP = (LEN - 0.6) / (POST_N - 1)
  const postGeos: THREE.BufferGeometry[] = []
  for (let i = 0; i < POST_N; i++) {
    const px = BX - LEN / 2 + 0.3 + i * POST_SP
    for (const side of [-1, 1]) {
      const gz  = BZ + side * (WID / 2 - 0.08)
      const geo = new THREE.BoxGeometry(0.09, POST_H, 0.09)
      m.makeTranslation(px, DECK_Y + POST_H / 2, gz)
      geo.applyMatrix4(m)
      postGeos.push(geo)
    }
  }
  const mergedPosts = mergeGeometries(postGeos)
  if (mergedPosts) scene.add(new THREE.Mesh(mergedPosts, RAIL_MAT))
  postGeos.forEach(g => g.dispose())

  // ── Railing top bars ──────────────────────────────────────────────────────
  const railGeos: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    const gz  = BZ + side * (WID / 2 - 0.08)
    const geo = new THREE.BoxGeometry(LEN - 0.3, 0.08, 0.10)
    m.makeTranslation(BX, DECK_Y + POST_H + 0.04, gz)
    geo.applyMatrix4(m)
    railGeos.push(geo)
  }
  const mergedRails = mergeGeometries(railGeos)
  if (mergedRails) scene.add(new THREE.Mesh(mergedRails, RAIL_MAT))
  railGeos.forEach(g => g.dispose())
}

// ── Main environment entry point ──────────────────────────────────────────────

// ── Ground textures ────────────────────────────────────────────────────────────

function makeGroundTex(): THREE.CanvasTexture {
  const S = 512
  const cv = document.createElement('canvas')
  cv.width = S; cv.height = S
  const ctx = cv.getContext('2d')!
  // Base steppe gold
  ctx.fillStyle = '#C2A252'; ctx.fillRect(0, 0, S, S)
  // Dark earth patches
  for (let i = 0; i < 65; i++) {
    ctx.fillStyle = `rgba(88,55,16,${0.06 + er(i*17)*0.22})`
    ctx.beginPath()
    ctx.arc(er(i*7+1)*S, er(i*11+3)*S, 14 + er(i*13)*58, 0, Math.PI*2)
    ctx.fill()
  }
  // Light sandy patches
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(212,182,100,${0.05 + er(i*31)*0.18})`
    ctx.beginPath()
    ctx.arc(er(i*19+5)*S, er(i*23+7)*S, 10 + er(i*29)*42, 0, Math.PI*2)
    ctx.fill()
  }
  // Gray gravel patches
  for (let i = 0; i < 22; i++) {
    ctx.fillStyle = `rgba(158,142,110,${0.07 + er(i*43)*0.15})`
    ctx.beginPath()
    ctx.arc(er(i*37+9)*S, er(i*41+11)*S, 7 + er(i*43)*28, 0, Math.PI*2)
    ctx.fill()
  }
  // Fine soil grain (tiny dots)
  for (let i = 0; i < 900; i++) {
    const light = er(i*61) > 0.5
    ctx.fillStyle = light
      ? `rgba(208,174,88,${0.10 + er(i*67)*0.20})`
      : `rgba(78,48,12,${0.05 + er(i*71)*0.12})`
    ctx.fillRect(er(i*53+13)*S, er(i*59+17)*S, 1 + er(i*73)*2, 1 + er(i*79)*2)
  }
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(22, 22)
  return t
}

function makeGroundBump(): THREE.CanvasTexture {
  const S = 256
  const cv = document.createElement('canvas')
  cv.width = S; cv.height = S
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, S, S)
  for (let i = 0; i < 220; i++) {
    const v = Math.floor(100 + er(i*101)*90)
    ctx.fillStyle = `rgb(${v},${v},${v})`
    ctx.beginPath()
    ctx.arc(er(i*83+1)*S, er(i*89+3)*S, 2 + er(i*97)*16, 0, Math.PI*2)
    ctx.fill()
  }
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(22, 22)
  return t
}

function makeRiverbankTex(): THREE.CanvasTexture {
  const S = 256
  const cv = document.createElement('canvas')
  cv.width = S; cv.height = S
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = '#68A83C'; ctx.fillRect(0, 0, S, S)
  for (let i = 0; i < 55; i++) {
    const dark = er(i*19) > 0.5
    ctx.fillStyle = dark
      ? `rgba(28,68,12,${0.10 + er(i*17)*0.28})`
      : `rgba(118,178,58,${0.10 + er(i*17)*0.24})`
    ctx.beginPath()
    ctx.arc(er(i*7+2)*S, er(i*11+4)*S, 7 + er(i*13)*28, 0, Math.PI*2)
    ctx.fill()
  }
  // Dried yellow wisps
  for (let i = 0; i < 22; i++) {
    ctx.fillStyle = `rgba(176,148,38,${0.07 + er(i*37)*0.20})`
    ctx.beginPath()
    ctx.arc(er(i*23+6)*S, er(i*29+8)*S, 4 + er(i*31)*14, 0, Math.PI*2)
    ctx.fill()
  }
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(9, 32)
  return t
}

function addScatteredStones(scene: THREE.Scene): void {
  const geos: THREE.BufferGeometry[] = []
  const m = new THREE.Matrix4()

  for (let i = 0; i < 75; i++) {
    const angle = er(i * 7 + 1) * Math.PI * 2
    const dist  = 10 + er(i * 11 + 3) * 44
    const x     = Math.cos(angle) * dist
    const z     = Math.sin(angle) * dist - 8

    // Skip near yurts or inside them
    if (Math.abs(x + 9) < 6.5 && Math.abs(z + 8) < 6.5) continue
    if (Math.abs(x - 9) < 6.5 && Math.abs(z + 8) < 6.5) continue
    // Skip river bank zone
    if (x > -28 && x < -17 && z > -56 && z < -4) continue

    const s   = 0.07 + er(i * 17) * 0.30
    const geo = new THREE.DodecahedronGeometry(s, 0)

    // Flatten: stones are wider than tall, irregular shape
    m.makeScale(1 + er(i*19)*0.9, 0.35 + er(i*23)*0.42, 1 + er(i*29)*0.85)
    geo.applyMatrix4(m)
    m.makeRotationY(er(i*31) * Math.PI * 2)
    geo.applyMatrix4(m)
    m.makeTranslation(x, s * 0.18, z)
    geo.applyMatrix4(m)

    geos.push(geo)
  }

  const merged = mergeGeometries(geos)
  if (merged) scene.add(new THREE.Mesh(merged,
    new THREE.MeshStandardMaterial({ color: 0x9A9080, roughness: 0.90, metalness: 0.02 })))
  geos.forEach(g => g.dispose())
}

export function buildEnvironment(scene: THREE.Scene): EnvironmentResult {
  const groundTex  = makeGroundTex()
  const groundBump = makeGroundBump()
  const bankTex    = makeRiverbankTex()

  // Textured steppe ground
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200, 20, 20),
    new THREE.MeshStandardMaterial({
      map: groundTex, bumpMap: groundBump, bumpScale: 0.25,
      roughness: 0.97, metalness: 0,
    })
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)

  // Green lush strip along river
  const greenPatch = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 90),
    new THREE.MeshStandardMaterial({ map: bankTex, roughness: 0.96 })
  )
  greenPatch.rotation.x = -Math.PI / 2
  greenPatch.position.set(-22, 0.005, -30)
  scene.add(greenPatch)

  addMountains(scene)
  addForest(scene)
  const riverMat = addRiver(scene)
  addBridge(scene)
  addFlowerPatches(scene)
  addGrass(scene)
  addScatteredStones(scene)

  return { waterMaterials: [riverMat] }
}
