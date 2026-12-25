/**
 * RIKA · 本地服务
 *
 * 一个端口把三件事串在一起：
 *   1. 静态页面（cloud.html / tokens.css / app.css）
 *   2. 网易云音乐 API（进程内启动，127.0.0.1:3000）
 *   3. QQ 音乐 API（进程内启动，127.0.0.1:3200）
 *
 * 页面只跟 8080 打交道，用 /nc/** 和 /qq/** 两个前缀反向代理到上面两个服务，
 * 同源之后前端不用处理 CORS，也不用担心 cookie 跨域。
 */

const http = require('http')
const net = require('net')
const fs = require('fs')
const path = require('path')

/** 静态资源根目录：打包成 asar 后仍然是 app 内部这份文件 */
const ROOT = __dirname

/**
 * 可写数据目录。
 * 打包成 Electron 应用后 ROOT 在 asar 里是只读的，登录凭据不能写在那边，
 * 所以主进程会通过 RIKA_DATA_DIR 传一个 userData 路径进来；
 * 直接 node server.js 跑的时候还是留在项目根目录。
 */
const DATA_DIR = process.env.RIKA_DATA_DIR || process.env.YEHANG_DATA_DIR || ROOT
process.env.RIKA_DATA_DIR = DATA_DIR
try { fs.mkdirSync(DATA_DIR, { recursive: true }) } catch (err) { /* 没权限就用只读模式 */ }

let PORT = Number(process.env.WEB_PORT || 8080)
let NC_PORT = Number(process.env.NC_PORT || 3000)
let QQ_PORT = Number(process.env.QQ_PORT || 3200)

/** 端口是否空闲 */
function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.once('listening', () => probe.close(() => resolve(true)))
    probe.listen(port, '127.0.0.1')
  })
}

/** 从 start 往后找一个空闲端口，顺便避开已经用掉的 */
async function pickPort(start, taken) {
  for (let p = start; p < start + 80; p++) {
    if (taken.has(p)) continue
    if (await portFree(p)) return p
  }
  throw new Error('找不到可用端口（从 ' + start + ' 起）')
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',   // ES 模块：给 vendor/amll 用
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ico': 'image/x-icon',
}

/* ---------- 1. 网易云 API ---------- */
function startNetease(port) {
  try {
    const { serveNcmApi } = require('@neteasecloudmusicapienhanced/api')
    serveNcmApi({ port: port || NC_PORT, host: '127.0.0.1', checkVersion: false })
  } catch (err) {
    console.error('[netease] 启动失败:', err.message)
  }
}

/* ---------- 2. QQ 音乐 API（require 即监听，端口读 env.PORT） ---------- */
function ensureQQSessionEnv() {
  try {
    const secretFile = path.join(DATA_DIR, '.qq-session-secret')
    let secret = ''
    try { secret = fs.readFileSync(secretFile, 'utf8').trim() } catch (e) {}
    if (!secret || secret.length < 32) {
      secret = require('crypto').randomBytes(32).toString('hex')
      fs.mkdirSync(DATA_DIR, { recursive: true })
      fs.writeFileSync(secretFile, secret, { mode: 0o600 })
    }
    process.env.QQ_AUTH_SESSION_PATH = path.join(DATA_DIR, 'qq-auth-session.enc')
    process.env.QQ_SESSION_SECRET = secret
  } catch (err) {
    console.error('[qq] 初始化会话持久化环境失败:', err.message)
  }
}

function startQQ(port) {
  // 这个包 require 那一刻就按 env.PORT 监听，且读取 QQ_AUTH_SESSION_PATH / QQ_SESSION_SECRET 开启重启免重登
  process.env.PORT = String(port || QQ_PORT)
  ensureQQSessionEnv()
  try {
    const pkg = require('@yakult-green-tea/qq-music-api')
    if (pkg && pkg.server) {
      pkg.server.on('error', (err) => console.error('[qq] 服务错误:', err.message))
    }
  } catch (err) {
    console.error('[qq] 启动失败:', err.message)
  }
}

