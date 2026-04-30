import * as THREE from 'three'
import { buildEnvironment, buildKyrgyzYurt, buildKazakhYurt, type YurtData, type YurtHotspot, type EnvironmentResult } from './yurt-builder'

const PLAYER_HEIGHT    = 1.7
const PLAYER_SPEED     = 5.5
const PLAYER_SPRINT    = 11
const JUMP_SPEED       = 7.2
const GRAVITY          = 22
const LOOK_SENSITIVITY = 0.003
const DOOR_HALF_COLLISION = 0.38
const WALL_BODY_R      = 0.3

export type TimeOfDay = 'dawn' | 'day' | 'dusk' | 'night'

interface TODConfig {
  sky:       number
  fogColor:  number
  fogNear:   number
  fogFar:    number
  hemiSky:   number
  hemiGnd:   number
  hemiI:     number
  sunColor:  number
  sunI:      number
  sunPos:    [number, number, number]
  fillColor: number
  fillI:     number
}

const TOD: Record<TimeOfDay, TODConfig> = {
  dawn: {
    sky: 0xFFBB88,  fogColor: 0xFFBB99, fogNear: 32, fogFar: 68,
    hemiSky: 0xFFCC99, hemiGnd: 0x886633, hemiI: 0.45,
    sunColor: 0xFFCC77, sunI: 0.8,  sunPos: [6, 7, 28],
    fillColor: 0x6688BB, fillI: 0.18,
  },
  day: {
    sky: 0x87CEEB, fogColor: 0xB0C8E0, fogNear: 45, fogFar: 95,
    hemiSky: 0xADD8F0, hemiGnd: 0xC4A55A, hemiI: 0.65,
    sunColor: 0xFFEDD0, sunI: 1.4, sunPos: [30, 35, 20],
    fillColor: 0x88AACC, fillI: 0.35,
  },
  dusk: {
    sky: 0xFF7A3A, fogColor: 0xFF9966, fogNear: 24, fogFar: 58,
    hemiSky: 0xFF8833, hemiGnd: 0x664422, hemiI: 0.48,
    sunColor: 0xFF5500, sunI: 0.82, sunPos: [-28, 4, -22],
    fillColor: 0x552288, fillI: 0.22,
  },
  night: {
    sky: 0x080A18, fogColor: 0x0A0C1A, fogNear: 16, fogFar: 50,
    hemiSky: 0x112244, hemiGnd: 0x221100, hemiI: 0.18,
    sunColor: 0x3355BB, sunI: 0.10, sunPos: [-15, 22, -10],
    fillColor: 0x112233, fillI: 0.07,
  },
}

export interface SceneCallbacks {
  onHotspotSelect:   (hotspot: YurtHotspot | null) => void
  onHotspotHoverDOM: (hotspot: YurtHotspot | null) => void
}

// ── Smoke particle emitter ────────────────────────────────────────────────────

interface SmokeEmitter {
  points:    THREE.Points
  positions: Float32Array
  vels:      Float32Array
  ages:      Float32Array
  cx:        number
  cz:        number
}

export class YurtScene {
  private scene:    THREE.Scene
  private camera:   THREE.PerspectiveCamera
  private renderer: THREE.WebGLRenderer
  private clock:    THREE.Clock
  private animationId: number | null = null

  // Mouse-drag look
  private yaw   = 0
  private pitch = 0
  private isDragging    = false
  private lastMouseX    = 0
  private lastMouseY    = 0
  private dragDistance  = 0

  // Touch
  private touchId:          number | null = null
  private lastTouchX        = 0
  private lastTouchY        = 0
  private touchDragDistance = 0

  // Physics
  private velocityY  = 0
  private isOnGround = true

  private isActive     = false
  private keys: Record<string, boolean> = {}
  private pendingEKey  = false
  private activeHotspot: YurtHotspot | null = null

  private yurts:        YurtData[] = []
  private allHotspots:  Array<{ mesh: THREE.Mesh; info: YurtHotspot }> = []
  private raycaster     = new THREE.Raycaster()
  private centerScreen  = new THREE.Vector2(0, 0)
  private playerInside: Map<YurtData, boolean> = new Map()

  private callbacks: SceneCallbacks
  private canvas:    HTMLCanvasElement

  // Lighting refs (needed for time-of-day switching)
  private hemiLight!: THREE.HemisphereLight
  private sunLight!:  THREE.DirectionalLight
  private fillLight!: THREE.DirectionalLight

