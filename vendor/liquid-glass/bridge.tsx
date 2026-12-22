import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { GlassLayer, GlassStyles, type GlassMaterial, type GlassOptics } from './src/glass-layer'
import { GlassLens } from './src/glass-lens'
import { GlassCard } from './src/glass-card'
import { GlassBadge } from './src/glass-badge'
import { GlassPopupAnchor, GlassPopupSurface, useGlassPopup } from './src/glass-popup'
import { drawTrack, roundRect, scaleOptics } from './src/controls/glass/draw'
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from './src/controls/glass/physics'
import { useGlassCanvas } from './src/controls/glass/useGlassCanvas'

/**
 * Guard against engine.ts / controls/glass/runtime.ts Space/Enter global flash:
 * When no control is focused (document.activeElement === document.body),
 * engine.ts checks `document.activeElement.contains(v.canvas)`, which evaluates true
 * for EVERY glass surface on the page, flashing all buttons on Spacebar pause/play.
 * Registered at module load (before getGlassEngine() binds its own window capture listener).
 */
function ensureFocusSink(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null
  let sink = document.getElementById('rikaFocusSink')
  if (!sink) {
    sink = document.createElement('span')
    sink.id = 'rikaFocusSink'
    sink.tabIndex = -1
    sink.setAttribute('aria-hidden', 'true')
    sink.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;outline:none;'
    document.body.appendChild(sink)
  }
  return sink
}

if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return
      const active = document.activeElement
      if (
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (active.tagName === 'DIV' && active.querySelector('[data-glass-host]'))
      ) {
        const sink = ensureFocusSink()
        if (sink) sink.focus({ preventScroll: true })
      }
    },
    true,
  )
}

/**
 * Exact official CARD_OPTICS & DARK constants copied verbatim from glass-card.tsx.
 */
const CARD_OPTICS: GlassOptics = {
  bendMode: 'radial',
  borderColor: '#000000',
  borderAlpha: 0,
  borderWidth: 0.95,
  outlineColor: '#000000',
  outlineAlpha: 0,
  outlineWidth: 0.1,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  refraction: 1.15,
  bendDepth: 0.72,
  bendCurve: 11,
  dispersion: 0.16,
  magnify: 0,
  light: 0.56,
  rim: 1.0,
  cursorLight: true,
  shadow: 0,
  dark: {
    tintColor: '#1a1c24',
    tint: 0.24,
    borderColor: '#ffffff',
    borderAlpha: 0.52,
    outlineColor: '#000000',
    outlineAlpha: 0.18,
  },
}

const FLOAT_PANEL_OPTICS: GlassOptics = {
  ...CARD_OPTICS,
  dispersion: 0.05,
  light: 0.25,
  rim: 0.65,
  cursorLight: false,
  dark: {
    tintColor: '#22242c',
    tint: 0.64,
    borderColor: '#ffffff',
    borderAlpha: 0.42,
    outlineColor: '#000000',
    outlineAlpha: 0.17,
  },
}

const MINI_LYRIC_OPTICS: GlassOptics = {
  ...CARD_OPTICS,
  refraction: 0.9,
  dispersion: 0.08,
  light: 0.35,
  rim: 0.72,
  cursorLight: false,
  dark: {
    tintColor: '#1b1d25',
    tint: 0.48,
    borderColor: '#ffffff',
    borderAlpha: 0.46,
    outlineColor: '#000000',
    outlineAlpha: 0.16,
  },
}

const CLEAR_BTN_OPTICS: GlassOptics = {
  dispersion: 0.12,
  light: 0.42,
  rim: 0.78,
  fresnel: 0.48,
  reflection: 0.48,
  caustic: 0.42,
  mirror: 0.85,
  cursorLight: true,
  dark: {
    tintColor: '#2a2d36',
    tint: 0.28,
    borderColor: '#ffffff',
    borderAlpha: 0.40,
    outlineColor: '#000000',
    outlineAlpha: 0.15,
  },
}

const TINTED_BTN_OPTICS: GlassOptics = {
  light: 0.42,
  rim: 0.72,
  fresnel: 0.45,
  reflection: 0.45,
  caustic: 0.40,
}

// The exact installed official GlassSearch optics. These native controls filter one list, so keep their list/input behavior per the Search docs.
const FILTER_SEARCH_OPTICS: GlassOptics = {
  outlineColor: '#000000',
  outlineAlpha: 0.13,
  outlineWidth: 0.85,
  inner: 0.25,
  reflection: 0.25,
  caustic: 0.25,
  rim: 0.75,
  mirror: 0.25,
  saturation: 2,
  shadow: 1.74,
  shadowSoftness: 4.17,
  shadowOffset: 1.82,
  shadowFlush: true,
}

