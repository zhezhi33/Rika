(() => {
  'use strict'

  const $ = id => document.getElementById(id)
  const root = document.documentElement
  const trigger = $('paletteBtn'), popup = $('themeMenu')
  const toggle = $('rikaPaletteFollow'), status = $('rikaPaletteStatus')
  const rgbForm = $('rikaPaletteRGBForm'), rgbInput = $('rikaPaletteRGBInput'), rgbMessage = $('rikaPaletteRGBMessage')
  const swatch = $('accentColorInput'), recent = $('rikaPaletteRecent')
  const ambient = $('rikaGlassAmbient'), ambientImage = $('rikaAmbientImg')
  const grid = popup?.querySelector('.rika-palette-options')
  if (!trigger || !popup || !toggle || !status || !grid || !rgbForm || !rgbInput || !rgbMessage || !swatch || !recent || !ambient || !ambientImage) return

  const presetNames = new Set(['blue', 'rose', 'mono', 'paper', 'mist'])
  const accentKey = 'rika-accent', followKey = 'rika-follow-cover-color'
  const customKey = 'rika-accent-last-custom', sourceKey = 'rika-accent-origin'
  const validHex = hex => typeof hex === 'string' && /^#[\da-f]{6}$/i.test(hex)
  const load = key => { try { return localStorage.getItem(key) } catch { return null } }
  const save = (key, value) => { try { localStorage.setItem(key, value) } catch {} }
  const isLight = () => root.dataset.theme === 'paper' || root.dataset.theme === 'mist'
  const readManual = load(accentKey)
  let manual = validHex(readManual) ? readManual.toLowerCase() : '#e2e8f0'
  const readCustom = load(customKey)
  const accentButtons = [...popup.querySelectorAll('.accent-dot[data-accent]')]
  // Migrate an older, unambiguously custom active color without guessing one of the presets.
  const legacyCustom = validHex(readManual) && !accentButtons.some(el => el.dataset.accent === manual)
  let lastCustom = validHex(readCustom) ? readCustom.toLowerCase() : legacyCustom ? manual : ''
  let customSelected = lastCustom === manual && (load(sourceKey) === 'custom' || !readCustom && legacyCustom)
  if (lastCustom && !validHex(readCustom)) { save(customKey, lastCustom); save(sourceKey, 'custom') }
  let follows = load(followKey) === '1'
  let art = '', currentImage = null, sourceTone = null, job = null, generation = 0
  let phase = 'idle'
  let nativeVisible = window.RikaPresentation?.isVisible?.() !== false
  const toneCache = new Map()
  const nativePopup = typeof popup.showPopover === 'function'
  if (!nativePopup) popup.removeAttribute('popover')

  function rgbOf(hex) {
    const n = parseInt(hex.slice(1), 16)
    return [n >> 16, (n >> 8) & 255, n & 255]
  }
  function luminance(rgb) {
    const [r,g,b] = rgb.map(c => {
      c /= 255
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
    })
    return .2126*r + .7152*g + .0722*b
  }
  function ratio(a, b) { return (Math.max(a,b) + .05) / (Math.min(a,b) + .05) }
  function hexOf(rgb) { return '#' + rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('') }
  function hslRGB(h, s, l) {
    const a = s * Math.min(l, 1-l)
    return [0,8,4].map(n => {
      const k = (n + h / 30) % 12
      return 255 * (l - a * Math.max(-1, Math.min(k-3, 9-k, 1)))
    })
  }
  function ambientAccent(tone) {
    return hexOf(hslRGB(tone.hue, tone.saturation, isLight() ? .58 : .66))
  }

  function accessibleManual(hex) {
    const rgb = rgbOf(hex), light = isLight()
    const bg = luminance(light ? [249,247,245] : [22,24,30])
    if (ratio(luminance(rgb), bg) >= 4.5) return hex
    const endpoint = light ? 0 : 255
    const mix = amount => rgb.map(c => Math.round(c + (endpoint - c) * amount))
    let low = 0, high = 1
    for (let i = 0; i < 10; i++) {
      const mid = (low + high) / 2
      if (ratio(luminance(mix(mid)), bg) >= 4.5) high = mid
      else low = mid
    }
    return hexOf(mix(high))
  }

  function parseRGB(input) {
    const raw = String(input).trim().toLowerCase().replace(/，/g, ',')
    if (/^#[\da-f]{3}$/.test(raw)) return '#' + [...raw.slice(1)].map(c => c + c).join('')
    if (validHex(raw)) return raw
    const rgb = /^rgb\(\s*(.*?)\s*\)$/.exec(raw)
    const tuple = rgb ? rgb[1] : raw
    const parts = tuple.includes(',') ? tuple.split(',').map(v => v.trim()) : tuple.split(/\s+/)
    if (parts.length !== 3 || parts.some(v => !/^\d{1,3}$/.test(v) || Number(v) > 255)) return ''
    return hexOf(parts.map(Number))
  }

  function paintAccent(hex) {
    if (root.style.getPropertyValue('--color-primary') === hex) return
    const rgb = rgbOf(hex), el = root.style
    const colorLight = luminance(rgb)
    el.setProperty('--color-primary', hex)
    el.setProperty('--color-primary-hover', 'color-mix(in oklch, ' + hex + ' 86%, white)')
    el.setProperty('--color-primary-dim', 'color-mix(in oklch, ' + hex + ' 55%, transparent)')
    const useDarkInk = ratio(colorLight, luminance([11,17,24])) >= ratio(colorLight, 1)
    el.setProperty('--color-primary-ink', useDarkInk ? '#0b1118' : '#ffffff')
  }
  function paintAmbient(tone) {
    const active = follows && !!tone
    const next = active ? ambientAccent(tone) : ''
    if (ambient.style.getPropertyValue('--rika-cover-ambient') === next) return
    if (active) ambient.style.setProperty('--rika-cover-ambient', next)
    else ambient.style.removeProperty('--rika-cover-ambient')
    window.RikaDecorClock?.kick()
  }
  function paintAmbientImage() {
    const next = follows && art ? 'url(' + JSON.stringify(art) + ')' : 'none'
    if (ambientImage.style.backgroundImage !== next) ambientImage.style.backgroundImage = next
  }
  function syncManualControls() {
    for (const el of accentButtons) {
      const selected = el.dataset.accent === manual && !customSelected
      el.setAttribute('aria-checked', String(selected))
    }
    recent.hidden = !lastCustom
    recent.style.setProperty('--ac', lastCustom)
    recent.setAttribute('aria-checked', String(!!lastCustom && customSelected))
    if (lastCustom) recent.title = '上次自定义色 · ' + lastCustom.toUpperCase()
    if (swatch.value !== manual) swatch.value = manual
    const tuple = rgbOf(manual).join(', ')
    if (rgbInput.value !== tuple) rgbInput.value = tuple
  }
  function rgbFeedback(text = '', invalid = false) {
    rgbMessage.textContent = text
    rgbMessage.hidden = !text
    rgbMessage.toggleAttribute('data-error', invalid)
    if (invalid) rgbInput.setAttribute('aria-invalid', 'true')
    else rgbInput.removeAttribute('aria-invalid')
  }
  function announceManual() {
    if (accessibleManual(manual) !== manual) rgbFeedback('已保留原值，界面略调亮度以便阅读。')
    else rgbFeedback('已应用主题色。')
  }
  function applyManual(hex, explicitCustom = false) {
    if (!validHex(hex)) return
    manual = hex.toLowerCase()
    customSelected = explicitCustom
    if (explicitCustom) { lastCustom = manual; save(customKey, lastCustom) }
    save(accentKey, manual)
    save(sourceKey, explicitCustom ? 'custom' : 'preset')
    syncManualControls()
    paintAccent(accessibleManual(manual))
  }
  function syncThemes() {
    const theme = root.dataset.theme, light = isLight()
    document.querySelectorAll('[data-theme-set]').forEach(o => {
      if (o.classList.contains('amll-seg-btn')) o.setAttribute('aria-checked', String((o.dataset.themeSet === 'paper') === light))
      else if (o.classList.contains('theme-opt')) o.setAttribute('aria-checked', String(o.dataset.themeSet === theme))
      else o.setAttribute('aria-pressed', String(o.dataset.themeSet === theme))
    })
  }
  function applyTheme(name, notify = true) {
    const theme = presetNames.has(name) ? name : 'blue'
    const changed = root.dataset.theme !== theme
    root.dataset.theme = theme
    save('rika-theme', theme)
    syncThemes()
    paintAccent(accessibleManual(manual))
    paintAmbient(sourceTone)
    if (notify && changed) window.dispatchEvent(new CustomEvent('rika-base-theme-change', {detail:theme}))
  }
  function setStatus() {
    const label = !follows ? '背景使用当前外观，不随歌曲变化。'
      : phase === 'busy' ? '正在读取歌曲封面…'
      : phase === 'ready' ? '仅背景随封面变化，主题色不变。'
      : '没有可用的封面色，背景保持当前外观。'
    if (status.textContent !== label) status.textContent = label
    status.classList.toggle('loading-shimmer', phase === 'busy' && follows)
    toggle.setAttribute('aria-checked', String(follows))
  }

  // Sample at most 24×24; choose a coherent dominant hue instead of averaging
  // unrelated edges, dark lettering and near-neutral backgrounds together.
  function inspectImage(image) {
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return undefined
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 24
    try {
      const ctx = canvas.getContext('2d', {willReadFrequently:true})
      ctx.drawImage(image, 0, 0, 24, 24)
      const data = ctx.getImageData(0, 0, 24, 24).data
      const bins = Array.from({length:24}, () => ({w:0,x:0,y:0,s:0}))
      for (let i=0; i<data.length; i+=4) {
        const r=data[i]/255, g=data[i+1]/255, b=data[i+2]/255, a=data[i+3]/255
        const mx=Math.max(r,g,b), mn=Math.min(r,g,b), d=mx-mn, l=(mx+mn)/2
        if (a < .5 || d < .105 || l < .12 || l > .9) continue
        const hue = ((mx===r ? (g-b)/d : mx===g ? 2+(b-r)/d : 4+(r-g)/d)*60+360)%360
        const saturation = d / (1-Math.abs(2*l-1))
        const w = a * d * d * (.72 + .28*(1-Math.abs(2*l-1)))
        const rad = hue * Math.PI / 180, bin = bins[Math.floor(hue/15)]
        bin.w += w; bin.x += Math.cos(rad)*w; bin.y += Math.sin(rad)*w; bin.s += saturation*w
      }
      const points = i => [bins[(i+23)%24], bins[i], bins[(i+1)%24]]
      const aggregate = i => points(i).reduce((s,b)=>s+b.w, 0)
      let index = 0
      for (let i=1; i<24; i++) if (aggregate(i)>aggregate(index)) index=i
      const group=points(index), total=aggregate(index)
      if (total < 1.4) return null
      const x=group.reduce((sum,p)=>sum+p.x,0), y=group.reduce((sum,p)=>sum+p.y,0)
      const s=group.reduce((sum,p)=>sum+p.s,0)/total
      return {hue:(Math.atan2(y,x)*180/Math.PI+360)%360, saturation:Math.max(.38,Math.min(.72,s*.87))}
    } catch {
      // Chromium rejects canvases tainted by a usual CDN <img>; use the existing
      // allowlisted, same-origin thumbnail proxy for the only fallback request.
      return undefined
    } finally {
      canvas.width=canvas.height=0
    }
  }
  function proxyAddress(raw) {
    try {
      const u = new URL(raw, location.href)
      if (u.origin === location.origin || u.protocol === 'blob:' || /^data:image\//i.test(raw)) return raw
      return /^https?:$/.test(u.protocol) ? '/media?u=' + encodeURIComponent(u.href) : ''
    } catch { return '' }
  }
  function sample(source, displayed, signal) {
    const initial = inspectImage(displayed)
    if (initial !== undefined) return Promise.resolve(initial)
    return new Promise(resolve => {
      let timer = 0, fallback = null, finished = false
      const detach = () => {
        clearTimeout(timer)
        displayed?.removeEventListener('load', shown)
        displayed?.removeEventListener('error', viaProxy)
      }
      const finish = tone => {
        if (finished) return
        finished = true
        detach()
        signal.removeEventListener('abort', abort)
        if (fallback) { fallback.onload = fallback.onerror = null; fallback.removeAttribute('src') }
        resolve(tone)
      }
      const abort = () => finish(undefined)
      const shown = () => {
        const measured = inspectImage(displayed)
        if (measured === undefined) viaProxy()
        else finish(measured)
      }
      function viaProxy() {
        if (finished || fallback) return
        detach()
        const target = proxyAddress(source)
        // Reissuing a failed same-origin/data/blob image cannot make it readable.
        if (!target || (target === source && displayed?.getAttribute('src') === source)) return finish(undefined)
        fallback = new Image()
        fallback.decoding = 'async'
        fallback.onload = () => finish(inspectImage(fallback))
        fallback.onerror = abort
        timer = setTimeout(abort, 4200)
        fallback.src = target
      }
      signal.addEventListener('abort', abort, {once:true})
      if (signal.aborted) return abort()
      if (displayed && !displayed.complete) {
        displayed.addEventListener('load', shown, {once:true})
        displayed.addEventListener('error', viaProxy, {once:true})
        timer = setTimeout(viaProxy, 850)
      } else viaProxy()
    })
  }

  function followCover() {
    ++generation
    paintAmbientImage()
    job?.abort()
    job = null
    sourceTone = null
    phase = 'idle'
    if (!follows || !art || window.RikaPresentation?.isVisible?.() === false) {
      paintAmbient(null)
      setStatus()
      return
    }
    if (toneCache.has(art)) {
      sourceTone = toneCache.get(art)
      phase = sourceTone ? 'ready' : 'idle'
      paintAmbient(sourceTone)
      setStatus()
      return
    }
    const key = art, seq = generation, req = job = new AbortController()
    phase = 'busy'
    // Only the wallpaper is cleared while the new cover shade is pending.
    paintAmbient(null)
    setStatus()
    void sample(key, currentImage, req.signal).then(tone => {
      if (seq !== generation || req.signal.aborted || !follows || art !== key) return
      job = null
      sourceTone = tone || null
      if (tone !== undefined && key.length <= 2048) {
        toneCache.set(key, tone)
        if (toneCache.size > 24) toneCache.delete(toneCache.keys().next().value)
      }
      phase = tone ? 'ready' : 'idle'
      paintAmbient(sourceTone)
      setStatus()
    })
  }
  function setCover(source, image) {
    const before = art
    art = typeof source === 'string' ? source : ''
    currentImage = image || null
    if (before !== art) followCover()
  }

  function place() {
    const margin = 12, gap = 7, box = trigger.getBoundingClientRect()
    const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight
    const width = Math.min(370, w - margin * 2), left = Math.min(w-width-margin, Math.max(margin, box.right-width))
    const below = h-box.bottom-gap-margin, above = box.top-gap-margin
    const flip = below < 205 && above > below
    const room = Math.max(56, flip ? above : below)
    popup.style.setProperty('--rika-palette-room', room+'px')
    popup.style.setProperty('--rika-palette-left', left+'px')
    popup.style.setProperty('--rika-palette-top', (flip ? Math.max(margin,box.top-gap-popup.offsetHeight) : Math.max(margin,box.bottom+gap))+'px')
  }
  function updateOpen(open) {
    popup.hidden = !open
    popup.toggleAttribute('data-open', open)
    trigger.setAttribute('aria-expanded', String(open))
  }
  function close(restore = false) {
    if (nativePopup && popup.matches(':popover-open')) popup.hidePopover()
    updateOpen(false)
    if (restore) trigger.focus({preventScroll:true})
  }
  function open(keyboard) {
    syncManualControls()
    rgbFeedback()
    updateOpen(true)
    if (nativePopup) popup.showPopover()
    place()
    if (keyboard) toggle.focus({preventScroll:true})
  }
  trigger.addEventListener('click', e => {
    if (popup.hidden) open(e.detail === 0)
    else close()
  })
  if (nativePopup) popup.addEventListener('toggle', e => {
    if (e.newState === 'closed' && !popup.matches(':popover-open')) updateOpen(false)
  })
  document.addEventListener('click', e => {
    const el = e.target.closest?.('[data-theme-set]')
    if (el) applyTheme(el.dataset.themeSet)
    if (!nativePopup && !popup.hidden && !popup.contains(e.target) && !trigger.contains(e.target)) close()
  })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || popup.hidden) return
    e.preventDefault()
    e.stopPropagation()
    close(true)
  }, true)
  grid.addEventListener('keydown', e => {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key)) return
    const options = [...grid.querySelectorAll('.rika-palette-choice')]
    const at = options.indexOf(e.target)
    if (at < 0) return
    e.preventDefault()
    const columns = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length || 3
    const step = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[e.key]
    const chosen = options[e.key==='Home' ? 0 : e.key==='End' ? options.length-1 : (at+step+options.length)%options.length]
    chosen.focus({preventScroll:true})
    chosen.click()
  })
  const repositionPalette = () => { if (!popup.hidden) place() }
  window.addEventListener('resize', repositionPalette, {passive:true})
  window.addEventListener('rika-sidebar-settled', repositionPalette, {passive:true})
  window.addEventListener('rika-presentation-change', () => {
    const visible = window.RikaPresentation?.isVisible?.() !== false
    if (visible === nativeVisible) return
    nativeVisible = visible
    if (follows && art && (visible ? !sourceTone && !job : !!job)) followCover()
  })
  toggle.addEventListener('click', () => {
    follows = !follows
    save(followKey, follows ? '1' : '0')
    followCover()
  })
  accentButtons.forEach(button => button.addEventListener('click', () => {
    applyManual(button.dataset.accent)
    announceManual()
  }))
  recent.addEventListener('click', () => {
    applyManual(lastCustom, true)
    announceManual()
  })
  swatch.addEventListener('change', () => {
    applyManual(swatch.value, true)
    announceManual()
  })
  rgbInput.addEventListener('input', () => rgbFeedback())
  rgbInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    rgbForm.requestSubmit()
  })
  rgbForm.addEventListener('submit', event => {
    event.preventDefault()
    const hex = parseRGB(rgbInput.value)
    if (!hex) {
      rgbFeedback('请输入 0–255 的 RGB（如 64, 128, 255），或十六进制色号。', true)
      rgbInput.focus({preventScroll:true})
      return
    }
    applyManual(hex, true)
    announceManual()
  })
  window.RikaTitlePalette = Object.freeze({setCover})
  applyTheme(root.dataset.theme || 'blue', false)
  paintAmbientImage()
  syncManualControls()
  setStatus()
})()
