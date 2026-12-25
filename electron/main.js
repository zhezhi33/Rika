/**
 * RIKA · Electron 主进程
 *
 * 做三件事：
 *   1. 把 server.js 跑起来（静态页 + 网易云/QQ 音乐反代），端口自动避开占用
 *   2. 开一个无边框窗口，页面里的标题栏就是窗口标题栏（拖拽区已在 CSS 里）
 *   3. 给页面提供最小化 / 最大化 / 关闭三个按钮的 IPC
 *
 * 数据（登录凭据）写到 userData 目录，asar 内部是只读的，不能往那写。
 */

const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut, screen, Tray, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const { fitLyricBounds } = require('./lyric-window-layout')
const { argument: splashArgument, splashDistributionId } = require('./splash-distribution')
const { blockTabTraversal } = require('./player-input')
const { bindPlayerPresentation } = require('./player-presentation')
const { createShortcutRegistry } = require('./shortcut-registry')

let win = null
let mini = null
let dlWin = null
let serverInfo = null
let playbackCache = null
let roomLan = null
let roomTunnel = null
let shuttingDown = false
let desktopLyricOpenPreference
let miniLayout = 'b'
let miniPinned = true
let lastMiniState = null
let miniReady = false
const softwareInvites = require('./software-invite.cjs')
const softwareInviteBroker = softwareInvites.createSoftwareInviteBroker()
let miniAnchor = null      // 只有卡片时的窗口位置（搜索面板收起后回到这儿）
let miniNativeMove = false
let miniMoveTimer = null
let miniPendingSize = null
let miniLastSize = null
let miniOffsetY = 0
let tray = null
let trayTip = ''
const APP_ICON = path.join(__dirname, 'rika-tray.ico')
if (process.platform === 'win32') app.setAppUserModelId('com.rika.player')

/* 单实例：第二次启动就把已有窗口叫到前面，别开两个播放器抢端口 */
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  softwareInviteBroker.capture(process.argv)
  app.on('second-instance', (_event, argv) => {
    const invitation = softwareInviteBroker.capture(argv)
    if (win && !win.isDestroyed()) {
      if (invitation) win.webContents.send(softwareInvites.channels.arrived)
      if (mini && !mini.isDestroyed()) leaveMini()
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })
}

/* 深色窗口，避免页面加载前闪一下白 */
const BG = '#151515'

function createWindow(port, splashId) {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    /*
     * 最小窗口：三栏布局（侧栏 236 + 主区 + 右栏 296 + 两条 10px 缝）本来就放不下太窄的窗口。
     * 与其在窄窗时自动退回经典布局，不如直接把下限提上来 —— 窗口不会再小到把右栏挤没。
     */
    minWidth: 1120,
    minHeight: 640,
    backgroundColor: BG,
    show: false,
    frame: false,                 // 无边框：页面自己的标题栏当窗口栏
    title: 'RIKA',
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [splashArgument + splashId],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  })

  blockTabTraversal(win.webContents)
  bindPlayerPresentation(win)
  win.loadURL('http://127.0.0.1:' + port + '/')

  win.once('ready-to-show', () => {
    win.show()
    win.focus()
  })

  // 最大化状态同步给页面（页面据此换图标）
  const pushMax = () => {
    if (win && !win.isDestroyed()) win.webContents.send('win:maximized', win.isMaximized())
  }
  win.on('maximize', pushMax)
  win.on('unmaximize', pushMax)

  // 外链一律用系统浏览器打开，别在播放器里跳走
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const cur = win.webContents.getURL()
    if (new URL(url).origin !== new URL(cur).origin) {
      e.preventDefault()
      if (/^https?:/i.test(url)) shell.openExternal(url)
    }
  })

  win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) roomTunnel?.stop()
  })
  win.webContents.on('render-process-gone', () => roomTunnel?.stop())
  win.on('closed', () => {
    roomTunnel?.stop()
    win = null
    if (dlWin && !dlWin.isDestroyed()) dlWin.close()
  })
}

/* =========================================================
   迷你播放器小窗
   ---------------------------------------------------------
   音频永远在主窗口里播，迷你窗只是「遥控器 + 显示屏」，
   两边用 BroadcastChannel('rika-mini') 传状态和指令。
   两种样式在设置里换（渲染进程自己存 localStorage，这里只管窗口尺寸）：
     a  宽屏卡片   476 × 156 起
   b  横向长条   640 × 84 起
   搜索面板展开时窗口跟着长高，所以尺寸由渲染进程报过来。
   ========================================================= */