type LayerKind = 'update-badge' | 'home-card' | 'card-live' | 'mini-lyric' | 'card' | 'panel' | 'btn-clear' | 'btn-tinted' | 'filter-search'

type SurfaceEntry = {
  id: number
  el: HTMLElement
  kind: LayerKind
}

type LensEntry = {
  id: number
  el: HTMLElement
}

function isLightTheme(): boolean {
  const t = document.documentElement.dataset.theme || ''
  return t === 'paper' || t === 'mist'
}

function resolvePrimaryHex(): string {
  try {
    const c = getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim()
    if (/^#[0-9a-fA-F]{6}$/.test(c)) return c
    const tmp = document.createElement('span')
    tmp.style.color = c || '#3291FF'
    tmp.style.display = 'none'
    document.body.appendChild(tmp)
    const rgb = getComputedStyle(tmp).color
    tmp.remove()
    const m = rgb.match(/\d+/g)
    if (m && m.length >= 3) {
      return '#' + m.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')
    }
  } catch {}
  return '#3291FF'
}

/**
 * Verbatim Switch.tsx WebGL2 canvas mounted via React Portal onto `.amll-sw` / `[role="switch"]`.
 */
function SwitchPortal({ btn }: { btn: HTMLElement }) {
  const TRACK = { w: 137, h: 60 }
  const KNOB = { w: 81, h: 51 }
  const PAD = (TRACK.h - KNOB.h) / 2
  const MARGIN = { x: 60, top: 50, bottom: 130 }
  const h = 26
  const unit = h / TRACK.h
  const w = TRACK.w * unit
  const travel = TRACK.w - KNOB.w - PAD * 2

  const [on, setOn] = useState<boolean>(() => btn.getAttribute('aria-checked') === 'true')
  const sim = useRef({
    pos: { x: btn.getAttribute('aria-checked') === 'true' ? 1 : 0, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
    pressed: false,
    dragPos: null as number | null,
  })
  const drag = useRef<{ id: number; startX: number; startPos: number; moved: boolean } | null>(null)
  const onRef = useRef(on)
  onRef.current = on

  useEffect(() => {
    btn.classList.add('lg-webgl-switch')
    btn.style.touchAction = 'none'
    const sync = () => setOn(btn.getAttribute('aria-checked') === 'true')
    const mo = new MutationObserver(sync)
    mo.observe(btn, { attributes: true, attributeFilter: ['aria-checked'] })
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return
      sim.current.pressed = true
      drag.current = { id: e.pointerId, startX: e.clientX, startPos: onRef.current ? 1 : 0, moved: false }
      try { btn.setPointerCapture(e.pointerId) } catch {}
    }
    const move = (e: PointerEvent) => {
      const d = drag.current
      if (!d || e.pointerId !== d.id) return
      const dx = e.clientX - d.startX
      if (!d.moved && Math.abs(dx) < 3) return
      d.moved = true
      sim.current.dragPos = saturate(d.startPos + dx / (travel * unit))
    }
    const up = (e: PointerEvent) => {
      const d = drag.current
      sim.current.pressed = false
      if (d && e.pointerId === d.id) {
        drag.current = null
        const dragged = d.moved
        const endPos = sim.current.dragPos
        sim.current.dragPos = null
        if (dragged && endPos !== null) {
          const wantOn = endPos >= 0.5
          if (wantOn !== onRef.current) btn.click()
          // Prevent native click from double-toggling after drag
          const stop = (ev: MouseEvent) => { ev.stopImmediatePropagation(); ev.preventDefault() }
          btn.addEventListener('click', stop, { capture: true, once: true })
          setTimeout(() => btn.removeEventListener('click', stop, { capture: true }), 50)
        }
      }
    }
    btn.addEventListener('pointerdown', down)
    btn.addEventListener('pointermove', move)
    btn.addEventListener('pointerup', up)
    btn.addEventListener('pointercancel', up)
    return () => {
      mo.disconnect()
      btn.removeEventListener('pointerdown', down)
      btn.removeEventListener('pointermove', move)
      btn.removeEventListener('pointerup', up)
      btn.removeEventListener('pointercancel', up)
    }
  }, [btn, w, travel, unit])

  const { canvasRef } = useGlassCanvas({
    width: (TRACK.w + MARGIN.x * 2) * unit,
    height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
    unit,
    cursorLight: true,
    step(dt, reduced) {
      const s = sim.current
      const target = s.dragPos ?? (onRef.current ? 1 : 0)
      if (reduced) {
        s.pos = { x: target, v: 0 }
        s.press = { x: s.pressed ? 1 : 0, v: 0 }
        return false
      }
      const travelling = s.dragPos === null && Math.abs(s.pos.x - target) > 0.08
      const a = s.dragPos !== null ? stepSpring(s.pos, target, 40, 1, dt) : stepSpring(s.pos, target, 15, 0.72, dt)
      const b = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt)
      return a || b
    },
    draw(bg, _fg, tokens) {
      const s = sim.current
      const accent = '#34c759'
      drawTrack(bg, {
        x: MARGIN.x * unit,
        y: (MARGIN.top + TRACK.h / 2) * unit,
        length: w,
        height: h,
        fillEnd: (MARGIN.x + TRACK.w) * unit,
        track: tokens.track,
        accent,
        fillOpacity: saturate(s.pos.x),
      })
      const lensScale = 1.45
      const k = (KNOB.h * lensScale) / 120
      const o = { ...scaleOptics(sliderOptics, k), refraction: 26, cornerRadius: 999 }
      const lens = pressedLens(s.press.x, KNOB, { w: KNOB.w * lensScale, h: KNOB.h * lensScale }, 1, o)
      return {
        ...lens,
        x: MARGIN.x + PAD + KNOB.w / 2 + s.pos.x * travel,
        y: MARGIN.top + TRACK.h / 2,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef',
      }
    },
  })

  return createPortal(
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'absolute',
        pointerEvents: 'none',
        left: `${-MARGIN.x * unit}px`,
        top: `${-MARGIN.top * unit}px`,
        width: `${(TRACK.w + MARGIN.x * 2) * unit}px`,
        height: `${(TRACK.h + MARGIN.top + MARGIN.bottom) * unit}px`,
      }}
    />,
    btn,
  )
}