/* ---------- 3. 反向代理 ---------- */
/**
 * 上游 Set-Cookie 的路径是 /login/qr/check 这种子路径，浏览器会按目录收窄作用域，
 * 之后请求 /user/playlist 就带不上 cookie。这里统一改成 Path=/，并去掉 Domain 和
 * Secure（本机是 http，带 Secure 的 cookie 存不进去）。
 */
function rewriteCookies(setCookie) {
  if (!setCookie) return setCookie
  const list = Array.isArray(setCookie) ? setCookie : [setCookie]
  const out = list.map((raw) =>
    String(raw)
      .split(';')
      .filter((part) => {
        const key = part.split('=')[0].trim().toLowerCase()
        return key !== 'domain' && key !== 'path' && key !== 'secure' && key !== 'samesite'
      })
      .join(';') + '; Path=/; SameSite=Lax'
  )
  return out
}

/**
 * 登录态在服务端自己记一份。
 *
 * 扫码成功那一次响应会下发 MUSIC_U / qqmusic_session 这类凭据，靠浏览器存 cookie
 * 会受 SameSite、Path、http 下 Secure 被拒等各种因素影响，实测会出现「扫码成功
 * 但读不到账号」——因为紧接着的 login/status 根本没带上 cookie。
 *
 * 所以这里把上游下发的 cookie 收进内存里的 cookie 罐，之后所有 /nc、/qq 请求都
 * 由服务端主动注入 Cookie 头，前端不用管。单机单人使用，这个做法最稳。
 */
const jars = { nc: new Map(), qq: new Map() }
let qqInboxEpoch = 0, qqInboxToken, qqLogouts = 0
function updateQQInboxIdentity() {
  const token = jars.qq.get('qqmusic_session')
  if (token !== qqInboxToken) { qqInboxToken = token; ++qqInboxEpoch }
}
function currentQQInboxAccount() {
  updateQQInboxIdentity()
  return !qqLogouts && qqInboxToken ? {token:qqInboxToken,epoch:qqInboxEpoch} : null
}

/** 登录凭据落盘，重启服务不用重新扫码 */
const SESSION_FILE = path.join(DATA_DIR, '.session.json')
let saveTimer = 0

function loadSessions() {
  try {
    const raw = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
    for (const key of ['nc', 'qq']) {
      const obj = raw[key] || {}
      for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') jars[key].set(k, v)
    }
    const n = jars.nc.size + jars.qq.size
    if (n) console.log(`[cookie] 已恢复上次登录态（${n} 项）`)
  } catch (err) {
    /* 首次运行没有这个文件，正常 */
  }
}

function saveSessions() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      const data = { nc: Object.fromEntries(jars.nc), qq: Object.fromEntries(jars.qq) }
      fs.writeFileSync(SESSION_FILE, JSON.stringify(data), { mode: 0o600 })
    } catch (err) {
      console.error('[cookie] 保存登录态失败:', err.message)
    }
  }, 300)
}

function absorbCookies(jar, setCookie) {
  if (!setCookie) return
  const list = Array.isArray(setCookie) ? setCookie : [setCookie]
  const before = jar.size
  for (const raw of list) {
    const pair = String(raw).split(';')[0]
    const eq = pair.indexOf('=')
    if (eq < 1) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()
    if (!name) continue
    if (value === '' || /^(deleted|expired)$/i.test(value)) jar.delete(name)
    else jar.set(name, value)
  }
  if (jar === jars.qq) updateQQInboxIdentity()
  // 只打印键名，不打印值（凭据不进日志）；用于确认扫码后凭据到底有没有收进来
  if (jar.size !== before || list.length) {
    console.log(`[cookie] 现有键: ${Array.from(jar.keys()).join(', ') || '(空)'}`)
    saveSessions()
  }
}

