(() => {
  'use strict'
  const normalize = (stored, keys) => [...new Set([...(Array.isArray(stored) ? stored.filter(k => keys.includes(k)) : []), ...keys])]
  const grip = label => '<button type="button" class="setting-sort-grip" data-setting-sort-grip draggable="true" ' +
    'aria-label="调整' + label + '的顺序" aria-keyshortcuts="ArrowUp ArrowDown" title="拖动排序；聚焦后用方向键调整">' +
    '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path ' +
    'd="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg></button>'
  const live = '<span class="sr-only" data-setting-sort-status role="status" aria-live="polite"></span>'
  const containers = new Set()
  const selector = '[data-setting-sort-key]'
  function bind(box, move) {
    if (!box || containers.has(box)) return
    containers.add(box)
    let from = ''
    const rows = () => Array.from(box.querySelectorAll(selector))
    const key = row => row?.dataset.settingSortKey
    function clear() {
      from = ''
      box.querySelectorAll('.setting-sort-dragging,.setting-sort-over').forEach(el => el.classList.remove('setting-sort-dragging','setting-sort-over'))
    }
    function doMove(fromKey, toKey, keepFocus) {
      if (!fromKey || !toKey || fromKey===toKey || !move(fromKey,toKey)) return
      const next = rows()
      const index = next.findIndex(row => key(row)===fromKey)
      if (index < 0) return
      const msg=box.querySelector('[data-setting-sort-status]')
      if (msg) msg.textContent='已移到第 '+(index+1)+' 项，共 '+next.length+' 项'
      if (keepFocus) next[index].querySelector('[data-setting-sort-grip]')?.focus({preventScroll:true})
    }
    box.addEventListener('keydown', e => {
      const handle=e.target.closest('[data-setting-sort-grip]')
      if (!handle || (e.key!=='ArrowUp' && e.key!=='ArrowDown')) return
      e.preventDefault(); e.stopPropagation()
      const source=handle.closest(selector), list=rows()
      doMove(key(source),key(list[list.indexOf(source)+(e.key==='ArrowUp'?-1:1)]),true)
    })
    box.addEventListener('dragstart', e => {
      const row=e.target.closest('[data-setting-sort-grip]')?.closest(selector)
      if (!row || !e.dataTransfer) return
      from=key(row)
      e.dataTransfer.effectAllowed='move'
      e.dataTransfer.setData('text/plain',from)
      row.classList.add('setting-sort-dragging')
    })
    box.addEventListener('dragover', e => {
      const row=e.target.closest(selector)
      if (!from || !row) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect='move'
      box.querySelectorAll('.setting-sort-over').forEach(el => el.classList.remove('setting-sort-over'))
      if (key(row)!==from) row.classList.add('setting-sort-over')
    })
    box.addEventListener('dragleave', e => {
      const row=e.target.closest(selector)
      if (row && (!e.relatedTarget || !row.contains(e.relatedTarget))) row.classList.remove('setting-sort-over')
    })
    box.addEventListener('dragend',clear)
    box.addEventListener('drop', e => {
      if (!from) return
      e.preventDefault()
      const a=from,b=key(e.target.closest(selector))
      clear(); doMove(a,b,false)
    })
  }
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code!=='KeyO' ||
        e.target.closest?.('input,textarea,select,[contenteditable]')) return
    const visible=[...containers].filter(box => box.isConnected && box.getClientRects().length)
    const box=visible.find(item => item.contains(document.activeElement)) || visible[0]
    const handle=box?.querySelector('[data-setting-sort-grip]')
    if (!handle) return
    e.preventDefault(); e.stopPropagation()
    handle.focus()
  },true)
  window.rikaSettingsSort=Object.freeze({normalize,grip,live,bind})
})()