/**
 * Official RangeSlider optics and springs adapted to a compact settings range.
 */
function SliderPortal({ inp }: { inp: HTMLInputElement }) {
  const TRACK = 32
  const LENS = { w: 205, h: 94 }
  const REST = { w: 132, h: 68 }
  const MARGIN = { x: 80, top: 80, bottom: 220 }
  const trackH = 5.5
  const unit = trackH / TRACK

  const [wrap, setWrap] = useState<HTMLElement | null>(null)
  const [boxW, setBoxW] = useState(160)
  const [, bump] = useState(0)
  const readFrac = () => {
    const min = Number(inp.min || 0)
    const max = Number(inp.max || 100)
    const val = Number(inp.value || 0)
    return max > min ? Math.max(0, Math.min(1, (val - min) / (max - min))) : 0
  }
  const sim = useRef({
    pos: { x: readFrac(), v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
    pressed: false,
  })

  useEffect(() => {
    let w = inp.parentElement
    if (!w || !w.classList.contains('lg-slider-wrap')) {
      w = document.createElement('span')
      w.className = 'lg-slider-wrap'
      w.style.cssText = 'position:relative;display:inline-flex;align-items:center;flex:1 1 150px;min-width:140px;width:100%;height:28px;overflow:visible;'
      if (inp.parentNode) {
        inp.parentNode.insertBefore(w, inp)
        w.appendChild(inp)
      }
    }
    w.style.setProperty('--rika-range-thumb-width', `${REST.w * unit}px`)
    inp.classList.add('lg-webgl-slider')
    const syncNativeFill = () => inp.style.setProperty('--p', `${readFrac() * 100}%`)
    syncNativeFill()
    setWrap(w)
    const measure = () => {
      const r = w!.getBoundingClientRect()
      if (r.width > 20) {
        setBoxW(Math.round(r.width))
        bump((n) => n + 1)
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(w)
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) measure()
    })
    io.observe(w)
    const down = () => { sim.current.pressed = true; bump((n) => n + 1) }
    const up = () => { if (sim.current.pressed) { sim.current.pressed = false; bump((n) => n + 1) } }
    const onInp = () => { syncNativeFill(); bump((n) => n + 1) }
    inp.addEventListener('pointerdown', down)
    inp.addEventListener('input', onInp)
    inp.addEventListener('change', onInp)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      ro.disconnect()
      io.disconnect()
      inp.classList.remove('lg-webgl-slider')
      inp.removeEventListener('pointerdown', down)
      inp.removeEventListener('input', onInp)
      inp.removeEventListener('change', onInp)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [inp])

  const spanDesign = boxW / unit
  const travel = Math.max(1, spanDesign - REST.w)
  const { canvasRef } = useGlassCanvas({
    width: boxW + MARGIN.x * 2 * unit,
    height: (TRACK + MARGIN.top + MARGIN.bottom) * unit,
    unit,
    cursorLight: true,
    step(dt, reduced) {
      const s = sim.current
      const target = readFrac()
      if (reduced) {
        s.pos = { x: target, v: 0 }
        s.press = { x: s.pressed ? 1 : 0, v: 0 }
        return false
      }
      const a = stepSpring(s.pos, target, 32, 0.9, dt)
      const b = stepSpring(s.press, s.pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt)
      return a || b
    },
    draw(bg, _fg, tokens) {
      const s = sim.current
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() || '#3291ff'
      const cxDesign = MARGIN.x + REST.w / 2 + s.pos.x * travel
      drawTrack(bg, {
        x: MARGIN.x * unit,
        y: (MARGIN.top + TRACK / 2) * unit,
        length: boxW,
        height: trackH,
        fillEnd: cxDesign * unit,
        track: tokens.track,
        accent,
        fillOpacity: 1,
      })
      const lens = pressedLens(s.press.x, REST, LENS, 1, sliderOptics)
      return {
        ...lens,
        x: cxDesign,
        y: MARGIN.top + TRACK / 2,
        stretchX: 1 + Math.min(0.18, Math.abs(s.pos.v) * 0.04),
        stretchY: 1,
        shiftX: 0,
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef',
      }
    },
  }, !!wrap)

  if (!wrap) return null
  return createPortal(
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'absolute',
        pointerEvents: 'none',
        zIndex: 1,
        left: `${-MARGIN.x * unit}px`,
        top: `${14 - (MARGIN.top + TRACK / 2) * unit}px`,
        width: `${boxW + MARGIN.x * 2 * unit}px`,
        height: `${(TRACK + MARGIN.top + MARGIN.bottom) * unit}px`,
      }}
    />,
    wrap,
  )
}

