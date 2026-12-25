/**
 * 预加载脚本：只暴露窗口控制，不给页面任何 Node 能力。
 *
 * 同一个 preload 给两个窗口用：
 *   - 主窗口：window.rikaDesktop（最小化 / 最大化 / 关闭 + 打开迷你窗）
 *   - 迷你窗：window.rikaMini（改尺寸 / 置顶 / 回主窗口 / 关闭）
 *
 * mini.html 有 rikaMini 就说明自己跑在 Electron 里；
 * 没有就当「设计预览」处理，用示例数据自己演。
 */
const { contextBridge, ipcRenderer } = require('electron')
const splashDistribution = process.argv.map(s => /^--rika-splash-distribution=([a-f0-9]{40})$/.exec(s)).find(Boolean)?.[1] || ''

// Chromium promotes a mouse-focused button to :focus-visible on Shift alone,
// before the main process can see Shift+Tab. Never cancel Shift or text input.
let pointerMode = false
window.addEventListener('pointerdown', () => { pointerMode = true }, true)
window.addEventListener('keydown', event => {
  if (!pointerMode) return
  const el = document.activeElement
  const modifier = ['Shift', 'Meta', 'OS', 'Super', 'Alt', 'Control', 'Tab'].includes(event.key)
  if (modifier || event.metaKey) {
    if (el?.matches('button, a, [tabindex]') && !el.matches('input, textarea, select') && !el.isContentEditable) {
      el.toggleAttribute('data-rika-pointer-focus', true)
    }
    return
  }
  pointerMode = false
  el?.removeAttribute('data-rika-pointer-focus')
}, true)
window.addEventListener('focusout', event => event.target.removeAttribute?.('data-rika-pointer-focus'), true)

const safe = (fn) => (_e, ...args) => { try { fn(...args) } catch (err) {} }

contextBridge.exposeInMainWorld('rikaDesktop', {
  isDesktop: true,
  platform: process.platform,
  splashDistribution,
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  onPresentation: (cb) => ipcRenderer.on('player:presentation', safe(cb)),
  onMaximized: (cb) => {
    ipcRenderer.on('win:maximized', (_e, v) => { try { cb(!!v) } catch (err) {} })
  },
  /* 迷你播放器：主窗口右上角「缩小」按钮 -> 藏起主窗、开小窗 */
  openMini: (layout) => ipcRenderer.send('mini:open', layout),
  toggleMini: (layout) => ipcRenderer.send('mini:toggle', layout),
  pushMiniState: (st) => ipcRenderer.send('mini:state', st),
  /* 桌面歌词独立置顶窗口 */
  getDesktopLyricOpenPreference: () => ipcRenderer.invoke('lyric:restore-open'),
  openDesktopLyric: width => ipcRenderer.send('lyric:open', width),
  pickDesktopLyricColor: () => ipcRenderer.invoke('lyric:pick-desktop-color'),
  closeDesktopLyric: () => ipcRenderer.send('lyric:close'),
  onDesktopLyricClosed: (cb) => ipcRenderer.on('lyric:closed', safe(cb)),
  /* 全局快捷键 */
  syncShortcuts: (payload) => ipcRenderer.invoke('shortcuts:sync', payload),
  onShortcut: (cb) => ipcRenderer.on('shortcut:trigger', safe(cb)),
  /* 只缓存实播音频，媒体路径由主进程验证 */
  playbackCacheSettings: () => ipcRenderer.invoke('rika-playback-cache:settings'),
  setPlaybackCacheLimit: gb => ipcRenderer.invoke('rika-playback-cache:limit',gb),
  choosePlaybackCacheDirectory: () => ipcRenderer.invoke('rika-playback-cache:choose'),
  clearPlaybackCache: () => ipcRenderer.invoke('rika-playback-cache:clear'),
  playbackCacheSource: input => ipcRenderer.invoke('rika-playback-cache:source',input),
  rememberPlaybackAudio: input => ipcRenderer.send('rika-playback-cache:played',input),
  /* 下载目录与本地文件夹 */
  startDownload: (track) => ipcRenderer.invoke('rika-download:start', track),
  onDownloadProgress: (cb) => ipcRenderer.on('rika-download:progress', safe(cb)),
  downloadFile: (act, key, name) => ipcRenderer.invoke('rika-download:file', act, key, name),
  openPath: (p) => ipcRenderer.invoke('shell:open-path', p),
  pickDir: () => ipcRenderer.invoke('dialog:pick-dir')
})