function jarToCookieHeader(jar) {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

function makeProxy(prefix, getPort, label, jar) {
  return function handle(req, res) {
    const targetPort = typeof getPort === 'function' ? getPort() : getPort
    const upstreamPath = req.url.slice(prefix.length) || '/'
    const qqLogout = prefix === '/qq' && /\/logout\/?$/i.test(upstreamPath.split('?')[0])
    let logoutSettled = false
    if (qqLogout) { ++qqLogouts; ++qqInboxEpoch }
    const settleLogout = () => {
      if (!qqLogout || logoutSettled) return
      logoutSettled = true
      --qqLogouts
      updateQQInboxIdentity()
    }
    const headers = Object.assign({}, req.headers, {
      host: `127.0.0.1:${targetPort}`,
      // 网易云 API 自带 2 分钟响应缓存，会把扫码轮询 / 登录态卡成旧值，全部绕过
      'x-apicache-bypass': '1',
    })

    // 服务端记住的登录凭据优先注入（和浏览器自带的合并，罐里的值覆盖同名项）
    // 说明：登录态只用服务端 cookie 罐维持，因此浏览器即使因 Path/SameSite 存不下也不影响。
    if (jar.size) {
      const merged = new Map()
      for (const part of String(req.headers.cookie || '').split(';')) {
        const pair = part.trim()
        const eq = pair.indexOf('=')
        if (eq > 0) merged.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
      }
      for (const [k, v] of jar.entries()) merged.set(k, v)
      headers.cookie = Array.from(merged.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ')
      if (prefix === '/qq' && jar.get('qqmusic_session')) {
        headers['x-qq-session'] = jar.get('qqmusic_session')
      }
    }

    const upstream = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        path: upstreamPath,
        method: req.method,
        headers,
      },
      (upRes) => {
        absorbCookies(jar, upRes.headers['set-cookie'])
        // 退出登录时把本地记的凭据也清掉
        if (/\/logout\b/.test(upstreamPath)) {
          jar.clear()
          saveSessions()
          console.log('[cookie] 已退出，凭据已清除')
          if (jar === jars.qq) updateQQInboxIdentity()
        }
        settleLogout()

        const out = Object.assign({}, upRes.headers)
        if (out['set-cookie']) out['set-cookie'] = rewriteCookies(out['set-cookie'])
        // 接口响应一律不缓存：登录态 / 扫码轮询读到旧值会表现成「扫码成功但读不到账号」
        out['cache-control'] = 'no-store'
        res.writeHead(upRes.statusCode || 502, out)
        upRes.pipe(res)
      }
    )

    upstream.on('error', (err) => {
      settleLogout()
      if (res.headersSent) return res.end()
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          code: 502,
          msg: `${label} 服务没有响应（127.0.0.1:${targetPort}）：${err.message}`,
        })
      )
    })

    req.pipe(upstream)
  }
}