/**
 * Official checkbox glass cap and mark, mounted on a native RIKA label/input.
 * The native input remains the sole keyboard and form control.
 */
function CheckboxPortal({ inp }: { inp: HTMLInputElement }) {
  const label = inp.closest<HTMLElement>('.lg-cb')
  const BOX = 100
  const MARGIN = { x: 40, top: 40, bottom: 120 }
  const CAP = 1.2
  const SWELL = 1.18
  const box = 22
  const unit = box / BOX
  const radius = 30
  const [pressed, setPressed] = useState(false)
  const sim = useRef({
    fill: { x: inp.checked ? 1 : 0, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
  })
  const { canvasRef, invalidate } = useGlassCanvas({
    width: (BOX + MARGIN.x * 2) * unit,
    height: (BOX + MARGIN.top + MARGIN.bottom) * unit,
    unit,
    step(dt, reduced) {
      const s = sim.current
      if (reduced) {
        s.fill = { x: inp.checked ? 1 : 0, v: 0 }
        s.press = { x: pressed ? 1 : 0, v: 0 }
        return false
      }
      const a = stepSpring(s.fill, inp.checked ? 1 : 0, 18, 1, dt)
      const b = stepSpring(s.press, pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt)
      return a || b
    },
    draw(bg, _fg, tokens) {
      const { fill, press } = sim.current
      const x = MARGIN.x * unit
      const y = MARGIN.top * unit
      const cx = x + box / 2
      const cy = y + box / 2
      roundRect(bg, x, y, box, box, radius * unit)
      bg.fillStyle = tokens.well
      bg.fill()
      const progress = saturate(fill.x)
      if (progress > 0) {
        bg.save()
        bg.globalAlpha = progress
        roundRect(bg, x, y, box, box, radius * unit)
        bg.fillStyle = resolvePrimaryHex()
        bg.fill()
        if (progress > 0.02) {
          bg.strokeStyle = '#ffffff'
          bg.lineWidth = box * 0.13
          bg.lineCap = 'round'
          bg.lineJoin = 'round'
          const l1 = Math.hypot(0.19, 0.22) * box
          const l2 = Math.hypot(0.37, -0.4) * box
          bg.setLineDash([l1 + l2, l1 + l2])
          bg.lineDashOffset = (l1 + l2) * (1 - progress)
          bg.beginPath()
          bg.moveTo(cx - 0.27 * box, cy + 0.02 * box)
          bg.lineTo(cx - 0.08 * box, cy + 0.24 * box)
          bg.lineTo(cx + 0.29 * box, cy - 0.16 * box)
          bg.stroke()
        }
        bg.restore()
      }
      const scaled = scaleOptics(sliderOptics, (BOX * CAP * SWELL) / 120)
      const optics = { ...scaled, restRefraction: scaled.refraction * 0.55, cornerRadius: radius * CAP * SWELL }
      const lens = pressedLens(press.x, { w: BOX * CAP, h: BOX * CAP }, { w: BOX * CAP * SWELL, h: BOX * CAP * SWELL }, 0, optics)
      lens.radius = radius * (lens.hy / (BOX / 2))
      return { ...lens, x: MARGIN.x + BOX / 2, y: MARGIN.top + BOX / 2, stretchX: 1, stretchY: 1, shiftX: 0 }
    },
  }, !!label)
  useEffect(() => {
    if (!label) return
    const down = (event: PointerEvent) => { if (event.button === 0) setPressed(true) }
    const up = () => setPressed(false)
    label.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    inp.addEventListener('change', invalidate)
    document.addEventListener('rika-checkbox-sync', invalidate)
    return () => {
      label.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      inp.removeEventListener('change', invalidate)
      document.removeEventListener('rika-checkbox-sync', invalidate)
    }
  }, [label, inp, invalidate])
  return label && createPortal(
    <canvas ref={canvasRef} aria-hidden="true" style={{
      position: 'absolute',
      pointerEvents: 'none',
      left: '50%',
      top: '50%',
      transform: `translate(${-(MARGIN.x + BOX / 2) * unit}px, ${-(MARGIN.top + BOX / 2) * unit}px)`,
      width: (BOX + MARGIN.x * 2) * unit,
      height: (BOX + MARGIN.top + MARGIN.bottom) * unit,
    }} />,
    label,
  )
}

/**
 * Syncs `<span data-glass-highlight>` onto the selected option inside a tablist/radiogroup
 * and returns a string key representing the active option index so `<GlassLens value={val} />` triggers smoothly.
 */
function syncLensHighlight(container: HTMLElement): string {
  const opts = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]'))
  let activeIdx = -1
  opts.forEach((opt, i) => {
    const sel = opt.getAttribute('aria-selected') === 'true' || opt.getAttribute('aria-checked') === 'true'
    if (sel) activeIdx = i
    let hl = opt.querySelector<HTMLElement>(':scope > [data-glass-highlight]')
    if (sel) {
      if (!hl) {
        hl = document.createElement('span')
        hl.setAttribute('data-glass-highlight', '')
        hl.className = 'lg-lens-hl'
        opt.insertBefore(hl, opt.firstChild)
      }
    } else if (hl) {
      hl.remove()
    }
  })
  return String(activeIdx)
}

