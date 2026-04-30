import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useRef, useState, useCallback } from 'react'
import { YurtScene, type SceneCallbacks, type TimeOfDay } from '../lib/yurt-scene'
import type { YurtHotspot } from '../lib/yurt-builder'

export const Route = createFileRoute('/')({
  component: YurtGame,
})

// ─── Info Panel ────────────────────────────────────────────────────────────────

function InfoPanel({ hotspot, onClose }: { hotspot: YurtHotspot; onClose: () => void }) {
  return (
    <div
      style={{
        position: 'fixed', top: 0, right: 0, bottom: 0, width: '360px',
        background: 'linear-gradient(180deg,rgba(18,10,4,0.97) 0%,rgba(28,15,6,0.97) 100%)',
        borderLeft: '1px solid rgba(200,140,40,0.3)',
        display: 'flex', flexDirection: 'column',
        padding: '32px 28px', zIndex: 30,
        backdropFilter: 'blur(8px)',
        animation: 'slideIn 0.25s ease-out',
      }}
    >
      <style>{`@keyframes slideIn{from{transform:translateX(40px);opacity:0}to{transform:none;opacity:1}}`}</style>

      <button
        onClick={onClose}
        style={{
          alignSelf: 'flex-end', background: 'none',
          border: '1px solid rgba(200,140,40,0.4)', color: 'rgba(200,140,40,0.8)',
          width: 32, height: 32, borderRadius: 4, cursor: 'pointer',
          fontSize: 16, lineHeight: 1, marginBottom: 24,
        }}
      >✕</button>

      <div style={{ fontSize: 11, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'rgba(200,140,40,0.7)', marginBottom: 8, fontFamily: 'serif' }}>
        {hotspot.name}
      </div>
      <div style={{ fontSize: 26, fontWeight: 600, color: '#F5E8C8', marginBottom: 20, lineHeight: 1.25, fontFamily: 'serif' }}>
        {hotspot.nameLocal}
      </div>
      <div style={{ width: 48, height: 2, background: 'linear-gradient(90deg,rgba(200,140,40,0.8),transparent)', marginBottom: 22 }} />
      <p style={{ color: 'rgba(240,230,200,0.85)', lineHeight: 1.72, fontSize: 14, margin: 0, fontFamily: 'system-ui,sans-serif' }}>
        {hotspot.description}
      </p>
      <div style={{ marginTop: 'auto', paddingTop: 24, color: 'rgba(200,140,40,0.45)', fontSize: 11, letterSpacing: '0.08em' }}>
        Click ✕ or press E to close
      </div>
    </div>
  )
}

// ─── Landing Overlay ───────────────────────────────────────────────────────────