// Process-only request capability. The existing NetEase login stays in this cookie jar;
// neither a renderer nor an externally provided URL can obtain the credentials.
const NETEASE_ROOM_OPS = Object.freeze({
  login:'login_status',follows:'user_follows',followers:'user_followeds',
  status:'listentogether_status',create:'listentogether_room_create',message:'send_text',
  inbox:'msg_private',history:'msg_private_history',chat_text:'send_text',official_accept:'listentogether_accept',
})
function beginNetEaseTogetherSession() {
  const login = jars.nc.get('MUSIC_U')
  if (!login) return null
  const cookie = Object.fromEntries(jars.nc)
  const stillCurrent = () => jars.nc.get('MUSIC_U') === login
  return async (op,args={}) => {
    if (!stillCurrent() || !Object.hasOwn(NETEASE_ROOM_OPS,op)) throw Error('netease_session_changed')
    const fn = require('@neteasecloudmusicapienhanced/api')[NETEASE_ROOM_OPS[op]]
    if (typeof fn !== 'function') throw Error('netease_feature_unavailable')
    const id = /^[1-9][0-9]{0,19}$/
    let data = {}
    if (op === 'follows' || op === 'followers') {
      if (typeof args.uid !== 'string' || !id.test(args.uid) ||
          !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50 ||
          !Number.isInteger(args.offset) || args.offset < 0 || args.offset > 400) throw Error('invalid_contact_page')
      data = {uid:args.uid,limit:args.limit,offset:args.offset}
    } else if (op === 'inbox') {
      data={offset:0,limit:25}
    } else if (op === 'history') {
      if(typeof args.uid!=='string'||!id.test(args.uid))throw Error('invalid_message_peer')
      data={uid:args.uid,before:0,limit:30}
    } else if (op === 'official_accept') {
      const validRoom=require('./electron/netease-official-invite.cjs').validRoom
      if(!validRoom(args.roomId)||typeof args.inviterId!=='string'||!id.test(args.inviterId))throw Error('invalid_official_invite')
      data={roomId:args.roomId,inviterId:args.inviterId}
    } else if (op === 'chat_text') {
      const text=require('./electron/netease-chat-text.cjs').normalizeNetEaseChatText(args.msg)
      if(typeof args.user_ids!=='string'||!id.test(args.user_ids)||!text)throw Error('invalid_chat_message')
      data={user_ids:args.user_ids,msg:text}
    } else if (op === 'message') {
      const prefix = '想和你一起听歌，打开这个网易云音乐邀请链接加入：\n'
      if (typeof args.user_ids !== 'string' || !id.test(args.user_ids) ||
          typeof args.msg !== 'string' || !args.msg.startsWith(prefix) ||
          !require('./vendor/netease-room-invite.js').parseInvite(args.msg.slice(prefix.length)))
        throw Error('invalid_netease_message')
      data = {user_ids:args.user_ids,msg:args.msg}
    }
    let answer
    try { answer = await fn({...data,cookie:{...cookie},timeout:8000}) }
    catch (error) {
      // Forward only a provider rejection code; never an upstream body/cookie on error.
      if (stillCurrent() && Number.isInteger(error?.status) && error.status >= 400 && error.status < 500)
        return {code:error.status}
      throw Error('netease_request_failed')
    }
    if (!stillCurrent()) throw Error('netease_session_changed')
    return answer?.body
  }
}

// Never mount QQ Music private reads on the loopback HTTP router.
function beginQQInboxSession() {
  return require('./electron/qq-inbox.cjs').beginQQInbox({current:currentQQInboxAccount})
}

const proxyNc = makeProxy('/nc', () => NC_PORT, '网易云', jars.nc)
const proxyQq = makeProxy('/qq', () => QQ_PORT, 'QQ 音乐', jars.qq)

/* ---------- 4. 静态文件 ---------- */
function serveStatic(req, res) {
  let pathname = decodeURIComponent(req.url.split('?')[0])
  if (pathname === '/') pathname = '/cloud.html'
  // Browsers without an explicit favicon (mini/desktop lyric) use the same icon as the tray.
  if (pathname === '/favicon.ico') pathname = '/electron/rika-tray.ico'

  const rel = path.normalize(pathname).replace(/^([\\/])+/, '')
  // 别把登录凭据之类的隐藏文件当静态资源发出去
  if (rel.split(/[\\/]/).some((seg) => seg.startsWith('.') ||
    /^(?:rika-playback-v1|playback-cache\.json(?:\.tmp)?)$/i.test(seg))) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('404 not found: ' + pathname)
  }

  const filePath = path.join(ROOT, rel)
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403)
    return res.end('forbidden')
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('404 not found: ' + pathname)
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': 'no-store',
    })
    fs.createReadStream(filePath).pipe(res)
  })
}

/* ---------- 5. 登录凭据写入接口 ---------- */
/**
 * 扫码成功的响应体里，上游还会把 cookie 串在 body.cookie 里返回一份。
 * 万一 Set-Cookie 头在某些环境下没被我们收到（实测网易云会走不同分支），
 * 前端就把这个串 POST 过来兜底，服务端直接收进罐子。
 */