function LensPortal({ el }: { el: HTMLElement }) {
  const [val, setVal] = useState<string>(() => syncLensHighlight(el))

  useEffect(() => {
    el.setAttribute('data-glass-host', '')
    el.classList.add('lg-lens-group')
    setVal(syncLensHighlight(el))

    const mo = new MutationObserver(() => {
      const next = syncLensHighlight(el)
      setVal((prev) => (prev === next ? prev : next))
    })
    mo.observe(el, { attributes: true, subtree: true, attributeFilter: ['aria-selected', 'aria-checked'] })
    return () => {
      mo.disconnect()
      el.classList.remove('lg-lens-group')
    }
  }, [el])

  return createPortal(<GlassLens value={val} />, el)
}

function SurfacePortal({ el, kind }: { el: HTMLElement; kind: LayerKind }) {
  useEffect(() => {
    if (kind === 'home-card' || kind === 'update-badge') return
    el.setAttribute('data-glass-host', '')
    return () => {
      el.removeAttribute('data-glass-host')
    }
  }, [el, kind])

  if (kind === 'update-badge') {
    return createPortal(<GlassBadge className="rika-update-glass" tint={0.76} speed={0.25}>新版本</GlassBadge>, el)
  }
  if (kind === 'home-card') {
    return createPortal(<GlassCard className="rika-home-glass-card rounded-rika" tint={0.43} blur={3} data-glass-passive="" aria-hidden="true" />, el)
  }
  if (kind === 'card-live') {
    return createPortal(
      <GlassLayer material="clear" tint={0.48} blur={1.5} live={false} swell={false} pull={false} optics={CARD_OPTICS} />,
      el,
    )
  }
  if (kind === 'mini-lyric') {
    return createPortal(
      <GlassLayer material="clear" tint={0.62} blur={3.5} live={false} swell={false} pull={false} optics={MINI_LYRIC_OPTICS} />,
      el,
    )
  }
  if (kind === 'card') {
    return createPortal(
      <GlassLayer material="clear" tint={0.72} blur={3} live={false} swell={false} pull={false} optics={CARD_OPTICS} />,
      el,
    )
  }
  if (kind === 'panel') {
    return createPortal(
      <GlassLayer material="clear" tint={0.78} blur={4} live={false} swell={false} pull={false} optics={FLOAT_PANEL_OPTICS} />,
      el,
    )
  }
  if (kind === 'filter-search') {
    return createPortal(
      <GlassLayer material="clear" tint={0.74} blur={3.5} swell={false} pull={false} optics={FILTER_SEARCH_OPTICS} />,
      el,
    )
  }
  if (kind === 'btn-tinted') {
    return createPortal(<GlassLayer material="tinted" swell={true} pull={false} optics={TINTED_BTN_OPTICS} />, el)
  }
  return createPortal(
    <GlassLayer material="clear" tint={0.22} blur={1.5} swell={true} pull={false} optics={CLEAR_BTN_OPTICS} />,
    el,
  )
}