const MINI_SIZE = {
  a: { width: 476, height: 156 },
  b: { width: 640, height: 84 }
}

function miniUrl(port) {
  return 'http://127.0.0.1:' + port + '/mini.html?layout=' + miniLayout
}

function createMini(port) {
  if (mini && !mini.isDestroyed()) {
    if (!miniReady) return mini
    mini.show()
    mini.focus()
    return mini
  }
  const size = MINI_SIZE[miniLayout] || MINI_SIZE.a

  mini = new BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: 360,
    minHeight: 84,
    show: false,
    frame: false,
    /*
     * 透明窗口：卡片自己带圆角，窗口四角才不会露出一个深色方块。
     * 页面里不要用 backdrop-filter —— 透明窗口上既看不出模糊，
     * 又容易在软件渲染下把渲染进程拖死（无头截图时会直接退出）。
     */
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: process.platform !== 'win32',
    icon: APP_ICON,
    alwaysOnTop: miniPinned,
    title: 'RIKA 迷你播放器',
    /*
     * useContentSize：宽高按「页面内容区」算。
     * 不加这个的话，窗口的不可见边框会把内容挤小一圈，
     * 而且 setSize 在 resizable:false 的透明窗口上缩不回原高度
     * （实测：变高能成，变矮停在旧高度），搜索面板收起后会留一块空白。
     */
    useContentSize: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  })

  // 不指定 level：Windows 上 default 就是 HWND_TOPMOST。
  // 带 level（floating 等）时 isAlwaysOnTop() 会报 false，状态一律以 miniPinned 为准。
  blockTabTraversal(mini.webContents)
  mini.setAlwaysOnTop(miniPinned)
  const pending = mini
  // Electron routes right-clicks on frameless -webkit-app-region:drag surfaces
  // through Windows' non-client menu, not a DOM contextmenu event.
  pending.on('system-context-menu', (event, point) => {
    event.preventDefault()
    if (pending.isDestroyed() || pending.webContents.isDestroyed()) return
    const dip = process.platform === 'win32' && point ? screen.screenToDipPoint(point) : point
    const {x, y, width, height} = pending.getContentBounds()
    const scale = pending.webContents.getZoomFactor() || 1
    const inside = dip && Number.isFinite(dip.x) && Number.isFinite(dip.y) &&
      dip.x >= x && dip.x < x + width && dip.y >= y && dip.y < y + height
    pending.webContents.send('mini:open-context-menu',
      inside ? {x: (dip.x - x) / scale, y: (dip.y - y) / scale} : null)
  })
  miniReady = false
  const fail = () => {
    if (mini !== pending || pending.isDestroyed()) return
    pending.destroy()
    if (win && !win.isDestroyed()) win.show()
  }
  const deadline = setTimeout(() => { if (!miniReady) fail() }, 8000)
  pending.once('closed', () => clearTimeout(deadline))
  pending.webContents.on('render-process-gone', fail)
  pending.webContents.on('did-fail-load', (_event, _code, _message, _url, main) => { if (main) fail() })
  pending.loadURL(miniUrl(port)).catch(fail)

  // Native drag can emit many moves while renderer requests menu/search sizes.
  // Apply only the latest requested size after movement ends.
  mini.on('will-move', () => {
    miniNativeMove = true
    clearTimeout(miniMoveTimer)
    miniMoveTimer = setTimeout(finishMiniNativeMove, 160)
  })
  mini.on('moved', finishMiniNativeMove)

  mini.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mini.webContents.on('will-navigate', (e, url) => {
    const cur = mini.webContents.getURL()
    if (new URL(url).origin !== new URL(cur).origin) {
      e.preventDefault()
      if (/^https?:/i.test(url)) shell.openExternal(url)
    }
  })

  mini.on('closed', () => {
    clearTimeout(miniMoveTimer)
    miniNativeMove = false
    miniPendingSize = null
    miniLastSize = null
    miniOffsetY = 0
    mini = null
    miniReady = false
    // 迷你窗是主窗的「另一种形态」：关掉它还回主窗口，别让应用变成没窗口
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
    }
  })

  return mini
}

