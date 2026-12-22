;(function () {
  'use strict'
  let native = ''
  const root = document.documentElement
  const read = () => native || (document.hidden ? 'hidden' : 'foreground')
  const sync = () => {
    const state = read()
    if (root.dataset.rikaPresentation === state) return
    root.dataset.rikaPresentation = state
    window.dispatchEvent(new Event('rika-presentation-change'))
  }
  window.RikaPresentation = Object.freeze({
    isVisible: () => read() !== 'hidden',
    isForeground: () => read() === 'foreground',
  })
  window.rikaDesktop?.onPresentation?.(value => {
    if (!['hidden', 'inactive', 'foreground'].includes(value)) return
    native = value
    sync()
  })
  document.addEventListener('visibilitychange', sync)
  sync()
})()