function handleSession(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
    return res.end(JSON.stringify({ code: 405, msg: '只接受 POST' }))
  }
  let raw = ''
  req.on('data', (chunk) => {
    raw += chunk
    if (raw.length > 64 * 1024) req.destroy()
  })
  req.on('end', () => {
    try {
      const body = JSON.parse(raw || '{}')
      const jar = body.plat === 'qq' ? jars.qq : jars.nc
      const cookieStr = String(body.cookie || '')
      if (!cookieStr) throw new Error('cookie 为空')
      // 上游给的是一整串 "k1=v1; k2=v2"，按分号切开逐项收
      for (const pair of cookieStr.split(';')) {
        const eq = pair.indexOf('=')
        if (eq < 1) continue
        const name = pair.slice(0, eq).trim()
        const value = pair.slice(eq + 1).trim()
        if (name && value) jar.set(name, value)
      }
      if (jar === jars.qq) updateQQInboxIdentity()
      saveSessions()
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ code: 200, keys: Array.from(jar.keys()) }))
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: 400, msg: err.message }))
    }
  })
}

/* ---------- 5.5 音频字节中转 ----------
 *
 * 为什么要这个：
 *   音频直链在第三方 CDN 上，浏览器用 <audio> 播不受跨域限制，
 *   但 Web Audio 要做「无缝衔接」必须 fetch 到字节再 decodeAudioData，
 *   而那条请求会被 CORS 挡掉（实测 Failed to fetch）。
 *   预加载因此从来没成功过，衔接只能靠 onEnded 重开一条路，就有缝。
 *
 *   这里由本机服务中转：只放行 http/https，只转发音频相关的请求头，
 *   支持 Range（<audio> 拖动进度要用），并在响应里放开 CORS。
 */
const MEDIA_ALLOW_HOST = /(^|\.)(126\.net|127\.net|qq\.com|gtimg\.cn|qqmusic\.qq\.com)$/i
let playbackCache = null
function cacheMediaTarget(raw) {
  const target = new URL(raw)
  if (!/^https?:$/.test(target.protocol) || !MEDIA_ALLOW_HOST.test(target.hostname)) throw new Error('音源不在白名单内')
  return target
}

function handleMedia(req, res) {
  let target
  try {
    const u = new URL(req.url, 'http://127.0.0.1')
    const raw = u.searchParams.get('u')
    if (!raw) throw new Error('缺少 u 参数')
    target = new URL(raw)
  } catch (err) {
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    return res.end(JSON.stringify({ code: 400, msg: '地址不合法' }))
  }
  if (!/^https?:$/.test(target.protocol)) {
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    return res.end(JSON.stringify({ code: 400, msg: '只支持 http/https' }))
  }
  if (!MEDIA_ALLOW_HOST.test(target.hostname)) {
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
    return res.end(JSON.stringify({ code: 403, msg: '不在白名单内的域名：' + target.hostname }))
  }
  const headers = {}
  // Range 必须转发，否则拖动进度会整段重下
  if (req.headers.range) headers.range = req.headers.range
  if (req.headers['if-range']) headers['if-range'] = req.headers['if-range']
  headers['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'

  const lib = target.protocol === 'https:' ? require('https') : require('http')
  const upstream = lib.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname + target.search,
      method: 'GET',
      headers,
    },
    (up) => {
      const ct = up.headers['content-type'] || ''
      const isImg = /^image\//i.test(ct)
      const out = {
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'content-length, content-range, accept-ranges',
        'cache-control': isImg ? 'public, max-age=86400' : 'no-store',
      }
      if (up.headers['content-type']) out['content-type'] = up.headers['content-type']
      if (up.headers['content-length']) out['content-length'] = up.headers['content-length']
      if (up.headers['content-range']) out['content-range'] = up.headers['content-range']
      if (up.headers['accept-ranges']) out['accept-ranges'] = up.headers['accept-ranges']
      res.writeHead(up.statusCode || 200, out)
      up.pipe(res)
      up.on('error', () => { try { res.destroy() } catch (e) {} })
    }
  )
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: 502, msg: '音频中转失败' }))
    } else {
      try { res.destroy() } catch (e) {}
    }
  })
  // 客户端提前断开就掐掉上游，别留在那下载
  req.on('close', () => { try { upstream.destroy() } catch (e) {} })
  upstream.end()
}

