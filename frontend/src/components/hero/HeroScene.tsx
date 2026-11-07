import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { EffectComposer } from '@react-three/postprocessing'
import { Group, MathUtils, MeshStandardMaterial } from 'three'
import { AsciiEffect } from './asciiEffect'
import { HERO_BG } from './constants'

const BASE_SPIN = 0.22       // rad/s when idle
const HOVER_SPIN = 0.55      // rad/s while the pointer is over the scene
const DRAG_SENSITIVITY = 0.006
const INERTIA_DAMPING = 3.2  // higher = drag momentum dies faster
const PARALLAX = 0.18        // max tilt toward the pointer, rad

/** Shared pointer state, written by DOM listeners and read every frame (no React re-renders). */
interface Pointer {
  x: number; y: number; over: boolean; dragging: boolean
  /** Fling velocity in rad/s, applied after release. */
  vx: number; vy: number
  /** Drag distance in rad not yet applied to the model. */
  ax: number; ay: number
}

/** Papers orbiting the core: radius, speed, ring tilt, phase. */
const PAPERS = [
  [2.0, 0.42, 0.35, 0.0], [2.0, 0.42, 0.35, 2.1], [2.0, 0.42, 0.35, 4.2],
  [2.55, -0.28, -0.5, 1.0], [2.55, -0.28, -0.5, 3.1], [2.55, -0.28, -0.5, 5.2], [2.55, -0.28, -0.5, 4.1],
] as const

function KnowledgeGlobe({ pointer, still }: { pointer: RefObject<Pointer>; still: boolean }) {
  const root = useRef<Group>(null)
  const spinner = useRef<Group>(null)
  const papers = useRef<(Group | null)[]>([])
  const spin = useRef({ y: 0, x: 0, speed: BASE_SPIN })
  const mat = useMemo(() => new MeshStandardMaterial({ color: '#ffffff', roughness: 0.32, metalness: 0.05, flatShading: true }), [])
  const smooth = useMemo(() => new MeshStandardMaterial({ color: '#ffffff', roughness: 0.25, metalness: 0.1 }), [])
  useEffect(() => () => { mat.dispose(); smooth.dispose() }, [mat, smooth])

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 1 / 20) // avoid jumps after a tab switch
    const p = pointer.current!
    const s = spin.current

    // Dragging follows the pointer 1:1, also with reduced motion (it is user-driven).
    s.y += p.ax
    s.x = MathUtils.clamp(s.x + p.ay, -1.2, 1.2)
    p.ax = p.ay = 0

    if (!still && !p.dragging) {
      // Ease spin speed toward the hover/idle target instead of switching instantly.
      s.speed = MathUtils.damp(s.speed, p.over ? HOVER_SPIN : BASE_SPIN, 2.5, dt)
      // Carry the fling momentum, then let it decay back to the auto spin.
      s.y += (s.speed + p.vx) * dt
      s.x = MathUtils.clamp(s.x + p.vy * dt, -1.2, 1.2)
      p.vx = MathUtils.damp(p.vx, 0, INERTIA_DAMPING, dt)
      p.vy = MathUtils.damp(p.vy, 0, INERTIA_DAMPING, dt)
      s.x = MathUtils.damp(s.x, 0, 0.8, dt) // drift back upright
    }
    if (spinner.current) { spinner.current.rotation.y = s.y; spinner.current.rotation.x = s.x }

    // Parallax: the whole object leans toward the pointer.
    if (root.current) {
      const tx = p.over ? -p.y * PARALLAX : 0
      const ty = p.over ? p.x * PARALLAX : 0
      root.current.rotation.x = MathUtils.damp(root.current.rotation.x, tx + 0.25, 4, dt)
      root.current.rotation.y = MathUtils.damp(root.current.rotation.y, ty, 4, dt)
      // Gentle float.
      root.current.position.y = still ? 0 : Math.sin(state.clock.elapsedTime * 0.8) * 0.06
    }

    const t = still ? 0 : state.clock.elapsedTime
    PAPERS.forEach(([r, speed, tilt, phase], i) => {
      const g = papers.current[i]
      if (!g) return
      const a = phase + t * speed
      g.position.set(Math.cos(a) * r, Math.sin(a) * r * Math.sin(tilt), Math.sin(a) * r * Math.cos(tilt))
      g.rotation.set(a * 0.7, a, 0.3)
    })
  })

  return (
    <group ref={root}>
      <group ref={spinner}>
        <mesh material={mat}><icosahedronGeometry args={[1.05, 1]} /></mesh>
        <mesh material={smooth} rotation={[Math.PI / 2 - 0.35, 0, 0]}><torusGeometry args={[2.0, 0.055, 16, 180]} /></mesh>
        <mesh material={smooth} rotation={[Math.PI / 2 + 0.5, 0, 0]}><torusGeometry args={[2.55, 0.045, 16, 200]} /></mesh>
      </group>
      {PAPERS.map((_, i) => (
        <group key={i} ref={(g) => { papers.current[i] = g }}>
          <mesh material={mat}><boxGeometry args={[0.5, 0.66, 0.06]} /></mesh>
        </group>
      ))}
    </group>
  )
}

