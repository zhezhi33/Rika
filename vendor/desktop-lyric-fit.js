;(function (w) {
  'use strict'
  const cache = new WeakMap()
  const line = value => String(value ?? '').replace(/[\n\r\u0085\u2028\u2029]+/g, ' ')
  const opacity = v => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(0, Math.min(100, v))) : 100
  const size = v => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(16, Math.min(52, v))) : 23
  function fit(stage, main, sub, fs, invalidate = false) {
    const width = stage.clientWidth
    if (!width) return
    const text = main.textContent
    const trans = sub.hidden ? '' : sub.textContent
    const prev = cache.get(stage)
    if (!invalidate && prev && prev.width === width && prev.text === text && prev.trans === trans && prev.fs === fs) return prev
    const available = Math.max(1, width - 20)
    stage.style.setProperty('--dl-fit-size', fs+'px')
    const range = main.ownerDocument.createRange()
    const length = el => {
      range.selectNodeContents(el)
      return range.getBoundingClientRect().width
    }
    const desired = Math.max(length(main), trans ? length(sub) : 0)
    let chosen = fs
    if (desired > available) {
      chosen = Math.max(.25, Math.floor(fs * (available - .5) / desired * 100) / 100)
      stage.style.setProperty('--dl-fit-size', chosen+'px')
      // Hinting and uncommon font substitutions are not perfectly linear.
      const measured = Math.max(length(main), trans ? length(sub) : 0)
      if (measured > available) stage.style.setProperty('--dl-fit-size', Math.max(.25,chosen * (available-.5)/measured)+'px')
    }
    const value = {width,text,trans,fs,desired}
    cache.set(stage,value)
    return value
  }

  // Shared by the transparent native overlay, browser fallbacks and Settings preview.
  const inkCss = `
  :is(.dl-stage,.dl-preview-ink) {
    --dl-edge: rgba(0,0,0,.94);
    --dl-edge-width: clamp(.8px,.115em,3px);
    --dl-edge-shadow: 0 1px 3px rgba(0,0,0,.68);
  }
  :is(.dl-stage,.dl-preview-ink)[data-dl-stroke="light"] {
    --dl-edge: rgba(255,255,255,.9);
    --dl-edge-shadow: 0 1px 2px rgba(255,255,255,.42);
  }
  :is(.dl-stage,.dl-preview-ink)[data-dl-stroke="none"] {
    --dl-edge-width: 0px;
    --dl-edge-shadow: none;
  }
  .dl-stage :is(.dl-line), .dl-preview-ink .dl-preview-ink-text {
    -webkit-text-stroke: var(--dl-edge-width) var(--dl-edge);
    paint-order: stroke fill;
    text-shadow: var(--dl-edge-shadow);
  }
  .dl-stage .dl-main-box.has-fill .dl-main-base { visibility:hidden; }
  .dl-stage .dl-main-box.has-fill .dl-main-fill:not([hidden]) { display:block; }
  .dl-stage .dl-main-box .dl-timed {
    position:relative; z-index:1;
    -webkit-text-stroke:0 transparent; text-shadow:none;
  }
  .dl-stage .dl-main-box .dl-main-fill.dl-outline:not([hidden]) {
    display:block;
    color:transparent; -webkit-text-fill-color:transparent;
    text-shadow:none;
  }
  .dl-stage[data-dl-stroke="none"] .dl-main-box .dl-main-fill.dl-outline { visibility:hidden; }
  .dl-stage :is(.dl-word,.dl-edge-word) { padding:.16em .06em; margin-inline:-.06em; }
  .dl-stage .dl-word { color:var(--dl-unplayed,#fff); }
  .dl-stage .dl-word[data-dl-fill="played"] { color:var(--dl-played,#fcbfbf); }
  .dl-stage .dl-word[data-dl-fill="partial"] {
    background-image:linear-gradient(90deg,var(--dl-played,#fcbfbf) var(--dw),var(--dl-unplayed,#fff) var(--dw));
    background-clip:text; -webkit-background-clip:text;
    color:transparent; -webkit-text-fill-color:transparent;
  }
  @media (forced-colors:active) {
    .dl-stage .dl-main-fill.dl-outline { visibility:hidden; }
    .dl-stage :is(.dl-line,.dl-word), .dl-preview-ink .dl-preview-ink-text { -webkit-text-stroke:0 transparent; text-shadow:none; }
    .dl-stage .dl-word[data-dl-fill] { color:CanvasText; -webkit-text-fill-color:currentColor; background:none; }
  }`
  function installInk(doc) {
    if (!doc.head || doc.getElementById('rika-desktop-lyric-ink')) return
    const style = doc.createElement('style')
    style.id = 'rika-desktop-lyric-ink'
    style.textContent = inkCss
    doc.head.append(style)
  }
  function inkStroke(root, value) {
    root.dataset.dlStroke = value === 'light' || value === 'none' ? value : 'dark'
  }
  function paintMain(base, fill, value, words, fullyPlayed) {
    const timed = Array.isArray(words) && words.length > 0
    let changed = base.classList.contains('dl-timed') !== timed
    base.classList.toggle('dl-timed', timed)
    fill.classList.toggle('dl-outline', timed)
    base.parentElement.classList.toggle('has-fill', !timed && fullyPlayed)
    fill.hidden = !timed && !fullyPlayed
    if (!timed) {
      const text = line(value)
      if (base.firstElementChild || base.textContent !== text) { base.textContent = text; changed = true }
      if (fill.firstElementChild || fill.textContent !== text) fill.textContent = text
      return changed
    }
    if (changed || base.children.length !== words.length || words.some((word,i) => base.children[i]?.textContent !== line(word[0]))) {
      changed = true
      const doc = base.ownerDocument
      const make = name => words.map(([text]) => {
        const span = doc.createElement('span')
        span.className = name
        span.textContent = line(text)
        return span
      })
      base.replaceChildren(...make('dl-word'))
      fill.replaceChildren(...make('dl-edge-word'))
    }
    for (let i = 0; i < words.length; i++) {
      const value = Math.max(0, Math.min(100, Number(words[i][1]) || 0))
      const span = base.children[i]
      if (span._dlPainted === value) continue
      span._dlPainted = value
      const state = value === 0 ? 'pending' : value === 100 ? 'played' : 'partial'
      if (span.dataset.dlFill !== state) span.dataset.dlFill = state
      span.style.setProperty('--dw', value + '%')
    }
    return changed
  }
  w.RikaDesktopLyricFit = {line,opacity,size,fit,installInk,inkStroke,paintMain}
})(window)