/* ---------- 5.5 MV 搜索代理（B站 / YouTube） ---------- */
function fetchHttpsText(urlStr, extraHeaders, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr)
    const lib = u.protocol === 'https:' ? require('https') : require('http')
    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method: 'GET',
        headers: Object.assign({
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        }, extraHeaders || {}),
      },
      (up) => {
        const chunks = []
        up.on('data', (c) => chunks.push(c))
        up.on('end', () => resolve({ status: up.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.setTimeout(timeoutMs || 6000, () => { req.destroy(new Error('请求超时')) })
    req.on('error', reject)
    req.end()
  })
}

async function handleMvSearch(req, res) {
  const sendJson = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(obj))
  }
  try {
    const u = new URL(req.url, 'http://127.0.0.1')
    const src = u.searchParams.get('source') === 'yt' ? 'yt' : 'bili'
    const q = (u.searchParams.get('q') || '').trim()
    if (!q) return sendJson(200, { code: 200, list: [] })

    if (src === 'bili') {
      const api = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&page_size=12&keyword=' + encodeURIComponent(q)
      const r = await fetchHttpsText(api, { referer: 'https://www.bilibili.com/', cookie: 'buvid3=RIKA-PLAYER-0001' }, 6000)
      const data = JSON.parse(r.body || '{}')
      const arr = (data && data.data && Array.isArray(data.data.result)) ? data.data.result : []
      const list = arr.filter((x) => x && x.bvid).slice(0, 12).map((x) => {
        const pic = String(x.pic || '').replace(/^\/\//, 'https://')
        return {
          id: x.bvid,
          source: 'bili',
          title: String(x.title || '').replace(/<[^>]+>/g, ''),
          author: String(x.author || ''),
          cover: pic,
          dur: String(x.duration || ''),
          play: Number(x.play) || 0,
          url: 'https://www.bilibili.com/video/' + encodeURIComponent(x.bvid),
          embed: 'https://player.bilibili.com/player.html?bvid=' + encodeURIComponent(x.bvid) + '&high_quality=1&autoplay=1',
        }
      })
      return sendJson(200, { code: 200, list })
    }

    // YouTube：解析搜索页 ytInitialData
    const ytUrl = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q)
    const r = await fetchHttpsText(ytUrl, { 'accept-language': 'en-US,en;q=0.9' }, 6000)
    const m = r.body.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/)
    const list = []
    if (m) {
      const json = JSON.parse(m[1])
      const secs = json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || []
      for (const sec of secs) {
        const items = sec?.itemSectionRenderer?.contents || []
        for (const it of items) {
          const v = it && it.videoRenderer
          if (!v || !v.videoId) continue
          const title = (v.title?.runs || []).map((x) => x.text).join('') || v.title?.simpleText || ''
          const author = (v.ownerText?.runs || []).map((x) => x.text).join('') || ''
          const dur = v.lengthText?.simpleText || ''
          const cover = 'https://i.ytimg.com/vi/' + encodeURIComponent(v.videoId) + '/hqdefault.jpg'
          list.push({
            id: v.videoId,
            source: 'yt',
            title,
            author,
            cover,
            dur,
            play: 0,
            url: 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.videoId),
            embed: 'https://www.youtube.com/embed/' + encodeURIComponent(v.videoId) + '?autoplay=1',
          })
          if (list.length >= 12) break
        }
        if (list.length >= 12) break
      }
    }
    return sendJson(200, { code: 200, list })
  } catch (err) {
    return sendJson(200, { code: 502, list: [], msg: err && err.message ? err.message : 'MV 搜索失败' })
  }
}