function Ascii({ pointer, still, cellSize }: { pointer: RefObject<Pointer>; still: boolean; cellSize: number }) {
  const { size } = useThree()
  const effect = useMemo(() => new AsciiEffect({
    cellSize, background: HERO_BG, contrast: 1.3,
  }), [cellSize])
  useEffect(() => { effect.revealDuration = still ? 0 : 1.6 }, [effect, still])
  useEffect(() => () => effect.dispose(), [effect])
  useFrame(() => {
    effect.resolution.set(size.width, size.height)
    const p = pointer.current!
    // Pointer is stored in -1..1; the shader wants pixels with y up.
    if (p.over) effect.mouse.set((p.x + 1) / 2 * size.width, (p.y + 1) / 2 * size.height)
    else effect.mouse.set(-9999, -9999)
  })
  return <EffectComposer><primitive object={effect} dispose={null} /></EffectComposer>
}

/** postprocessing can read a null GL attribute on the very first frame; mount the composer after one frame. */
function DeferredAscii(props: Parameters<typeof Ascii>[0] & { onReady: () => void }) {
  const [ready, setReady] = useState(false)
  const frames = useRef(0)
  const invalidate = useThree((s) => s.invalidate)
  useFrame(() => {
    if (ready) return
    if (++frames.current > 1) { setReady(true); props.onReady() }
    else invalidate() // in demand mode nothing else would schedule the next frame
  })
  useEffect(() => { if (ready) invalidate() }, [ready, invalidate])
  return ready ? <Ascii {...props} /> : null
}

export default function HeroScene({ onReady }: { onReady: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const pointer = useRef<Pointer>({ x: 0, y: 0, over: false, dragging: false, vx: 0, vy: 0, ax: 0, ay: 0 })
  const invalidateRef = useRef<() => void>(() => {})
  const invalidate = () => invalidateRef.current()
  const [visible, setVisible] = useState(true)
  const [still] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [cellSize] = useState(() => (matchMedia('(max-width: 640px)').matches ? 7 : 9))

  // Stop rendering entirely while the hero is scrolled out of view.
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: '100px' })
    io.observe(box.current!)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    const el = box.current!
    const p = pointer.current
    let last = { x: 0, y: 0, t: 0 }
    const toLocal = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      p.x = ((e.clientX - r.left) / r.width) * 2 - 1
      p.y = -(((e.clientY - r.top) / r.height) * 2 - 1)
    }
    const down = (e: PointerEvent) => {
      p.dragging = true; p.vx = p.vy = 0
      last = { x: e.clientX, y: e.clientY, t: e.timeStamp }
      el.setPointerCapture(e.pointerId)
    }
    const move = (e: PointerEvent) => {
      toLocal(e)
      if (e.pointerType === 'mouse') p.over = true
      if (!p.dragging) return
      const dt = Math.max(1, e.timeStamp - last.t) / 1000
      const dx = (e.clientX - last.x) * DRAG_SENSITIVITY
      const dy = (e.clientY - last.y) * DRAG_SENSITIVITY
      p.ax += dx
      p.ay += dy
      // Velocity (rad/s) is what the frame loop keeps applying after release.
      p.vx = dx / dt
      p.vy = dy / dt
      if (still) invalidate() // demand mode: render the moved frame
      last = { x: e.clientX, y: e.clientY, t: e.timeStamp }
    }
    const up = (e: PointerEvent) => {
      p.dragging = false
      if (e.timeStamp - last.t > 80) p.vx = p.vy = 0 // held still before release: no fling
      if (e.pointerType !== 'mouse') p.over = false
    }
    const leave = () => { if (!p.dragging) p.over = false }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('pointerleave', leave)
    }
  }, [])

  return (
    // touch-action pan-y: vertical swipes still scroll the page on phones; horizontal drags rotate.
    <div ref={box} className="h-full w-full cursor-grab touch-pan-y active:cursor-grabbing">
      <Canvas
        frameloop={!visible ? 'never' : still ? 'demand' : 'always'}
        dpr={[1, 1.5]}
        camera={{ position: [0, 0, 7.4], fov: 45 }}
        gl={{ antialias: false, powerPreference: 'high-performance' }}
        onCreated={({ gl, invalidate }) => { gl.toneMappingExposure = 1; invalidateRef.current = () => invalidate() }}
        aria-hidden
      >
        <color attach="background" args={['#000000']} />
        <ambientLight intensity={0.35} />
        <hemisphereLight args={['#e8dcff', '#1a1030', 0.6]} />
        <directionalLight position={[3, 4, 5]} intensity={3} />
        <directionalLight position={[-4, -1, 2]} intensity={0.6} />
        <pointLight position={[0, 0, -4]} intensity={8} distance={10} />
        <KnowledgeGlobe pointer={pointer} still={still} />
        <DeferredAscii pointer={pointer} still={still} cellSize={cellSize} onReady={onReady} />
      </Canvas>
    </div>
  )
}