/** 首次定位：贴着屏幕右下角（样式 b 贴底边居中），像播放器悬浮条 */
/**
 * Update position and size in one native operation; size→reposition→clamp flashes on Windows.
 * Both bounds and screen work areas are in device-independent pixels.
 */
function finishMiniNativeMove() {
  if (!miniNativeMove) return
  clearTimeout(miniMoveTimer)
  miniNativeMove = false
  if (!mini || mini.isDestroyed()) return
  const bounds = mini.getContentBounds()
  miniAnchor = [bounds.x, bounds.y + miniOffsetY]
  const pending = miniPendingSize || miniLastSize
  miniPendingSize = null
  if (pending) resizeMiniKeepPlace(...pending)
}

function miniExpansionGeometry(area, anchor, width, cardHeight, wantedExtra) {
  const margin = 8
  const left = area.x + margin, right = area.x + area.width - margin
  const top = area.y + margin, bottom = area.y + area.height - margin
  const x = Math.max(left, Math.min(anchor[0], right - width))
  const cardY = Math.max(top, Math.min(anchor[1], bottom - cardHeight))
  const above = Math.max(0, cardY - top), below = Math.max(0, bottom - cardY - cardHeight)
  const direction = wantedExtra > below && above > below ? 'up' : 'down'
  const extra = Math.min(wantedExtra, direction === 'up' ? above : below)
  const offset = direction === 'up' ? extra : 0
  return { x, y: cardY - offset, width, height: cardHeight + extra, cardY, direction, extra, offset }
}

function resizeMiniKeepPlace(w, cardHeight, wantedExtra = 0, fitId = 0) {
  if (!mini || mini.isDestroyed()) return
  if (miniNativeMove) {
    miniPendingSize = [w, cardHeight, wantedExtra, fitId]
    return
  }
  miniLastSize = [w, cardHeight, wantedExtra, fitId]
  const b = mini.getContentBounds()
  const anchor = miniAnchor || [b.x, b.y + miniOffsetY]
  // Match the monitor under the card, not under the expanded window.
  const area = screen.getDisplayMatching({x:b.x,y:b.y + miniOffsetY,width:b.width,height:cardHeight}).workArea
  const next = miniExpansionGeometry(area, anchor, w, cardHeight, wantedExtra)
  const {x,y,width,height,cardY,direction,extra,offset} = next
  miniAnchor = [x,cardY]
  miniOffsetY = offset
  if (x !== b.x || y !== b.y || width !== b.width || height !== b.height) mini.setContentBounds({x,y,width,height})
  mini.webContents.send('mini:expansion', {direction,extra,cardHeight,fitId})
}

function updateTrayTip(st) {
  if (!tray || tray.isDestroyed()) return
  const song = String(st?.title || '').replace(/[\r\n]/g, ' ').trim()
  const tip = st?.playing && song ? ('RIKA · ' + song).slice(0, 120) : 'RIKA'
  if (tip !== trayTip) { trayTip = tip; tray.setToolTip(tip) }
}

function createTray() {
  if (process.platform !== 'win32' || tray) return
  try {
    tray = new Tray(APP_ICON)
    const showPlayer = () => {
      const active = miniReady && mini && !mini.isDestroyed() ? mini : win
      if (!active || active.isDestroyed()) return
      if (active.isMinimized()) active.restore()
      active.show()
    }
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示 RIKA', click: showPlayer },
      { type: 'separator' },
      { label: '退出 RIKA', click: () => app.quit() }
    ]))
    tray.on('click', showPlayer)
    updateTrayTip(lastMiniState)
  } catch (err) {
    if (tray && !tray.isDestroyed()) tray.destroy()
    tray = null
    console.warn('[rika] tray unavailable:', err.message)
  }
}

function placeMini(win) {
  try {
    const { screen } = require('electron')
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const [w, h] = win.getSize()   // 窗口外框尺寸，定位用这个才对
    let x
    let y
    if (miniLayout === 'b') {
      x = Math.round(area.x + (area.width - w) / 2)
      y = Math.round(area.y + area.height - h - 24)
    } else {
      x = Math.round(area.x + area.width - w - 28)
      y = Math.round(area.y + area.height - h - 48)
    }
    win.setPosition(x, y)
  } catch (err) { /* 定位失败就用系统默认位置 */ }
}

/** 主窗口 ⇄ 迷你窗的切换 */
function enterMini(port) {
  createMini(port)
  if (miniReady && win && !win.isDestroyed()) win.hide()
}