const SURFACE_RULES: Array<{ selector: string; kind: LayerKind }> = [
  // Primary floating surfaces (real radial rim refraction over scrolling content)
  { selector: '.player', kind: 'card-live' },
  { selector: '.home-daily-hero', kind: 'home-card' },
  { selector: '#aboutNewBadge:not([hidden])', kind: 'update-badge' },
  { selector: '#backToTopBtn', kind: 'btn-clear' },
  // Popovers, dropdowns, modals, queue drawer
  // The queue drawer stays on one live CSS backdrop throughout its transition.
  // Small anchored menus use native live backdrop-filter: opening or scrolling
  // behind them must not leave an opaque cached image of the previous frame.
  { selector: '.modal-card', kind: 'panel' },
  // Primary tinted liquid glass buttons (pull=false prevents colliding/melting with adjacent controls)
  { selector: '.pl-play', kind: 'btn-tinted' },
  { selector: '.ctrl--play', kind: 'btn-tinted' },
  // Clear refractive glass controls
  { selector: '.netease-contact-search, .bdl-search, .pl-filter', kind: 'filter-search' },
  { selector: '#settingsBtn', kind: 'btn-clear' },
  { selector: '#miniBtn', kind: 'btn-clear' },
  { selector: '#paletteBtn, #accountInboxBtn', kind: 'btn-clear' },
  { selector: '#accountBtn', kind: 'btn-clear' },
  { selector: '.win-btns', kind: 'btn-clear' },
]

const LENS_SELECTOR = '.set-tabs, .seg, .amll-seg, .amll-subtabs, .stats-tabs, .stats-period-tabs'
const SWITCH_SELECTOR = '.amll-sw, .amll-switch, [role="switch"]'
const SLIDER_SELECTOR = '#settingsView input[type="range"]'
const CHECKBOX_SELECTOR = '.lg-cb input[data-rika-glass-checkbox]:not(:disabled)'

type SettingsSelectHost = { id: number; anchor: HTMLElement; panel: HTMLElement }

function SettingsSelectPopup({ host }: { host: SettingsSelectHost }) {
  // Use the exact installed GlassSelect material/motion with the app's native select
  // as the backing store (no second React/SDK model for the output device).
  const popup = useGlassPopup({ tempo: 'quick' })
  return (
    <>
      {createPortal(<GlassPopupAnchor popup={popup} />, host.anchor)}
      {createPortal(<GlassPopupSurface popup={popup} />, host.panel)}
    </>
  )
}

function SettingsSelectGlass() {
  const [host, setHost] = useState<SettingsSelectHost | null>(null)
  useEffect(() => {
    const change = (event: Event) => {
      const next = (event as CustomEvent<SettingsSelectHost | null>).detail
      if (next?.anchor.isConnected && next.panel.isConnected && !window.matchMedia('(forced-colors: active)').matches) {
        delete next.panel.dataset.glassOff
        setHost(next)
      } else setHost(null)
    }
    window.addEventListener('rika-settings-select-glass', change)
    return () => window.removeEventListener('rika-settings-select-glass', change)
  }, [])
  return host && <SettingsSelectPopup key={host.id} host={host} />
}