function LandingOverlay({ onStart }: { onStart: () => void }) {
  return (
    <div
      style={{
        position: 'fixed', inset: 0,
        background: 'linear-gradient(160deg,#0D0700 0%,#1A0D04 40%,#0A0D12 100%)',
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        zIndex: 50, userSelect: 'none',
      }}
    >
      <div style={{ width: 120, height: 120, borderRadius: '50%', border: '2px solid rgba(200,140,40,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 36 }}>
        <div style={{ width: 84, height: 84, borderRadius: '50%', border: '1px solid rgba(200,140,40,0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="52" height="52" viewBox="0 0 52 52" fill="none">
            <circle cx="26" cy="26" r="22" stroke="rgba(200,140,40,0.6)" strokeWidth="1.5" />
            <circle cx="26" cy="26" r="6"  stroke="rgba(200,140,40,0.6)" strokeWidth="1.5" />
            {Array.from({ length: 8 }).map((_, i) => {
              const a = (i / 8) * Math.PI * 2
              return (
                <line key={i}
                  x1={26 + Math.cos(a) * 6}  y1={26 + Math.sin(a) * 6}
                  x2={26 + Math.cos(a) * 22} y2={26 + Math.sin(a) * 22}
                  stroke="rgba(200,140,40,0.6)" strokeWidth="1"
                />
              )
            })}
          </svg>
        </div>
      </div>

      <h1 style={{ fontFamily: 'Georgia,"Times New Roman",serif', fontSize: 'clamp(28px,5vw,48px)', fontWeight: 700, color: '#F5E8C8', letterSpacing: '0.12em', textTransform: 'uppercase', margin: 0, marginBottom: 12, textAlign: 'center' }}>
        Inside the Yurt
      </h1>
      <p style={{ color: 'rgba(200,140,40,0.8)', fontSize: 14, letterSpacing: '0.18em', textTransform: 'uppercase', margin: 0, marginBottom: 8, fontFamily: 'Georgia,serif' }}>
        Kyrgyz · Kazakh
      </p>
      <p style={{ color: 'rgba(240,220,180,0.45)', fontSize: 13, margin: 0, marginBottom: 48, textAlign: 'center', maxWidth: 340, lineHeight: 1.6, fontFamily: 'system-ui,sans-serif' }}>
        A 3D walkthrough of nomadic dwellings from the Central Asian steppe
      </p>

      <button
        onClick={onStart}
        style={{ background: 'transparent', border: '1px solid rgba(200,140,40,0.6)', color: '#F5E8C8', padding: '14px 44px', fontSize: 13, letterSpacing: '0.22em', textTransform: 'uppercase', cursor: 'pointer', fontFamily: 'Georgia,serif', marginBottom: 48 }}
        onMouseEnter={e => { (e.target as HTMLButtonElement).style.background = 'rgba(200,140,40,0.15)' }}
        onMouseLeave={e => { (e.target as HTMLButtonElement).style.background = 'transparent' }}
      >
        Begin Exploration
      </button>

      <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', justifyContent: 'center', color: 'rgba(240,220,180,0.35)', fontSize: 11, letterSpacing: '0.08em', fontFamily: 'system-ui,sans-serif' }}>
        {[['WASD', 'Move'], ['Drag', 'Look'], ['Space', 'Jump'], ['E / Tap', 'Examine'], ['Shift', 'Sprint']].map(([k, v]) => (
          <div key={k} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
            <span style={{ border: '1px solid rgba(200,140,40,0.35)', borderRadius: 3, padding: '2px 8px', color: 'rgba(200,140,40,0.6)' }}>{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Time-of-day button bar ────────────────────────────────────────────────────

const TOD_LABELS: Array<{ key: TimeOfDay; icon: string }> = [
  { key: 'dawn',  icon: '🌅' },
  { key: 'day',   icon: '☀️' },
  { key: 'dusk',  icon: '🌇' },
  { key: 'night', icon: '🌙' },
]

function TODBar({
  current, onChange,
}: { current: TimeOfDay; onChange: (t: TimeOfDay) => void }) {
  return (
    <div style={{
      position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)',
      display: 'flex', gap: 6, zIndex: 20,
    }}>
      {TOD_LABELS.map(({ key, icon }) => {
        const active = current === key
        return (
          <button
            key={key}
            onClick={() => onChange(key)}
            style={{
              background: active ? 'rgba(200,140,40,0.22)' : 'rgba(8,4,2,0.65)',
              border: `1px solid ${active ? 'rgba(200,140,40,0.75)' : 'rgba(200,140,40,0.22)'}`,
              color: active ? '#F5E8C8' : 'rgba(240,220,180,0.45)',
              padding: '5px 13px', fontSize: 11,
              letterSpacing: '0.14em', textTransform: 'uppercase',
              cursor: 'pointer', fontFamily: 'Georgia,serif', borderRadius: 3,
              backdropFilter: 'blur(4px)',
            }}
          >
            {icon} {key}
          </button>
        )
      })}
    </div>
  )
}

// ─── Drag-to-look hint ────────────────────────────────────────────────────────

function DragHint() {
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const t = setTimeout(() => setVisible(false), 4000)
    return () => clearTimeout(t)
  }, [])
  if (!visible) return null
  return (
    <div style={{
      position: 'fixed', top: 56, left: '50%', transform: 'translateX(-50%)',
      background: 'rgba(10,6,2,0.7)', border: '1px solid rgba(200,140,40,0.3)',
      color: 'rgba(240,220,180,0.8)', padding: '8px 20px', borderRadius: 4,
      fontSize: 12, letterSpacing: '0.1em', fontFamily: 'Georgia,serif',
      pointerEvents: 'none', zIndex: 25,
      animation: 'fadeOut 1s ease 3s forwards',
    }}>
      <style>{`@keyframes fadeOut{to{opacity:0}}`}</style>
      Hold and drag to look around · Space to jump
    </div>
  )
}

// ─── Main game component ───────────────────────────────────────────────────────

function YurtGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sceneRef  = useRef<YurtScene | null>(null)

  const [gameStarted,    setGameStarted]    = useState(false)
  const [selectedHotspot, setSelectedHotspot] = useState<YurtHotspot | null>(null)
  const [timeOfDay,      setTimeOfDay]      = useState<TimeOfDay>('day')

  // Per-frame DOM refs — bypasses React reconciler
  const crosshairRef = useRef<HTMLDivElement>(null)
  const hintRef      = useRef<HTMLDivElement>(null)

  const handleStart = useCallback(() => {
    setGameStarted(true)
    sceneRef.current?.setActive(true)
  }, [])

  const handleTOD = useCallback((tod: TimeOfDay) => {
    setTimeOfDay(tod)
    sceneRef.current?.setTimeOfDay(tod)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const callbacks: SceneCallbacks = {
      onHotspotSelect: hotspot => setSelectedHotspot(hotspot),

      onHotspotHoverDOM: hotspot => {
        if (crosshairRef.current) {
          crosshairRef.current.style.color     = hotspot ? '#FFD700' : 'rgba(255,255,255,0.75)'
          crosshairRef.current.style.transform = hotspot
            ? 'translate(-50%,-50%) scale(1.4)'
            : 'translate(-50%,-50%) scale(1)'
        }
        if (hintRef.current) {
          hintRef.current.style.opacity = hotspot ? '1' : '0'
          if (hotspot) hintRef.current.textContent = `[ E ]   ${hotspot.name}`
        }
      },

    }

    const scene = new YurtScene(canvas, callbacks)
    sceneRef.current = scene
    scene.animate()

    return () => {
      scene.dispose()
      sceneRef.current = null
    }
  }, [])

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 10, background: '#000' }}>
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />

      {!gameStarted && <LandingOverlay onStart={handleStart} />}

      {gameStarted && (
        <>
          {/* Crosshair */}
          <div
            ref={crosshairRef}
            style={{
              position: 'fixed', left: '50%', top: '50%',
              transform: 'translate(-50%,-50%)',
              color: 'rgba(255,255,255,0.75)',
              fontSize: 20, pointerEvents: 'none', userSelect: 'none',
              transition: 'color 0.15s, transform 0.15s',
              lineHeight: 1, zIndex: 20,
            }}
          >+</div>

          {/* Hotspot examine hint */}
          <div
            ref={hintRef}
            style={{
              position: 'fixed', left: '50%', top: 'calc(50% + 28px)',
              transform: 'translateX(-50%)',
              color: 'rgba(200,140,40,0.9)', fontSize: 12,
              letterSpacing: '0.18em', textTransform: 'uppercase',
              fontFamily: 'Georgia,serif', pointerEvents: 'none',
              userSelect: 'none', opacity: 0, transition: 'opacity 0.2s',
              textShadow: '0 1px 8px rgba(0,0,0,0.9)', whiteSpace: 'nowrap',
              zIndex: 20,
            }}
          />

          {/* Time-of-day selector */}
          <TODBar current={timeOfDay} onChange={handleTOD} />

          {/* Drag & jump hint */}
          <DragHint />

          {/* Controls reminder */}
          <div style={{
            position: 'fixed', bottom: 20, left: 24,
            color: 'rgba(240,220,180,0.3)', fontSize: 11,
            letterSpacing: '0.08em', fontFamily: 'system-ui,sans-serif',
            pointerEvents: 'none', zIndex: 20, lineHeight: 1.9,
          }}>
            WASD — Move &nbsp;|&nbsp; Drag — Look &nbsp;|&nbsp; Space — Jump &nbsp;|&nbsp; E — Examine
          </div>
        </>
      )}

      {selectedHotspot && (
        <InfoPanel hotspot={selectedHotspot} onClose={() => setSelectedHotspot(null)} />
      )}
    </div>
  )
}