function leaveMini() {
  if (mini && !mini.isDestroyed()) mini.close()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}


function defaultMusicFolder() {
  const appRoot = app.isPackaged ? path.dirname(app.getPath('exe')) : process.cwd()
  const legacy = path.join(appRoot, 'RIKA Music')
  const home = fs.existsSync(legacy) ? legacy : path.join(app.getPath('music'), 'RIKA Music')
  return fs.existsSync(home) ? fs.realpathSync(home) : home
}
function authorizedDownloadEvent(event) {
  if (!serverInfo || !win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return false
  try { return new URL(event.senderFrame.url).origin === 'http://127.0.0.1:' + serverInfo.port } catch { return false }
}
function registerDownloads() {
  const { transfer, existing } = require('./downloads')
  const { recordManagedDownload } = require('./download-receipts')
  const active = new Set()
  ipcMain.handle('rika-download:start', async (event, request) => {
    if (!authorizedDownloadEvent(event)) return { ok: false, error: '仅主窗口可下载' }
    if (!request || typeof request.id !== 'string' || !/^\d{1,12}$/.test(request.id)) return { ok: false, error: '任务编号无效' }
    if (active.size >= 3 || active.has(request.id)) return { ok: false, error: '下载任务已在进行' }
    active.add(request.id)
    try {
      const directory = defaultMusicFolder()
      const data = await transfer({ dir: directory, port: serverInfo.port,
        track: { key: request.key, name: String(request.name || '').slice(0, 120), artist: String(request.artist || '').slice(0, 120), url: request.url, type: request.type },
        onProgress: (progress) => { if (authorizedDownloadEvent(event)) event.sender.send('rika-download:progress', { id: request.id, ...progress }) },
        onCommitted: async receipt => {
          try { await recordManagedDownload(app.getPath('userData'), directory, request.key, receipt) }
          catch { console.warn('[rika] could not record ownership for a completed download') }
        }
      })
      return { ok: true, ...data }
    } catch (err) {
      return { ok: false, error: err.code === 'EACCES' || err.code === 'EPERM' ? '无法写入 RIKA Music 下载目录' :
        err.code === 'ENOSPC' ? '磁盘空间不足' : err.name === 'AbortError' ? '下载超时，请重试' : String(err.message || '下载失败') }
    } finally { active.delete(request.id) }
  })
  ipcMain.handle('rika-download:file', async (event, act, key, name) => {
    if (!authorizedDownloadEvent(event) || !['reveal', 'read', 'check'].includes(act)) return { ok: false }
    try {
      const file = await existing(defaultMusicFolder(), key, name)
      if (act === 'read') return { ok: true, type: file.type, bytes: await fs.promises.readFile(file.target) }
      if (act === 'reveal') shell.showItemInFolder(file.target)
      return { ok: true, size: file.size }
    } catch { return { ok: false } }
  })
}

// Only the trusted music window can set disk policy or record successful playback.
function registerPlaybackCache() {
  require('./playback-cache').registerPlaybackCacheIpc({
    ipcMain,authorize:authorizedDownloadEvent,getCache:() => playbackCache,getPort:() => serverInfo.backendPort,
    pickDirectory:async () => {
      const result = await dialog.showOpenDialog(win,{ title:'选择 RIKA 播放缓存的位置',properties:['openDirectory','createDirectory'] })
      return result.canceled ? null : result.filePaths[0]
    }
  })
}

function registerIpc() {
  registerDownloads()
  registerPlaybackCache()
  softwareInvites.registerSoftwareInvites({ipcMain,authorize:authorizedDownloadEvent,broker:softwareInviteBroker,enable:async()=>{
    // A test launch must never overwrite the user's Windows protocol association.
    if (app.commandLine.hasSwitch('user-data-dir')) return {ok:false,reason:'isolated'}
    if (process.platform!=='win32'||!app.isPackaged) return {ok:false,reason:'unsupported'}
    if (app.isDefaultProtocolClient(softwareInvites.scheme)) return {ok:true}
    try {
      const prior=await app.getApplicationInfoForProtocol(softwareInvites.scheme+'://join/')
      if(prior?.path&&path.resolve(prior.path).toLowerCase()!==path.resolve(process.execPath).toLowerCase())
        return {ok:false,reason:'already_associated'}
    } catch {}
    return {ok:app.setAsDefaultProtocolClient(softwareInvites.scheme)}
  }})
  roomLan = require('./room-lan.cjs').registerRoomLan({ ipcMain, authorize: authorizedDownloadEvent })
  require('./netease-room-handoff.cjs').registerNetEaseRoomHandoff({
    ipcMain, authorize: authorizedDownloadEvent, openExternal: url => shell.openExternal(url),
  })
  require('./netease-social.cjs').registerNetEaseSocial({
    ipcMain, authorize: authorizedDownloadEvent,
    openSession: () => serverInfo?.beginNetEaseTogetherSession?.(),
  })
  require('./qq-inbox.cjs').registerQQInbox({
    ipcMain, authorize: authorizedDownloadEvent,
    openSession: () => serverInfo?.beginQQInboxSession?.(),
  })
  const { registerRoomTunnel, tunnelBinary } = require('./room-tunnel.cjs')
  roomTunnel = registerRoomTunnel({
    ipcMain, authorize: authorizedDownloadEvent,
    getBinary: () => tunnelBinary({isPackaged:app.isPackaged,resourcesPath:process.resourcesPath,appPath:app.getAppPath()}),
  })
  ipcMain.on('win:minimize', () => { if (win) win.minimize() })
  ipcMain.on('win:toggle-maximize', () => {
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on('win:close', () => { if (win) win.close() })
  ipcMain.handle('win:is-maximized', () => (win ? win.isMaximized() : false))
  ipcMain.handle('shell:open-path', async (_e, targetPath) => {
    try {
      const p = targetPath ? String(targetPath) : defaultMusicFolder()
      fs.mkdirSync(p, { recursive: true })
      const err = await shell.openPath(p)
      return { ok: !err, path: p }
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) }
    }
  })
  ipcMain.handle('dialog:pick-dir', async () => {
    const r = await dialog.showOpenDialog(win || undefined, { properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { canceled: true }
    return { canceled: false, path: r.filePaths[0] }
  })

  ipcMain.on('mini:ready', event => {
    if (!mini || mini.isDestroyed() || event.sender !== mini.webContents || miniReady) return
    miniReady = true
    placeMini(mini)
    const bounds = mini.getContentBounds()
    miniAnchor = [bounds.x, bounds.y]
    if (lastMiniState) mini.webContents.send('mini:state', lastMiniState)
    mini.show()
    if (win && !win.isDestroyed()) win.hide()
  })

  /* ---------- 迷你窗 ---------- */
  // 入口：主窗口右上角那个「缩小」按钮（带上用户选的样式）
  ipcMain.on('mini:open', (_e, layout) => {
    if (!serverInfo) return
    if (layout === 'a' || layout === 'b') miniLayout = layout
    enterMini(serverInfo.port)
  })
  ipcMain.on('mini:toggle', (_e, layout) => {
    if (!serverInfo) return
    if (layout === 'a' || layout === 'b') miniLayout = layout
    if (mini && !mini.isDestroyed()) leaveMini()
    else enterMini(serverInfo.port)
  })
  ipcMain.on('mini:state', (_e, st) => {
    if (st && typeof st === 'object' && win && !win.isDestroyed() && _e.sender === win.webContents) {
      lastMiniState = st
      updateTrayTip(st)
      if (mini && !mini.isDestroyed()) mini.webContents.send('mini:state', st)
    }
  })
  ipcMain.on('mini:set-lock', (_e, locked) => {
    if (!mini || mini.isDestroyed()) return
    try { mini.setMovable(!locked) } catch (err) {}
    try { mini.setIgnoreMouseEvents(!!locked, { forward: true }) } catch (err) {}
  })
  ipcMain.on('mini:ignore-mouse', (_e, ignore) => {
    if (!mini || mini.isDestroyed()) return
    try { mini.setIgnoreMouseEvents(!!ignore, { forward: true }) } catch (err) {}
  })
  // 迷你窗自己的按钮：回主窗口 / 关掉迷你窗
  ipcMain.on('mini:to-main', () => leaveMini())
  ipcMain.on('mini:close', () => leaveMini())

  // 切换样式：窗口换成对应尺寸，并通知页面换布局
  ipcMain.on('mini:set-layout', (_e, layout) => {
    miniLayout = layout === 'b' ? 'b' : 'a'
    if (!mini || mini.isDestroyed()) return
    const size = MINI_SIZE[miniLayout]
    resizeMiniKeepPlace(size.width, size.height)
    // 页面自己发的切换它会先改好布局；主窗口设置页发起的则要由这里转告一声
    mini.webContents.send('mini:layout', miniLayout)
  })

  // 搜索面板展开 / 收起时窗口跟着长高、缩回（渲染进程报内容真实高度）
  ipcMain.on('mini:resize', (event, sizing) => {
    if (!miniReady || !mini || mini.isDestroyed() || event.sender !== mini.webContents || !sizing || typeof sizing !== 'object') return
    const base = MINI_SIZE[miniLayout]
    const cardHeight = sizing.cardHeight === MINI_SIZE.a.height ? MINI_SIZE.a.height : base.height
    const extra = Math.max(0, Math.min(600, Math.round(Number(sizing.extra) || 0)))
    const fitId = Number.isSafeInteger(sizing.fitId) && sizing.fitId > 0 ? sizing.fitId : 0
    resizeMiniKeepPlace(base.width, cardHeight, extra, fitId)
  })

  // 置顶开关
  ipcMain.on('mini:set-pin', (_e, on) => {
    miniPinned = !!on
    if (mini && !mini.isDestroyed()) mini.setAlwaysOnTop(miniPinned)
  })
  ipcMain.handle('mini:is-pinned', () => miniPinned)

  /* ---------- 独立透明置顶桌面歌词窗口（可拖出软件外） ---------- */
  ipcMain.handle('lyric:pick-desktop-color', (event) => {
    if (!authorizedDownloadEvent(event) || !win.isFocused()) return {ok:false,reason:'unavailable'}
    return require('./desktop-color-picker').pickWindowsColor()
  })
  // Store intent separately from native window lifetime; quitting never means off.
  const lyricOpenFile = () => path.join(app.getPath('userData'), 'desktop-lyric-open.json')
  function readDesktopLyricOpen() {
    if (desktopLyricOpenPreference !== undefined) return desktopLyricOpenPreference
    try { desktopLyricOpenPreference = JSON.parse(fs.readFileSync(lyricOpenFile(), 'utf8')).open === true }
    catch (_) { desktopLyricOpenPreference = false }
    return desktopLyricOpenPreference
  }
  function rememberDesktopLyricOpen(open) {
    if (readDesktopLyricOpen() === open) return
    const file = lyricOpenFile(), temp = file + '.tmp'
    try {
      fs.writeFileSync(temp, JSON.stringify({ open }), 'utf8')
      fs.renameSync(temp, file)
      desktopLyricOpenPreference = open
    } catch (err) { console.warn('[rika] desktop lyric preference write failed:', err.message) }
  }
  const isLyricMain = event => !!win && !win.isDestroyed() && event.sender === win.webContents
  ipcMain.handle('lyric:restore-open', event => isLyricMain(event) && readDesktopLyricOpen())
  ipcMain.on('lyric:open', (event, width) => {
    if (!serverInfo || shuttingDown || !isLyricMain(event)) return
    if (dlWin && !dlWin.isDestroyed()) {
      rememberDesktopLyricOpen(true)
      dlWin.show()
      return
    }
    let wa = screen.getPrimaryDisplay().workArea
    const preferredWidth = Number.isFinite(width) ? Math.max(420, Math.min(1800, Math.round(width))) : 680
    let lx = wa.x + (wa.width - Math.min(wa.width, preferredWidth)) / 2
    let ly = wa.y + wa.height - 136 - 42
    const posFile = path.join(app.getPath('userData'), 'desktop-lyric-pos.json')
    try {
      if (fs.existsSync(posFile)) {
        const saved = JSON.parse(fs.readFileSync(posFile, 'utf8'))
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
          lx = Math.round(saved.x)
          ly = Math.round(saved.y)
          wa = screen.getDisplayNearestPoint({ x: lx, y: ly }).workArea
        }
      }
    } catch (err) {}
    dlWin = new BrowserWindow({
      ...fitLyricBounds({ x: lx, y: ly, width: preferredWidth, height: 136 }, wa),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      useContentSize: true,
      title: 'RIKA 桌面歌词',
      icon: APP_ICON,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false
      }
    })
    rememberDesktopLyricOpen(true)
    blockTabTraversal(dlWin.webContents)
    dlWin.setAlwaysOnTop(true, 'screen-saver')
    dlWin.once('ready-to-show', () => {
      if (dlWin && !dlWin.isDestroyed()) dlWin.showInactive()
    })
    dlWin.loadURL('http://127.0.0.1:' + serverInfo.port + '/desktop-lyric.html')
    // The native drag region doesn't dispatch DOM pointer events. Compare in Electron DIP
    // coordinates so even transparent space in the lyric window reveals its controls.
    const lyricWindow = dlWin
    let wasInside = false
    const hoverTimer = setInterval(() => {
      if (lyricWindow.isDestroyed() || !lyricWindow.isVisible()) return
      const p = screen.getCursorScreenPoint()
      const b = lyricWindow.getContentBounds()
      const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
      if (inside !== wasInside) {
        wasInside = inside
        lyricWindow.webContents.send('lyric:hover', inside)
      }
    }, 40)
    let posTimer = null
    dlWin.on('moved', () => {
      clearTimeout(posTimer)
      posTimer = setTimeout(() => {
        if (!dlWin || dlWin.isDestroyed()) return
        try {
          const [nx, ny] = dlWin.getPosition()
          fs.writeFileSync(posFile, JSON.stringify({ x: nx, y: ny }), 'utf8')
        } catch (err) {}
      }, 200)
    })
    dlWin.on('closed', () => {
      clearInterval(hoverTimer)
      clearTimeout(posTimer)
      if (dlWin !== lyricWindow) return
      dlWin = null
      if (!shuttingDown && win && !win.isDestroyed()) {
        rememberDesktopLyricOpen(false)
        win.webContents.send('lyric:closed')
      }
    })
  })
  ipcMain.on('lyric:close', event => {
    if (shuttingDown || !(isLyricMain(event) || (dlWin && !dlWin.isDestroyed() && event.sender === dlWin.webContents))) return
    rememberDesktopLyricOpen(false)
    if (dlWin && !dlWin.isDestroyed()) dlWin.close()
  })
  ipcMain.on('lyric:ignore-mouse', (event, ignore) => {
    if (dlWin && !dlWin.isDestroyed() && event.sender === dlWin.webContents) {
      dlWin.setIgnoreMouseEvents(!!ignore, { forward: true })
    }
  })
  ipcMain.on('lyric:set-pin', (_e, on) => {
    if (dlWin && !dlWin.isDestroyed()) {
      dlWin.setAlwaysOnTop(!!on, on ? 'screen-saver' : 'normal')
    }
  })
  ipcMain.on('lyric:resize', (event, width, height) => {
    if (!dlWin || dlWin.isDestroyed() || event.sender !== dlWin.webContents) return
    const bounds = dlWin.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const next = fitLyricBounds({ ...bounds, width, height }, area)
    if (next.x !== bounds.x || next.y !== bounds.y || next.width !== bounds.width || next.height !== bounds.height) {
      dlWin.setBounds(next)
    }
  })

  /* ---------- 全局快捷键与多媒体键 ---------- */
  const normalizeAccel = (raw) => {
    if (!raw || typeof raw !== 'string') return ''
    let s = raw.trim()
    if (!s) return ''
    const endsWithPlus = s.endsWith('++')
    if (endsWithPlus) s = s.slice(0, -1) + 'Plus'
    const tokenMap = {
      ctrl: 'CommandOrControl',
      control: 'CommandOrControl',
      cmdorctrl: 'CommandOrControl',
      commandorcontrol: 'CommandOrControl',
      alt: 'Alt',
      option: 'Alt',
      shift: 'Shift',
      super: 'Super',
      meta: 'Super',
      win: 'Super',
      arrowleft: 'Left',
      arrowright: 'Right',
      arrowup: 'Up',
      arrowdown: 'Down',
      left: 'Left',
      right: 'Right',
      up: 'Up',
      down: 'Down',
      esc: 'Escape',
      escape: 'Escape',
      space: 'Space',
      spacebar: 'Space',
      plus: 'Plus',
      minus: '-',
      equal: '=',
    }
    const parts = s.split('+').map((p) => p.trim()).filter(Boolean).map((p) => {
      const low = p.toLowerCase()
      if (tokenMap[low]) return tokenMap[low]
      if (/^numpad\d$/i.test(p)) return 'num' + p.slice(6)
      if (p.length === 1) return p.toUpperCase()
      return p
    })
    return parts.join('+')
  }

  const syncShortcuts = createShortcutRegistry(globalShortcut, normalizeAccel, (action) => {
    if (action === 'mini') {
      if (mini && !mini.isDestroyed()) leaveMini()
      else if (serverInfo) enterMini(serverInfo.port)
      return
    }
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('shortcut:trigger', action) } catch (err) {}
    }
  })
  ipcMain.handle('shortcuts:sync', (event, payload) => {
    if (!win || event.sender !== win.webContents) return { ok: false }
    return syncShortcuts(payload)
  })
}