const steamPresence = require('./steam-presence')

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 65536) raw = raw.slice(0, 65536)
    })
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch (e) { resolve({}) }
    })
    req.on('error', () => resolve({}))
  })
}

async function handleSteam(req, res) {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(obj))
  }
  try {
    const p = req.url.split('?')[0]
    if (p === '/steam/status' && req.method === 'GET') {
      return send(200, steamPresence.getStatus())
    }
    if (p === '/steam/qr/start' && req.method === 'POST') {
      const r = await steamPresence.startQrLogin()
      return send(200, r)
    }
    if (p === '/steam/sync' && req.method === 'POST') {
      const body = await readJsonBody(req)
      steamPresence.syncTrack(body)
      return send(200, { ok: true })
    }
    if (p === '/steam/config' && req.method === 'POST') {
      const body = await readJsonBody(req)
      return send(200, steamPresence.updateConfig(body))
    }
    if (p === '/steam/logout' && req.method === 'POST') {
      return send(200, steamPresence.logout())
    }
    return send(404, { error: 'not found' })
  } catch (err) {
    return send(500, { error: err && err.message ? err.message : 'steam error' })
  }
}

/* ---------- 6. 主服务 ---------- */
/* ---------- 动态封面壁纸代理（Apple Music Motion Artwork） ---------- */
const motionCoverCache = new Map()
async function handleMotionCover(req, res) {
  const sendJson = (code, obj) => {
    const body = JSON.stringify(obj)
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(body)
  }
  try {
    const u = new URL(req.url, 'http://127.0.0.1')
    const source = (u.searchParams.get('source') || 'apple').toLowerCase()
    const title = (u.searchParams.get('title') || '').trim()
    const artist = (u.searchParams.get('artist') || '').trim()
    const album = (u.searchParams.get('album') || '').trim()
    if (!title) return sendJson(200, { ok: false })
    const cacheKey = source + '|' + title.toLowerCase() + '|' + artist.toLowerCase() + '|' + album.toLowerCase()
    if (motionCoverCache.has(cacheKey)) return sendJson(200, motionCoverCache.get(cacheKey))

    let result = { ok: false }
    if (source === 'apple') {
      const term = encodeURIComponent((title + ' ' + artist).trim())
      const searchRes = await fetchHttpsText('https://itunes.apple.com/search?term=' + term + '&entity=song&limit=5&country=us', {}, 5500)
      const data = JSON.parse(searchRes.body || '{}')
      const list = Array.isArray(data.results) ? data.results : []
      const pick = list.find((x) => x && x.collectionViewUrl && album && (x.collectionName || '').toLowerCase().includes(album.toLowerCase())) ||
        list.find((x) => x && x.collectionViewUrl)
      if (pick && pick.collectionViewUrl) {
        const pageRes = await fetchHttpsText(pick.collectionViewUrl, {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'accept-language': 'en-US,en;q=0.9',
        }, 6500)
        const html = pageRes.body || ''
        const mp4Match = html.match(/https:\/\/mvod\.itunes\.apple\.com\/[^"'\s\\]+\.mp4/i) ||
          html.match(/https:\/\/[^"'\s\\]*apple\.com\/[^"'\s\\]*motion[^"'\s\\]*\.mp4/i)
        if (mp4Match) {
          result = { ok: true, url: mp4Match[0].replace(/\\u002F/g, '/'), kind: 'mp4', source: 'apple' }
        } else {
          const m3u8Match = html.match(/https:\/\/mvod\.itunes\.apple\.com\/[^"'\s\\]+\.m3u8/i)
          if (m3u8Match) {
            const m3u8Url = m3u8Match[0].replace(/\\u002F/g, '/')
            try {
              const pl = await fetchHttpsText(m3u8Url, {}, 4500)
              const mp4InPl = (pl.body || '').match(/https?:\/\/[^\s"']+\.mp4[^\s"']*/i)
              if (mp4InPl) result = { ok: true, url: mp4InPl[0], kind: 'mp4', source: 'apple' }
              else result = { ok: true, url: m3u8Url, kind: 'hls', source: 'apple' }
            } catch (e2) {
              result = { ok: true, url: m3u8Url, kind: 'hls', source: 'apple' }
            }
          }
        }
      }
    }
    if (motionCoverCache.size > 200) motionCoverCache.clear()
    motionCoverCache.set(cacheKey, result)
    return sendJson(200, result)
  } catch (err) {
    return sendJson(200, { ok: false, msg: err && err.message ? err.message : '' })
  }
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/nc/')) {
    // These mutations are now allowed only through the trusted Electron draft flow.
    let subPath
    try { subPath = decodeURIComponent(req.url.split('?')[0]).replace(/\/+/g,'/').replace(/\/$/,'').toLowerCase() }
    catch { res.writeHead(400); return res.end() }
    if (subPath === '/nc/send/text' || subPath === '/nc/listentogether/room/create' || subPath === '/nc/listentogether/accept' ||
        subPath === '/nc/msg/private' || subPath === '/nc/msg/private/history') {
      res.writeHead(403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      return res.end('{"code":403,"message":"Use the RIKA desktop confirmation flow."}')
    }
    return proxyNc(req, res)
  }
  if (req.url.startsWith('/qq/')) return proxyQq(req, res)
  if (req.url === '/_session') return handleSession(req, res)
  if (req.url.startsWith('/media?')) return handleMedia(req, res)
  if (playbackCache && req.url.startsWith('/playback-cache/')) {
    return playbackCache.serve(req,res).catch(() => {
      if (res.headersSent) return res.destroy()
      res.writeHead(502, {'cache-control':'no-store'}); res.end()
    })
  }
  if (req.url.startsWith('/mv/search?')) return handleMvSearch(req, res)
  if (req.url.startsWith('/motion-cover?')) return handleMotionCover(req, res)
  if (req.url.startsWith('/steam/')) return handleSteam(req, res)
  serveStatic(req, res)
})

/**
 * 启动整套服务，返回实际用到的端口。
 *
 * autoPort=true 时（Electron 里用）会从 8080 / 3000 / 3200 往后找空闲端口，
 * 这样用户机器上同时开着别的实例、或者 3000 被别的程序占着，也都能起来。
 */
async function startServer(opts = {}) {
  const auto = opts.autoPort !== false
  const taken = new Set()
  if (auto) {
    PORT = await pickPort(Number(process.env.WEB_PORT || 8080), taken)
    taken.add(PORT)
    NC_PORT = await pickPort(Number(process.env.NC_PORT || 3000), taken)
    taken.add(NC_PORT)
    QQ_PORT = await pickPort(Number(process.env.QQ_PORT || 3200), taken)
  }

  playbackCache = opts.playbackCache || null
  startNetease(NC_PORT)
  startQQ(QQ_PORT)
  loadSessions()

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', resolve)
  })

  const info = { port: PORT, ncPort: NC_PORT, qqPort: QQ_PORT, dataDir: DATA_DIR, beginNetEaseTogetherSession, beginQQInboxSession }
  if (!opts.quiet) {
    console.log('\nRIKA 服务已启动')
    console.log('  页面      http://localhost:' + info.port + '/')
    console.log('  网易云    /nc/**  → 127.0.0.1:' + info.ncPort)
    console.log('  QQ 音乐   /qq/**  → 127.0.0.1:' + info.qqPort)
    console.log('  数据目录  ' + info.dataDir + '\n')
  }
  return info
}

function stopServer() {
  return new Promise((resolve) => {
    try { server.close(() => resolve()) } catch (err) { resolve() }
  })
}

module.exports = { startServer, stopServer, cacheMediaTarget, ROOT, DATA_DIR }

/* 直接 node server.js 跑的时候自动启动（打包成应用时由主进程调用 startServer） */
if (require.main === module) {
  startServer({ autoPort: false }).catch((err) => {
    console.error('启动失败:', err.message)
    process.exit(1)
  })
}
