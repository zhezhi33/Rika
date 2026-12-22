;(function () {
  'use strict'
  if (typeof Element.prototype.getAnimations !== 'function') return
  const root = document.documentElement
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const frameMs = 1000 / 24, flowMs = 1000 / 12
  const names = new Set(['rika-theme-flow', 'rika-daily-rainbow'])
  let running = 0, last = 0, lastFlow = 0, flowDelta = 0, checkAt = 0, activityAt = -Infinity, tracks = [], playback = false

  // Large moving backdrops make every frosted pane composite on every monitor
  // vsync. Keep exactly the CSS curves/colors, but sample these two slow
  // decorations at a bounded cadence. No playback/control animation uses it.
  root.setAttribute('data-rika-decor-clock', '')
  const shouldRun = () => !reduced.matches && root.dataset.lyrics !== '1' &&
    !root.hasAttribute('data-sidebar-motion') && !root.hasAttribute('data-sidebar-resizing') &&
    (window.RikaPresentation?.isForeground() ?? !document.hidden)
  function motionGain(now) {
    if (playback) { activityAt = now; return 1 }
    // Ease the decorations to their current frame when the app is paused
    // and unattended. Clock text keeps displaying the real time.
    return Math.max(0, 1 - Math.max(0, now - activityAt - 900) / 900)
  }
  function collect() {
    const elements = [document.getElementById('rikaGlassAmbient'), document.getElementById('homeDailyClock')]
    tracks = elements.flatMap(el => el && !el.hasAttribute('data-ambient-off') && el.getClientRects().length
      ? el.getAnimations({subtree:true}).filter(a => names.has(a.animationName))
      : [])
  }
  function tick() {
    running = 0
    if (!shouldRun()) { tracks = []; return }
    const now = performance.now()
    const gain = motionGain(now)
    if (!gain) { tracks = []; return }
    if (now >= checkAt) { collect(); checkAt = now + 500 }
    if (!tracks.length) return
    const step = Math.min(125, last ? now - last : frameMs) * gain
    last = now
    flowDelta += step
    const updateFlow = now - lastFlow >= flowMs - 4
    for (const a of tracks) {
      if (typeof a.currentTime !== 'number') continue
      if (a.animationName === 'rika-theme-flow') {
        if (updateFlow) a.currentTime += flowDelta
      } else a.currentTime += step
    }
    if (updateFlow) { lastFlow = now; flowDelta = 0 }
    running = window.setTimeout(tick, tracks.some(a => a.animationName === 'rika-daily-rainbow') ? frameMs : flowMs)
  }
  function kick() {
    checkAt = 0
    const now = performance.now()
    if (shouldRun() && motionGain(now)) {
      if (!running) {
        last = lastFlow = now
        flowDelta = 0
        running = window.setTimeout(tick, frameMs)
      }
    } else {
      if (running) { clearTimeout(running); running = 0 }
      tracks = []
    }
  }

  function init() {
    new MutationObserver(kick).observe(root, {attributes:true,attributeFilter:['data-lyrics','data-sidebar-motion','data-sidebar-resizing']})
    for (const id of ['discoverView']) {
      const el = document.getElementById(id)
      if (el) new MutationObserver(kick).observe(el, {attributes:true,attributeFilter:['hidden']})
    }
    kick()
  }
  function noteInput(event) {
    if (!event.isTrusted || !shouldRun()) return
    activityAt = performance.now()
    if (!running) kick()
  }
  for (const type of ['pointermove','pointerdown','keydown','wheel']) {
    window.addEventListener(type, noteInput, {passive:true})
  }
  function setPlaying(value) {
    const next = !!value
    if (next === playback) return
    playback = next
    kick()
  }
  window.RikaDecorClock = Object.freeze({kick, setPlaying})
  window.addEventListener('rika-presentation-change', kick)
  reduced.addEventListener('change', kick)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once:true})
  else init()
})()