  // Night stars
  private starsGroup: THREE.Points | null = null

  // Smoke emitters
  private smokeEmitters: SmokeEmitter[] = []

  // Water shader materials (updated each frame with elapsed time)
  private waterMaterials: THREE.ShaderMaterial[] = []

  constructor(canvas: HTMLCanvasElement, callbacks: SceneCallbacks) {
    this.canvas    = canvas
    this.callbacks = callbacks
    this.clock     = new THREE.Clock()

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x87CEEB)
    this.scene.fog = new THREE.Fog(0xB0C8E0, 45, 95)

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 200)
    this.camera.position.set(0, PLAYER_HEIGHT, 5)
    this.camera.rotation.order = 'YXZ'

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(window.innerWidth, window.innerHeight)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type   = THREE.PCFSoftShadowMap
    this.renderer.toneMapping      = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.1

    this.buildScene()
    this.setupLighting()
    this.setupEvents()
  }

  // ── Scene setup ─────────────────────────────────────────────────────────────

  private buildScene() {
    const env: EnvironmentResult = buildEnvironment(this.scene)
    this.waterMaterials = env.waterMaterials

    const kyrgyz = buildKyrgyzYurt(new THREE.Vector3(-9, 0, -8))
    this.scene.add(kyrgyz.group)
    this.yurts.push(kyrgyz)

    const kazakh = buildKazakhYurt(new THREE.Vector3(9, 0, -8))
    this.scene.add(kazakh.group)
    this.yurts.push(kazakh)

    for (const yurt of this.yurts) {
      this.allHotspots.push(...yurt.hotspots)
      this.playerInside.set(yurt, false)
      this._initSmokeEmitter(yurt.group.position.x, yurt.group.position.z)
    }
  }

  private setupLighting() {
    this.hemiLight = new THREE.HemisphereLight(0xADD8F0, 0xC4A55A, 0.65)
    this.scene.add(this.hemiLight)

    this.sunLight = new THREE.DirectionalLight(0xFFEDD0, 1.4)
    this.sunLight.position.set(30, 35, 20)
    this.sunLight.castShadow = true
    this.sunLight.shadow.mapSize.width  = 2048
    this.sunLight.shadow.mapSize.height = 2048
    this.sunLight.shadow.camera.near   = 1
    this.sunLight.shadow.camera.far    = 120
    this.sunLight.shadow.camera.left   = -40
    this.sunLight.shadow.camera.right  = 40
    this.sunLight.shadow.camera.top    = 40
    this.sunLight.shadow.camera.bottom = -40
    this.sunLight.shadow.bias          = -0.0003
    this.scene.add(this.sunLight)

    this.fillLight = new THREE.DirectionalLight(0x88AACC, 0.35)
    this.fillLight.position.set(-20, 15, -10)
    this.scene.add(this.fillLight)
  }

  private setupEvents() {
    window.addEventListener('resize',   this.handleResize)
    window.addEventListener('keydown',  this.handleKeyDown)
    window.addEventListener('keyup',    this.handleKeyUp)

    this.canvas.addEventListener('mousedown', this.handleMouseDown)
    window.addEventListener('mousemove', this.handleMouseMove)
    window.addEventListener('mouseup',   this.handleMouseUp)

    this.canvas.addEventListener('touchstart', this.handleTouchStart, { passive: false })
    window.addEventListener('touchmove',  this.handleTouchMove,  { passive: false })
    window.addEventListener('touchend',   this.handleTouchEnd)
  }

  // ── Public API ───────────────────────────────────────────────────────────────

  setActive(active: boolean) {
    this.isActive = active
    this.canvas.style.cursor = active ? 'crosshair' : 'default'
  }

  setTimeOfDay(tod: TimeOfDay) {
    const cfg = TOD[tod]

    ;(this.scene.background as THREE.Color).set(cfg.sky)
    const fog = this.scene.fog as THREE.Fog
    fog.color.set(cfg.fogColor)
    fog.near = cfg.fogNear
    fog.far  = cfg.fogFar

    this.hemiLight.color.set(cfg.hemiSky)
    this.hemiLight.groundColor.set(cfg.hemiGnd)
    this.hemiLight.intensity = cfg.hemiI

    this.sunLight.color.set(cfg.sunColor)
    this.sunLight.intensity = cfg.sunI
    this.sunLight.position.set(...cfg.sunPos)

    this.fillLight.color.set(cfg.fillColor)
    this.fillLight.intensity = cfg.fillI

    if (tod === 'night') {
      if (!this.starsGroup) this._buildStars()
      this.starsGroup!.visible = true
    } else if (this.starsGroup) {
      this.starsGroup.visible = false
    }
  }

  // ── Mouse look ───────────────────────────────────────────────────────────────

  private handleMouseDown = (e: MouseEvent) => {
    if (!this.isActive) return
    this.isDragging   = true
    this.dragDistance = 0
    this.lastMouseX   = e.clientX
    this.lastMouseY   = e.clientY
    this.canvas.style.cursor = 'grabbing'
  }

  private handleMouseMove = (e: MouseEvent) => {
    if (!this.isDragging) return
    const dx = e.clientX - this.lastMouseX
    const dy = e.clientY - this.lastMouseY
    this.dragDistance += Math.abs(dx) + Math.abs(dy)
    this.lastMouseX = e.clientX
    this.lastMouseY = e.clientY
    this.rotateLook(dx, dy)
  }

  private handleMouseUp = () => {
    if (!this.isDragging) return
    this.isDragging = false
    this.canvas.style.cursor = this.isActive ? 'crosshair' : 'default'
    if (this.dragDistance < 8 && this.activeHotspot) {
      this.callbacks.onHotspotSelect(this.activeHotspot)
    }
  }

  // ── Touch look ────────────────────────────────────────────────────────────────

  private handleTouchStart = (e: TouchEvent) => {
    if (!this.isActive || this.touchId !== null) return
    const touch = e.changedTouches[0]
    this.touchId          = touch.identifier
    this.touchDragDistance = 0
    this.lastTouchX       = touch.clientX
    this.lastTouchY       = touch.clientY
  }

  private handleTouchMove = (e: TouchEvent) => {
    if (this.touchId === null) return
    const touch = Array.from(e.changedTouches).find(t => t.identifier === this.touchId)
    if (!touch) return
    e.preventDefault()
    const dx = touch.clientX - this.lastTouchX
    const dy = touch.clientY - this.lastTouchY
    this.touchDragDistance += Math.abs(dx) + Math.abs(dy)
    this.lastTouchX = touch.clientX
    this.lastTouchY = touch.clientY
    this.rotateLook(dx, dy)
  }

  private handleTouchEnd = (e: TouchEvent) => {
    const touch = Array.from(e.changedTouches).find(t => t.identifier === this.touchId)
    if (!touch) return
    this.touchId = null
    if (this.touchDragDistance < 12 && this.activeHotspot) {
      this.callbacks.onHotspotSelect(this.activeHotspot)
    }
  }

  private rotateLook(dx: number, dy: number) {
    this.yaw  -= dx * LOOK_SENSITIVITY
    this.pitch -= dy * LOOK_SENSITIVITY
    this.pitch = Math.max(-Math.PI * 0.42, Math.min(Math.PI * 0.42, this.pitch))
    this.camera.rotation.y = this.yaw
    this.camera.rotation.x = this.pitch
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────────

  private handleKeyDown = (e: KeyboardEvent) => {
    this.keys[e.code] = true
    if (e.code === 'KeyE' && this.isActive) this.pendingEKey = true
  }

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys[e.code] = false
  }

  private handleResize = () => {
    const w = window.innerWidth, h = window.innerHeight
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  // ── Movement, jump & collision ────────────────────────────────────────────────

  private applyMovement(delta: number) {
    if (!this.isActive) return

    const speed = this.keys['ShiftLeft'] || this.keys['ShiftRight'] ? PLAYER_SPRINT : PLAYER_SPEED

    const forward = new THREE.Vector3()
    this.camera.getWorldDirection(forward)
    forward.y = 0
    forward.normalize()

    const right = new THREE.Vector3()
    right.crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()

    const move = new THREE.Vector3()
    if (this.keys['KeyW'] || this.keys['ArrowUp'])    move.addScaledVector(forward, 1)
    if (this.keys['KeyS'] || this.keys['ArrowDown'])  move.addScaledVector(forward, -1)
    if (this.keys['KeyA'] || this.keys['ArrowLeft'])  move.addScaledVector(right, -1)
    if (this.keys['KeyD'] || this.keys['ArrowRight']) move.addScaledVector(right, 1)

    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(speed * delta)
      this.camera.position.add(move)
    }

    // Jump (Space only — ArrowUp is used for forward movement)
    if (this.keys['Space'] && this.isOnGround) {
      this.velocityY  = JUMP_SPEED
      this.isOnGround = false
    }

    // Vertical physics
    if (!this.isOnGround) {
      this.velocityY -= GRAVITY * delta
      this.camera.position.y += this.velocityY * delta
      if (this.camera.position.y <= PLAYER_HEIGHT) {
        this.camera.position.y = PLAYER_HEIGHT
        this.velocityY  = 0
        this.isOnGround = true
      }
    } else {
      this.camera.position.y = PLAYER_HEIGHT
    }

    this.applyCollision()
  }

  private applyCollision() {
    const pos = this.camera.position

    for (const yurt of this.yurts) {
      const cx = yurt.group.position.x
      const cz = yurt.group.position.z
      const dx = pos.x - cx
      const dz = pos.z - cz
      const dist = Math.sqrt(dx * dx + dz * dz)
      if (dist < 0.01) continue

      const outerR   = yurt.radius + WALL_BODY_R
      const innerR   = yurt.radius - WALL_BODY_R
      const wasInside = this.playerInside.get(yurt) ?? false

      if (!wasInside && dist < outerR) {
        if (!this.isAtDoor(dx, dz, dist, yurt.doorAngle)) {
          pos.x = cx + (dx / dist) * (outerR + 0.05)
          pos.z = cz + (dz / dist) * (outerR + 0.05)
        } else if (dist < innerR) {
          this.playerInside.set(yurt, true)
        }
      }

      if (wasInside && dist > innerR) {
        if (!this.isAtDoor(dx, dz, dist, yurt.doorAngle)) {
          pos.x = cx + (dx / dist) * (innerR - 0.05)
          pos.z = cz + (dz / dist) * (innerR - 0.05)
        } else if (dist > outerR) {
          this.playerInside.set(yurt, false)
        }
      }
    }

    pos.x = Math.max(-40, Math.min(40, pos.x))
    pos.z = Math.max(-50, Math.min(12, pos.z))
  }

  private isAtDoor(dx: number, dz: number, dist: number, doorAngle: number): boolean {
    let diff = Math.atan2(dx / dist, dz / dist) - doorAngle
    while (diff >  Math.PI) diff -= Math.PI * 2
    while (diff < -Math.PI) diff += Math.PI * 2
    return Math.abs(diff) < DOOR_HALF_COLLISION
  }

  // ── Raycasting & hotspots ─────────────────────────────────────────────────────

  private detectHotspot() {
    if (!this.isActive) return
    this.raycaster.setFromCamera(this.centerScreen, this.camera)
    const meshes = this.allHotspots.map(h => h.mesh)
    const hits   = this.raycaster.intersectObjects(meshes, false)

    let found: YurtHotspot | null = null
    if (hits.length > 0 && hits[0].distance < 4.5) {
      const hit = this.allHotspots.find(h => h.mesh === hits[0].object)
      if (hit) found = hit.info
    }

    if (found !== this.activeHotspot) {
      this.activeHotspot = found
      this.callbacks.onHotspotHoverDOM(found)
    }
  }

  private animateFireLights(t: number) {
    for (const yurt of this.yurts) {
      for (const light of yurt.fireLights) {
        const flicker = 1.0 + 0.35 * Math.sin(t * 7.3) + 0.2 * Math.sin(t * 13.7 + 1.2)
        light.intensity = 2.5 * flicker
      }
    }
  }

  private handleEKey() {
    if (!this.pendingEKey) return
    this.pendingEKey = false
    this.callbacks.onHotspotSelect(this.activeHotspot)
  }

  // ── Stars ─────────────────────────────────────────────────────────────────────

  private _buildStars(): void {
    const COUNT     = 1400
    const positions = new Float32Array(COUNT * 3)

    for (let i = 0; i < COUNT; i++) {
      const theta = Math.random() * Math.PI * 2
      const phi   = Math.acos(Math.random() * 0.88)  // upper hemisphere
      const r     = 88
      positions[i * 3]     = r * Math.sin(phi) * Math.cos(theta)
      positions[i * 3 + 1] = r * Math.cos(phi)
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))

    this.starsGroup = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0xFFFFEE, size: 0.32, sizeAttenuation: true,
    }))
    this.starsGroup.visible = false
    this.scene.add(this.starsGroup)
  }

  // ── Smoke emitters ────────────────────────────────────────────────────────────

  private _initSmokeEmitter(cx: number, cz: number): void {
    const COUNT     = 55
    const positions = new Float32Array(COUNT * 3)
    const vels      = new Float32Array(COUNT * 3)
    const ages      = new Float32Array(COUNT)

    for (let i = 0; i < COUNT; i++) {
      this._resetSmoke(positions, vels, ages, i, cx, cz)
      ages[i] = Math.random() * 3.5   // stagger initial ages so it's not a burst
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))

    const mat = new THREE.PointsMaterial({
      color: 0xAAAAAA, size: 0.22, transparent: true, opacity: 0.3,
      sizeAttenuation: true, depthWrite: false,
    })

    const points = new THREE.Points(geo, mat)
    this.scene.add(points)
    this.smokeEmitters.push({ points, positions, vels, ages, cx, cz })
  }

  private _resetSmoke(
    pos: Float32Array, vel: Float32Array, ages: Float32Array,
    i: number, cx: number, cz: number
  ): void {
    const a = Math.random() * Math.PI * 2
    const r = Math.random() * 0.1
    pos[i * 3]     = cx + Math.cos(a) * r
    pos[i * 3 + 1] = 0.45
    pos[i * 3 + 2] = cz + Math.sin(a) * r
    vel[i * 3]     = (Math.random() - 0.5) * 0.07
    vel[i * 3 + 1] = 0.38 + Math.random() * 0.28
    vel[i * 3 + 2] = (Math.random() - 0.5) * 0.07
    ages[i] = 0
  }

  private _updateSmoke(delta: number): void {
    for (const s of this.smokeEmitters) {
      for (let i = 0; i < s.ages.length; i++) {
        s.ages[i] += delta
        if (s.ages[i] > 4.0) {
          this._resetSmoke(s.positions, s.vels, s.ages, i, s.cx, s.cz)
          continue
        }
        s.positions[i * 3]     += s.vels[i * 3]     * delta
        s.positions[i * 3 + 1] += s.vels[i * 3 + 1] * delta
        s.positions[i * 3 + 2] += s.vels[i * 3 + 2] * delta
        // Slow down horizontal drift over time
        s.vels[i * 3]     *= 0.992
        s.vels[i * 3 + 2] *= 0.992
      }
      ;(s.points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true
    }
  }

  // ── Animation loop ────────────────────────────────────────────────────────────

  animate() {
    this.animationId = requestAnimationFrame(() => this.animate())
    const delta   = Math.min(this.clock.getDelta(), 0.05)
    const elapsed = this.clock.getElapsedTime()

    this.applyMovement(delta)
    this.detectHotspot()
    this.animateFireLights(elapsed)
    this.handleEKey()
    this._updateSmoke(delta)
    for (const mat of this.waterMaterials) mat.uniforms.uTime.value = elapsed

    this.renderer.render(this.scene, this.camera)
  }

  dispose() {
    if (this.animationId !== null) cancelAnimationFrame(this.animationId)
    window.removeEventListener('resize',    this.handleResize)
    window.removeEventListener('keydown',   this.handleKeyDown)
    window.removeEventListener('keyup',     this.handleKeyUp)
    window.removeEventListener('mousemove', this.handleMouseMove)
    window.removeEventListener('mouseup',   this.handleMouseUp)
    window.removeEventListener('touchmove', this.handleTouchMove)
    window.removeEventListener('touchend',  this.handleTouchEnd)
    this.canvas.removeEventListener('mousedown',  this.handleMouseDown)
    this.canvas.removeEventListener('touchstart', this.handleTouchStart)

    for (const mat of this.waterMaterials) mat.dispose()
    for (const s of this.smokeEmitters) {
      s.points.geometry.dispose()
      ;(s.points.material as THREE.PointsMaterial).dispose()
    }
    if (this.starsGroup) {
      this.starsGroup.geometry.dispose()
      ;(this.starsGroup.material as THREE.PointsMaterial).dispose()
    }

    this.scene.traverse(obj => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose()
        if (Array.isArray(obj.material)) {
          obj.material.forEach(m => m.dispose())
        } else {
          obj.material.dispose()
        }
      }
    })
    this.renderer.dispose()
  }
}