/**
 * 改名迁移：productName 从「夜航播放器」换成 RIKA 之后，
 * Electron 的 userData 目录也跟着变了（%APPDATA%\夜航播放器 → %APPDATA%\RIKA）。
 * 那里躺着登录凭据（.session.json / .auth-state）和 qq-music-api 的 config。
 * 不搬过来的话，老用户打开新版本会发现自己被登出了。
 * 所以：新目录还没有凭据、旧目录有时，复制一份过去。旧目录保持不动，随时可回退。
 */
function migrateOldUserData(newDir) {
  try {
    if (fs.existsSync(path.join(newDir, 'rika-auth-migration-disabled'))) return
    const oldDir = path.join(app.getPath('appData'), '夜航播放器')
    if (!oldDir || oldDir === newDir) return
    if (!fs.existsSync(oldDir)) return
    try { fs.mkdirSync(newDir, { recursive: true }) } catch (err) {}
    // 新目录已经有登录态就别覆盖
    if (fs.existsSync(path.join(newDir, '.session.json'))) return
    const items = ['.session.json', '.auth-state', 'config']
    for (const name of items) {
      const from = path.join(oldDir, name)
      if (!fs.existsSync(from)) continue
      try {
        fs.cpSync(from, path.join(newDir, name), { recursive: true })
        console.log('[rika] 已从旧目录迁移：' + name)
      } catch (err) {}
    }
  } catch (err) {}
}

