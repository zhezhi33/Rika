(() => {
  'use strict'

  const $ = id => document.getElementById(id)
  const section = $('playbackCacheSettings')
  const settings = $('settingsView')
  const panel = section?.closest('[data-set-panel="playback"]')
  if (!section || !settings || !panel) return

  const range = $('playbackCacheLimit')
  const value = $('playbackCacheLimitValue')
  const directory = $('playbackCachePath')
  const usage = $('playbackCacheUsage')
  const choose = $('playbackCacheChoose')
  const clear = $('playbackCacheClear')
  const retry = $('playbackCacheRetry')
  const feedback = $('playbackCacheFeedback')
  const status = $('playbackCacheStatus')
  const clearDialog = $('playbackCacheClearDialog')
  const bridge = window.rikaDesktop
  const available = ['playbackCacheSettings', 'setPlaybackCacheLimit', 'choosePlaybackCacheDirectory', 'clearPlaybackCache']
    .every(name => typeof bridge?.[name] === 'function')

  let applied = null
  let operation = ''
  let queuedLimit = null
  let shown = false
  let canRetryRead = false
  let usageTimer = 0
  let usageReadPending = false
  let usageVersion = 0
  const units = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })

  function notice(text = '', tone = '') {
    if (tone === 'busy' && text) {
      const shine = document.createElement('span')
      shine.className = 'loading-shimmer'
      shine.textContent = text
      status.replaceChildren(shine)
    } else status.textContent = text
    status.dataset.tone = tone
    feedback.hidden = !text && !canRetryRead
    retry.hidden = !canRetryRead
  }

  function controls() {
    range.disabled = !applied || (operation !== '' && operation !== 'limit')
    choose.disabled = clear.disabled = !applied || !!operation
    retry.disabled = !!operation
  }

  function previewLimit() {
    const gb = range.valueAsNumber
    const text = gb + ' GB'
    value.textContent = text
    range.setAttribute('aria-valuetext', text)
    range.style.setProperty('--p', ((gb - 1) / 19 * 100) + '%')
  }

  function setRange(gb) {
    range.value = String(gb)
    // Also synchronize the existing official Glass slider's optics.
    range.dispatchEvent(new Event('input', { bubbles: true }))
  }

  function paintUsage(result) {
    const { bytes, count } = result
    if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(count) || count < 0) return
    const mb = bytes / (1024 ** 2)
    const size = mb >= 1024 ? units.format(mb / 1024) + ' GB' : (bytes && mb < .1 ? '< 0.1' : units.format(mb)) + ' MB'
    const text = size + ' · ' + count.toLocaleString('zh-CN') + ' 首歌'
    if (usage.textContent !== text) usage.textContent = text
  }

  function accept(result) {
    const gb = result?.limitGb
    const path = result?.directory
    if (!result?.ok || !Number.isInteger(gb) || gb < 1 || gb > 20 || typeof path !== 'string' || !path.trim()) {
      throw new Error('Invalid playback cache settings')
    }
    applied = { limitGb: gb, directory: path }
    directory.textContent = path
    directory.title = path
    ++usageVersion
    paintUsage(result)
  }

  async function load() {
    if (!available || applied || operation) return
    operation = 'read'
    canRetryRead = false
    notice('正在读取缓存设置…', 'busy')
    controls()
    try {
      accept(await bridge.playbackCacheSettings())
      setRange(applied.limitGb)
      notice()
    } catch {
      canRetryRead = true
      notice('无法读取播放缓存设置。', 'error')
    } finally {
      operation = ''
      controls()
    }
  }

  async function saveLimit() {
    if (!applied || operation || queuedLimit === null) return
    operation = 'limit'
    notice('正在保存缓存上限…', 'busy')
    controls()
    let failed = false
    let settled = ''
    try {
      // Coalesce bursts of keyboard changes without launching concurrent writes.
      while (queuedLimit !== null) {
        const gb = queuedLimit
        queuedLimit = null
        if (gb === applied.limitGb) { failed = false; continue }
        settled = ''
        try {
          const result = await bridge.setPlaybackCacheLimit(gb)
          accept(result)
          failed = false
          if (result.warning) settled = '上限已保存，但有文件暂时无法移除。'
          else if (result.pendingCount > 0) settled = '上限已保存；正在读取的缓存会在读取结束后移除。'
        } catch {
          failed = true
        }
        // Do not snap a half-completed drag back when an older write settles.
        if (queuedLimit === null && range.valueAsNumber === gb && applied.limitGb !== gb) setRange(applied.limitGb)
      }
      notice(failed ? '保存缓存上限失败，请重试。' : settled, failed ? 'error' : '')
    } finally {
      operation = ''
      controls()
    }
  }

  async function runAction(kind) {
    if (!applied || operation) return
    const pick = kind === 'choose'
    operation = kind
    notice(pick ? '正在选择缓存目录…' : '正在清理播放缓存…', 'busy')
    controls()
    try {
      const result = await (pick ? bridge.choosePlaybackCacheDirectory() : bridge.clearPlaybackCache())
      if (pick && result?.canceled) {
        notice()
        return
      }
      accept(result)
      setRange(applied.limitGb)
      if (pick) notice(result.retainedCount > 0
        ? '新缓存将写入新目录；旧缓存可通过「清理缓存」移除。'
        : '缓存目录已更改。')
      else notice(result.pendingCount > 0
        ? '已清理未使用的播放缓存；正在读取的缓存会在读取结束后移除。'
        : '播放缓存已清理。')
    } catch {
      notice(pick ? '无法更改缓存目录，原设置已保留。' : '未能清理全部播放缓存，请重试。', 'error')
    } finally {
      operation = ''
      controls()
    }
  }

  range.addEventListener('input', previewLimit)
  range.addEventListener('change', () => {
    previewLimit()
    if (!applied || (operation && operation !== 'limit')) return
    queuedLimit = range.valueAsNumber
    if (queuedLimit === applied.limitGb && !operation) {
      queuedLimit = null
      return
    }
    void saveLimit()
  })
  retry.addEventListener('click', () => void load())
  choose.addEventListener('click', () => void runAction('choose'))
  clear.addEventListener('click', () => {
    if (!applied || operation || clearDialog.open) return
    clearDialog.returnValue = 'cancel'
    clearDialog.showModal()
  })
  clearDialog.addEventListener('close', () => {
    if (clearDialog.returnValue === 'clear') void runAction('clear')
  })
  previewLimit()
  controls()

  if (!available) {
    notice('播放缓存仅在 RIKA 桌面版可用。')
    return
  }

  async function refreshUsage() {
    if (!shown || !applied || operation || usageReadPending) return
    usageReadPending = true
    const version = usageVersion
    try {
      const result = await bridge.playbackCacheSettings()
      if (shown && !operation && version === usageVersion && result?.ok) paintUsage(result)
    } catch {
      // Keep the last reported usage without disabling valid Settings controls.
    } finally { usageReadPending = false }
  }

  function scheduleUsage() {
    clearTimeout(usageTimer)
    usageTimer = 0
    if (!shown) return
    usageTimer = setTimeout(() => {
      void refreshUsage()
      scheduleUsage()
    }, 5000)
  }

  function checkEntry() {
    const visible = !settings.hidden && !panel.hidden && !document.hidden && window.RikaPresentation?.isVisible?.() !== false
    if (visible === shown) return
    shown = visible
    if (visible) {
      if (applied) void refreshUsage()
      else void load()
    } else ++usageVersion
    scheduleUsage()
  }
  // No cache-usage polling when the pane or native window is hidden.
  const observer = new MutationObserver(checkEntry)
  observer.observe(settings, { attributes: true, attributeFilter: ['hidden'] })
  observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] })
  document.addEventListener('visibilitychange', checkEntry)
  window.addEventListener('rika-presentation-change', checkEntry)
  checkEntry()
})()