function RikaLiquidGlassApp() {
  const [surfaces, setSurfaces] = useState<SurfaceEntry[]>([])
  const [lenses, setLenses] = useState<LensEntry[]>([])
  const [switches, setSwitches] = useState<Array<{ id: number; el: HTMLElement }>>([])
  const [sliders, setSliders] = useState<Array<{ id: number; el: HTMLInputElement }>>([])
  const [checkboxes, setCheckboxes] = useState<Array<{ id: number; el: HTMLInputElement }>>([])
  const idRef = useRef(1)
  const surfMapRef = useRef<Map<HTMLElement, SurfaceEntry>>(new Map())
  const lensMapRef = useRef<Map<HTMLElement, LensEntry>>(new Map())
  const swMapRef = useRef<Map<HTMLElement, { id: number; el: HTMLElement }>>(new Map())
  const slMapRef = useRef<Map<HTMLInputElement, { id: number; el: HTMLInputElement }>>(new Map())

  useEffect(() => {
    let raf = 0
    const checkboxObservers = new Map<HTMLInputElement, number>()
    const visibleCheckboxes = new Map<HTMLInputElement, number>()
    const asleep = () => document.documentElement.dataset.rikaPresentation === 'hidden'
    const checkboxIO = new IntersectionObserver((entries) => {
      if (asleep()) return
      for (const entry of entries) {
        const input = entry.target as HTMLInputElement
        const id = checkboxObservers.get(input)
        if (id && entry.isIntersecting && input.isConnected && !input.disabled) visibleCheckboxes.set(input, id)
        else visibleCheckboxes.delete(input)
      }
      setCheckboxes(Array.from(visibleCheckboxes, ([el, id]) => ({ el, id })))
    }, { rootMargin: '32px' })

    // Keep the native/CSS fallback for the first frame of a newly shown view.
    // Portal unmounts delete their GL textures/resting canvases; the engine's
    // intersection flag alone only skips drawing, not allocation.
    const shown = (el: HTMLElement) =>
      el.isConnected && !el.closest('[hidden],dialog:not([open])') && el.getClientRects().length > 0

    const scan = () => {
      raf = 0
      const surfMap = surfMapRef.current
      const lensMap = lensMapRef.current
      let surfChanged = false
      let lensChanged = false

      if (asleep()) {
        // A hidden main window has no visual consumers. Disposing these
        // portals releases their cached GPU textures without touching audio.
        if (surfMap.size) { surfMap.clear(); setSurfaces([]) }
        if (lensMap.size) { lensMap.clear(); setLenses([]) }
        if (swMapRef.current.size) { swMapRef.current.clear(); setSwitches([]) }
        if (slMapRef.current.size) { slMapRef.current.clear(); setSliders([]) }
        for (const [inp] of checkboxObservers) checkboxIO.unobserve(inp)
        checkboxObservers.clear()
        if (visibleCheckboxes.size) { visibleCheckboxes.clear(); setCheckboxes([]) }
        return
      }

      // Prune hidden views as well as disconnected hosts.
      for (const [el] of surfMap) {
        if (!shown(el)) {
          surfMap.delete(el)
          surfChanged = true
        }
      }
      for (const [el] of lensMap) {
        if (!shown(el)) {
          lensMap.delete(el)
          lensChanged = true
        }
      }

      // Discover glass surfaces
      for (const rule of SURFACE_RULES) {
        document.querySelectorAll<HTMLElement>(rule.selector).forEach((el) => {
          if (el.closest('#lfAmll, #lyricsPanel, .amll-queue-pane')) return
          if (el.hasAttribute('data-no-glass') || !shown(el)) return
          if (!surfMap.has(el)) {
            surfMap.set(el, { id: idRef.current++, el, kind: rule.kind })
            surfChanged = true
          }
        })
      }

      // Only attach WebGL2 lenses & switches that are actually visible (slashes idle GPU/RAM & prevents Settings drag jank)
      document.querySelectorAll<HTMLElement>(LENS_SELECTOR).forEach((el) => {
        if (el.closest('#lfAmll, #lyricsPanel')) return
        if (el.offsetParent === null) return
        if (el.querySelectorAll('[role="tab"], [role="radio"]').length < 2) return
        if (!lensMap.has(el)) {
          lensMap.set(el, { id: idRef.current++, el })
          lensChanged = true
        }
      })

      const swMap = swMapRef.current
      const slMap = slMapRef.current
      let swChanged = false
      let slChanged = false
      for (const [el] of swMap) {
        if (!el.isConnected || el.offsetParent === null) { swMap.delete(el); swChanged = true }
      }
      for (const [el] of slMap) {
        if (!el.isConnected || el.offsetParent === null) { slMap.delete(el); slChanged = true }
      }
      document.querySelectorAll<HTMLElement>(SWITCH_SELECTOR).forEach((btn) => {
        if (btn.offsetParent === null) return
        if (!swMap.has(btn)) { swMap.set(btn, { id: idRef.current++, el: btn }); swChanged = true }
      })
      document.querySelectorAll<HTMLInputElement>(SLIDER_SELECTOR).forEach((inp) => {
        if (inp.offsetParent === null) return
        if (!slMap.has(inp)) { slMap.set(inp, { id: idRef.current++, el: inp }); slChanged = true }
      })

      for (const [inp] of checkboxObservers) {
        if (inp.isConnected && !inp.disabled) continue
        checkboxIO.unobserve(inp)
        checkboxObservers.delete(inp)
        if (visibleCheckboxes.delete(inp)) setCheckboxes(Array.from(visibleCheckboxes, ([el, id]) => ({ el, id })))
      }
      document.querySelectorAll<HTMLInputElement>(CHECKBOX_SELECTOR).forEach((inp) => {
        if (checkboxObservers.has(inp)) return
        checkboxObservers.set(inp, idRef.current++)
        checkboxIO.observe(inp)
      })

      if (surfChanged) setSurfaces(Array.from(surfMap.values()))
      if (lensChanged) setLenses(Array.from(lensMap.values()))
      if (swChanged) setSwitches(Array.from(swMap.values()))
      if (slChanged) setSliders(Array.from(slMap.values()))
    }

    const schedule = () => {
      if (!raf && !asleep()) raf = requestAnimationFrame(scan)
    }
    const presentationChanged = () => {
      if (asleep()) {
        if (raf) cancelAnimationFrame(raf)
        scan()
      } else schedule()
    }
    window.addEventListener('rika-presentation-change', presentationChanged)

    scan()

    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'attributes') {
          // Playback lyric updates can assign the same hidden value at 60 Hz.
          if (!(m.target instanceof Element) || m.oldValue === m.target.getAttribute(m.attributeName!)) continue
          schedule()
          break
        }
        if (m.type === 'childList' && (m.addedNodes.length || m.removedNodes.length)) {
          // Skip track list mutations (800+ song rows never contain glass hosts) to eliminate liked-songs click lag
          const tgt = m.target instanceof HTMLElement ? m.target : null
          if (tgt && (tgt.classList.contains('tracks') || tgt.closest('.tracks'))) continue
          let relevant = false
          m.addedNodes.forEach((n) => {
            if (n instanceof HTMLElement && n.tagName !== 'CANVAS' && !n.hasAttribute('data-glass-highlight')) {
              relevant = true
            }
          })
          if (m.removedNodes.length) relevant = true
          if (relevant) {
            schedule()
            break
          }
        }
      }
    })
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['hidden', 'open'] })

    // Only re-measure all glass hosts when theme/layout/accent actually changes (never on style/play/pause!)
    const rootMo = new MutationObserver(() => {
      document.querySelectorAll<HTMLElement>('[data-glass-host]').forEach((el) => {
        el.dispatchEvent(new Event('glass-measure'))
      })
      document.querySelectorAll<HTMLElement>(SWITCH_SELECTOR).forEach((btn) => {
        if (typeof (btn as any).__lgWake === 'function') (btn as any).__lgWake()
      })
    })
    rootMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-layout', 'data-accent'],
    })

    ;(window as any).__rikaGlassRefresh = (measureBackdropOnly?: boolean) => {
      schedule()
      // Only re-measure floating backdrop cards (#miniLyric) when requested — never flash buttons on play/pause!
      if (measureBackdropOnly) {
        const ml = document.getElementById('miniLyric')
        if (ml && ml.hasAttribute('data-glass-host')) ml.dispatchEvent(new Event('glass-measure'))
      }
      document.querySelectorAll<HTMLElement>(SWITCH_SELECTOR).forEach((btn) => {
        if (typeof (btn as any).__lgWake === 'function') (btn as any).__lgWake()
      })
    }

    return () => {
      if (raf) cancelAnimationFrame(raf)
      mo.disconnect()
      checkboxIO.disconnect()
      rootMo.disconnect()
      window.removeEventListener('rika-presentation-change', presentationChanged)
    }
  }, [])

  return (
    <>
      <GlassStyles />
      <SettingsSelectGlass />
      {surfaces.map((s) => (
        <SurfacePortal key={s.id} el={s.el} kind={s.kind} />
      ))}
      {lenses.map((l) => (
        <LensPortal key={l.id} el={l.el} />
      ))}
      {switches.map((sw) => (
        <SwitchPortal key={sw.id} btn={sw.el} />
      ))}
      {sliders.map((sl) => (
        <SliderPortal key={sl.id} inp={sl.el} />
      ))}
      {checkboxes.map((cb) => (
        <CheckboxPortal key={cb.id} inp={cb.el} />
      ))}
    </>
  )
}

function boot() {
  if (document.getElementById('rika-lg-root')) return
  const mount = () => {
    if (document.getElementById('rika-lg-root')) return
    const host = document.createElement('div')
    host.id = 'rika-lg-root'
    host.style.display = 'none'
    document.body.appendChild(host)
    createRoot(host).render(<RikaLiquidGlassApp />)
  }
  // If splash animation is active, wait until splash finishes so WebGL2 init never stutters the handwriting SVG
  const splashOn = (() => {
    try { return localStorage.getItem('rika-splash') !== 'off' } catch { return true }
  })()
  if (splashOn && document.getElementById('rikaSplashBackdrop')) {
    let mounted = false
    const go = () => { if (!mounted) { mounted = true; mount() } }
    window.addEventListener('rika-splash-done', go, { once: true })
    setTimeout(go, 2400)
  } else {
    mount()
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}