contextBridge.exposeInMainWorld('rikaRooms', {
  startLan: () => ipcRenderer.invoke('rika-rooms:start-lan'),
  stopLan: () => ipcRenderer.invoke('rika-rooms:stop-lan'),
  startRemote: () => ipcRenderer.invoke('rika-rooms:start-remote'),
  stopRemote: () => ipcRenderer.invoke('rika-rooms:stop-remote'),
  takeSoftwareInvite: () => ipcRenderer.invoke('rika-rooms:take-software-invite'),
  onSoftwareInvite: cb => ipcRenderer.on('rika-rooms:software-invite-arrived',safe(cb)),
  enableSoftwareInvites: () => ipcRenderer.invoke('rika-rooms:enable-software-invites'),
  qqInbox: () => ipcRenderer.invoke('rika-rooms:qq-inbox'),
  qqHistory: peer => ipcRenderer.invoke('rika-rooms:qq-history',peer),
  qqSendText: (peer,text,expectedAccountId) => ipcRenderer.invoke('rika-rooms:qq-send-text',peer,text,expectedAccountId),
  neteaseInbox: () => ipcRenderer.invoke('rika-rooms:netease-inbox'),
  checkNetEaseOfficialInvite: () => ipcRenderer.invoke('rika-rooms:netease-check-official-invite'),
  decideNetEaseOfficialInvite: (id,accept) => ipcRenderer.invoke('rika-rooms:netease-decide-official-invite',id,accept),
  neteaseHistory: peer => ipcRenderer.invoke('rika-rooms:netease-history',peer),
  neteaseOpenPeer: peer => ipcRenderer.invoke('rika-rooms:netease-open-peer',peer),
  neteaseSendText: (peer,text,expectedAccount) => ipcRenderer.invoke('rika-rooms:netease-send-text',peer,text,expectedAccount),
  openNetEaseInvite: (url) => ipcRenderer.invoke('rika-rooms:open-netease-invite', url),
  loadNetEaseContacts: refresh => ipcRenderer.invoke('rika-rooms:netease-contacts',refresh === true),
  invalidateNetEaseContacts: () => ipcRenderer.invoke('rika-rooms:netease-invalidate'),
  createNetEaseInvite: (songId) => ipcRenderer.invoke('rika-rooms:netease-create-room', songId),
  previewNetEaseMessage: (friendId,url) => ipcRenderer.invoke('rika-rooms:netease-preview-message', friendId,url),
  sendNetEaseMessage: (draftId) => ipcRenderer.invoke('rika-rooms:netease-send-message', draftId)
})

contextBridge.exposeInMainWorld('rikaLyricWin', {
  setIgnoreMouse: (ignore) => ipcRenderer.send('lyric:ignore-mouse', !!ignore),
  onHover: (cb) => ipcRenderer.on('lyric:hover', safe(cb)),
  setPin: (on) => ipcRenderer.send('lyric:set-pin', !!on),
  resize: (w, h) => ipcRenderer.send('lyric:resize', w, h),
  close: () => ipcRenderer.send('lyric:close')
})

contextBridge.exposeInMainWorld('rikaMini', {
  isMini: true,
  ready: () => ipcRenderer.send('mini:ready'),
  platform: process.platform,
  // 搜索面板展开时把内容真实高度报上去，窗口跟着长高
  resize: (sizing) => ipcRenderer.send('mini:resize', sizing),
  onExpansion: (cb) => ipcRenderer.on('mini:expansion', safe(cb)),
  setLayout: (layout) => ipcRenderer.send('mini:set-layout', layout),
  setPin: (on) => ipcRenderer.send('mini:set-pin', !!on),
  isPinned: () => ipcRenderer.invoke('mini:is-pinned'),
  setLock: (locked) => ipcRenderer.send('mini:set-lock', !!locked),
  setIgnoreMouse: (ignore) => ipcRenderer.send('mini:ignore-mouse', !!ignore),
  toMain: () => ipcRenderer.send('mini:to-main'),
  close: () => ipcRenderer.send('mini:close'),
  // 主进程偶尔要通知小窗（比如置顶状态被系统改了）
  onPinChanged: (cb) => ipcRenderer.on('mini:pinned', safe(cb)),
  onLayout: (cb) => ipcRenderer.on('mini:layout', safe(cb)),
  onContextMenu: (cb) => ipcRenderer.on('mini:open-context-menu', safe(cb)),
  onState: (cb) => ipcRenderer.on('mini:state', safe(cb))
})
