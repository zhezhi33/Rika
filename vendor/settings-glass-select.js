/* Settings fields retain their original select nodes, values, and change listeners.
   A single top-layer list uses the vendored GlassSelect popup optics. */
(() => {
  const settings = document.getElementById('settingsView')
  if (!settings || !('showPopover' in HTMLElement.prototype)) return

  const chevron = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'
  const check = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>'
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const glassEvent = 'rika-settings-select-glass'
  let popup = null
  let serial = 0

  function finish(p) {
    if (p !== popup) return
    clearTimeout(p.timer)
    p.panel.hidePopover()
    p.panel.remove()
    popup = null
    window.dispatchEvent(new CustomEvent(glassEvent))
  }

  function dismiss({ focus = false, instant = false } = {}) {
    const p = popup
    if (!p) return
    if (p.closing) {
      if (instant) finish(p)
      return
    }
    p.closing = true
    p.control.button.setAttribute('aria-expanded', 'false')
    p.control.button.removeAttribute('aria-activedescendant')
    p.panel.inert = true
    p.panel.removeAttribute('data-open')
    if (focus && p.control.button.isConnected && !p.control.button.disabled) {
      p.control.button.focus({ preventScroll: true })
    }
    if (instant || reduced.matches) {
      finish(p)
      return
    }
    p.panel.dataset.endingStyle = ''
    p.panel.addEventListener('animationend', (event) => {
      if (event.target instanceof HTMLElement && event.target.hasAttribute('data-glass-hold')) finish(p)
    })
    p.timer = setTimeout(() => finish(p), p.panel.hasAttribute('data-glass-off') ? 175 : 420)
  }

  const visible = (button) => button.isConnected && button.getClientRects().length > 0
  function position(p) {
    const { button } = p.control
    if (!visible(button)) { dismiss({ instant: true }); return false }
    const b = button.getBoundingClientRect()
    const pad = 10
    const gap = 9
    const viewport = document.documentElement
    const w = Math.min(Math.max(b.width, p.control.source.id === 'audioOutputSelect' ? 248 : 160), viewport.clientWidth - pad * 2)
    if (b.bottom <= pad || b.top >= viewport.clientHeight - pad || w <= 0) {
      dismiss({ instant: true }); return false
    }
    const above = Math.max(0, b.top - gap - pad)
    const below = Math.max(0, viewport.clientHeight - b.bottom - gap - pad)
    p.panel.style.width = w + 'px'
    const want = Math.min(246, Math.max(38, p.list.scrollHeight) + 10)
    const top = below < want && above > below
    const space = Math.min(246, top ? above : below)
    if (space < 29) { dismiss({ instant: true }); return false }
    p.list.style.maxHeight = Math.max(22, space - 10) + 'px'
    p.panel.dataset.side = top ? 'top' : 'bottom'
    p.panel.style.left = Math.max(pad, Math.min(b.right - w, viewport.clientWidth - w - pad)) + 'px'
    p.panel.style.top = (top ? b.top - gap - p.panel.offsetHeight : b.bottom + gap) + 'px'
    return true
  }

  const enabled = (option) => !option.disabled && !option.closest('optgroup[disabled]')
  function activate(p, index, reveal = false) {
    const next = p.rows?.[index]
    if (!next) {
      p.active = -1
      p.control.button.removeAttribute('aria-activedescendant')
      return
    }
    const old = p.rows?.[p.active]
    if (old !== next) old?.removeAttribute('data-highlighted')
    p.active = index
    next.dataset.highlighted = ''
    p.control.button.setAttribute('aria-activedescendant', next.id)
    if (!reveal) return
    // Scroll the list only; scrollIntoView could also move the surrounding settings page.
    const offset = next.offsetTop
    if (offset < p.list.scrollTop) p.list.scrollTop = offset
    else if (offset + next.offsetHeight > p.list.scrollTop + p.list.clientHeight) {
      p.list.scrollTop = offset + next.offsetHeight - p.list.clientHeight
    }
  }

  function rebuild(p) {
    const { source } = p.control
    const options = Array.from(source.options)
    const selected = source.selectedIndex
    const prior = p.optionValues?.[p.active]
    const active = prior == null ? selected : options.findIndex((opt) => opt.value === prior && enabled(opt))
    p.optionValues = options.map((opt) => opt.value)
    p.rows = options.map((option, i) => {
      const row = document.createElement('div')
      row.className = 'rika-setting-option'
      row.id = p.list.id + '-' + i
      row.setAttribute('role', 'option')
      row.dataset.index = i
      row.setAttribute('aria-selected', String(i === selected))
      row.setAttribute('aria-disabled', String(!enabled(option)))
      if (!enabled(option)) row.dataset.disabled = ''
      row.style.setProperty('--glass-i', i)
      const label = document.createElement('span')
      label.textContent = option.label
      row.append(label)
      if (i === selected) row.insertAdjacentHTML('beforeend', check)
      return row
    })
    const fragment = document.createDocumentFragment()
    const groups = new Map()
    for (const [i, option] of options.entries()) {
      const sourceGroup = option.closest('optgroup')
      if (!sourceGroup) { fragment.append(p.rows[i]); continue }
      let group = groups.get(sourceGroup)
      if (!group) {
        group = document.createElement('div')
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', sourceGroup.label)
        const caption = document.createElement('div')
        caption.className = 'rika-setting-option-group'
        caption.setAttribute('aria-hidden', 'true')
        caption.textContent = sourceGroup.label
        group.append(caption)
        groups.set(sourceGroup, group)
        fragment.append(group)
      }
      group.append(p.rows[i])
    }
    p.list.replaceChildren(fragment)
    p.active = -1
    if (position(p)) activate(p, options[active] && enabled(options[active]) ? active : options.findIndex(enabled), true)
  }

  function choose(p, index) {
    const { source } = p.control
    const option = source.options[index]
    if (source.disabled || !option || !enabled(option)) return
    dismiss({ focus: true })
    if (source.selectedIndex === index) return
    source.selectedIndex = index
    p.control.sync()
    source.dispatchEvent(new Event('input', { bubbles: true }))
    source.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function open(control) {
    if (!visible(control.button) || control.button.disabled) return null
    if (popup?.control === control && !popup.closing) { dismiss({ focus: true }); return null }
    dismiss({ instant: true })
    const panel = document.createElement('div')
    panel.className = 'rika-setting-options'
    panel.setAttribute('popover', 'manual')
    panel.dataset.glassPopup = ''
    panel.dataset.glassSkip = ''
    // The official engine enables its surface at mount; CSS stays usable even if it never loads.
    panel.dataset.glassOff = ''
    const list = document.createElement('div')
    list.className = 'rika-setting-option-list'
    list.id = control.button.getAttribute('aria-controls')
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', control.label)
    panel.append(list)
    document.body.append(panel)
    panel.showPopover()
    panel.dataset.open = ''
    const p = popup = { id: ++serial, control, panel, list, active: -1, closing: false, type: '', typeAt: 0 }
    control.button.setAttribute('aria-expanded', 'true')
    rebuild(p)
    if (popup !== p) return null
    list.addEventListener('pointermove', (event) => {
      const row = event.target.closest('[role="option"]')
      if (row && row.dataset.disabled === undefined) activate(p, Number(row.dataset.index))
    })
    list.addEventListener('mousedown', (event) => event.preventDefault())
    list.addEventListener('click', (event) => {
      const row = event.target.closest('[role="option"]')
      if (row) choose(p, Number(row.dataset.index))
    })
    window.dispatchEvent(new CustomEvent(glassEvent, { detail: { id: p.id, anchor: control.button, panel } }))
    return p
  }

  function typeAhead(p, text) {
    const now = performance.now()
    const key = text.toLocaleLowerCase().normalize('NFKC')
    p.type = now - p.typeAt > 650 || p.type === key ? key : p.type + key
    p.typeAt = now
    const options = Array.from(p.control.source.options)
    const start = p.type === key ? p.active + 1 : Math.max(0, p.active)
    for (let i = 0; i < options.length; i++) {
      const n = (start + i) % options.length
      if (enabled(options[n]) && options[n].label.trim().toLocaleLowerCase().normalize('NFKC').startsWith(p.type)) {
        activate(p, n, true)
        break
      }
    }
  }

  function bind(source) {
    const labels = Array.from(source.labels || [])
    const label = labels[0]?.querySelector('.amll-row-name')?.textContent.trim()
      || labels[0]?.textContent.trim() || source.getAttribute('aria-label')
    if (!label) return
    const button = document.createElement('button')
    button.type = 'button'
    button.id = source.id + 'Glass'
    button.className = 'rika-setting-select'
    button.dataset.glassHost = ''
    button.setAttribute('role', 'combobox')
    button.setAttribute('aria-haspopup', 'listbox')
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('aria-controls', source.id + 'GlassOptions')
    const value = document.createElement('span')
    button.append(value)
    button.insertAdjacentHTML('beforeend', chevron)
    const control = { source, button, label, sync }
    function sync() {
      const text = source.options[source.selectedIndex]?.label || '请选择'
      if (value.textContent !== text) value.textContent = text
      button.disabled = source.disabled || !source.options.length
      button.setAttribute('aria-label', label + '：' + text)
      if (source.getAttribute('aria-busy') === 'true') button.setAttribute('aria-busy', 'true')
      else button.removeAttribute('aria-busy')
    }

    source.after(button)
    for (const labelEl of labels) labelEl.htmlFor = button.id
    source.hidden = true
    sync()
    // Device hotplug and preferences can update a native select without firing DOM change.
    // Observe selection writes on these six instances only, not on the DOM prototype.
    for (const key of ['value', 'selectedIndex']) {
      const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key)
      Object.defineProperty(source, key, {
        configurable: true,
        get: () => native.get.call(source),
        set: (v) => { native.set.call(source, v); sync() },
      })
    }
    source.addEventListener('change', sync)
    new MutationObserver(() => {
      sync()
      if (popup?.control === control && !popup.closing) {
        if (button.disabled) dismiss({ instant: true })
        else rebuild(popup)
      }
    }).observe(source, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['disabled', 'label', 'value', 'selected', 'aria-busy'] })

    button.addEventListener('click', () => open(control))
    button.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey) return
      const { key } = event
      let p = popup?.control === control && !popup.closing ? popup : null
      if (key === 'Tab') { if (p) dismiss(); return }
      if (key === 'Escape' && !p) return
      if (event.altKey && key !== 'ArrowDown' && key !== 'ArrowUp') return
      const nav = ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)
      const select = key === 'Enter' || key === ' '
      const type = key.length === 1 && !select && !event.altKey
      if (!(nav || select || type || key === 'Escape')) return
      event.preventDefault()
      event.stopPropagation()
      if (key === 'Escape' || (event.altKey && key === 'ArrowUp')) {
        dismiss({ focus: true }); return
      }
      if (!p) {
        p = open(control)
        if (!p) return
        if (select || key === 'ArrowDown' || key === 'ArrowUp') return
      } else if (select) {
        choose(p, p.active)
        return
      }
      if (type) { typeAhead(p, key); return }
      if (!nav) return
      const options = Array.from(source.options)
      const first = key === 'Home'
      const last = key === 'End'
      const step = key === 'ArrowUp' || last ? -1 : 1
      for (let i = first ? 0 : last ? options.length - 1 : p.active + step; i >= 0 && i < options.length; i += step) {
        if (enabled(options[i])) { activate(p, i, true); break }
      }
    })
    button.addEventListener('compositionend', (event) => {
      if (!event.data) return
      const p = popup?.control === control && !popup.closing ? popup : open(control)
      if (p) typeAhead(p, event.data)
    })
  }

  settings.querySelectorAll('select[data-rika-setting-select]').forEach(bind)
  document.addEventListener('pointerdown', (event) => {
    if (!popup || popup.panel.contains(event.target) || popup.control.button.contains(event.target)) return
    dismiss({ instant: true })
  }, true)
  document.addEventListener('focusin', (event) => {
    if (!popup || popup.panel.contains(event.target) || popup.control.button.contains(event.target)) return
    dismiss({ instant: true })
  })
  const repositionPopup = () => { if (popup && !popup.closing) position(popup) }
  window.addEventListener('resize', repositionPopup)
  window.addEventListener('rika-sidebar-settled', repositionPopup)
  window.addEventListener('blur', () => dismiss({ instant: true }))
  window.addEventListener('scroll', (event) => {
    if (popup && !popup.closing && !popup.panel.contains(event.target)) dismiss({ instant: true })
  }, true)
  window.addEventListener('rika-presentation-change', () => {
    if (document.documentElement.dataset.rikaPresentation === 'hidden') dismiss({ instant: true })
  })
  new MutationObserver(() => {
    if (popup && !visible(popup.control.button)) dismiss({ instant: true })
  }).observe(settings, { subtree: true, attributes: true, attributeFilter: ['hidden'] })
})()