async function boot() {
  // 数据目录：%APPDATA%\RIKA\
  const userData = app.getPath('userData')
  migrateOldUserData(userData)          // 从「夜航播放器」旧目录搬一次凭据
  process.env.RIKA_DATA_DIR = userData
  // qq-music-api 会往 cwd 下建 .auth-state / config，切到可写目录
  try { process.chdir(app.getPath('userData')) } catch (err) { /* 切不动就用默认 */ }

  const { startServer, cacheMediaTarget } = require(path.join(__dirname, '..', 'server.js'))
  playbackCache = require('./playback-cache').createPlaybackCache({dataDir:userData,mediaTarget:cacheMediaTarget})
  const [info, splashId] = await Promise.all([
    startServer({ autoPort: true, quiet: true, playbackCache }),
    splashDistributionId({ packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath() })
  ])
  const { useDesktopOrigin } = require('./origin')
  const port = await useDesktopOrigin(info.port, userData)
  serverInfo = { ...info, port, backendPort:info.port, splashId }
  createWindow(port, splashId)
}

app.whenReady().then(async () => {
  registerIpc()
  try {
    await boot()
    createTray()
  } catch (err) {
    dialog.showErrorBox('RIKA 启动失败', String((err && err.message) || err))
    app.quit()
    return
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverInfo) createWindow(serverInfo.port, serverInfo.splashId)
  })
})

// 先接管 Electron 默认退出行为，忽略启动时合库临时窗口的关闭。
app.on('window-all-closed', () => {
  if (serverInfo && process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
  try { globalShortcut.unregisterAll() } catch (err) {}
})

app.on('before-quit', (e) => {
  if (shuttingDown) { e.preventDefault(); return }
  shuttingDown = true
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
  try { globalShortcut.unregisterAll() } catch (err) {}
  // Wait for both private/remote room listeners and the music server to close.
  e.preventDefault()
  const stopMusicServer = () => require(path.join(__dirname, '..', 'server.js')).stopServer()
  Promise.allSettled([
    Promise.resolve().then(stopMusicServer),
    Promise.resolve().then(() => playbackCache?.close()),
    Promise.resolve().then(() => roomLan?.shutdown()),
    Promise.resolve().then(() => roomTunnel?.shutdown()),
  ]).finally(() => app.exit(0))
})
