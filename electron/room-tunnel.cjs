'use strict'

// User-initiated only: the helper exposes the isolated metadata relay, never
// the web UI, music provider, credential store, or LAN relay.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')

const START = 'rika-rooms:start-remote'
const STOP = 'rika-rooms:stop-remote'
const PINNED_SHA256 = 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba'
const WAIT_MS = 25_000
const VERIFY_MS = 23_000
const TEMP_PREFIX = 'rika-room-tunnel-'
const MESSAGES = {
  denied: '只能在 RIKA 主窗口操作房间。',
  unavailable: '当前版本未找到 Windows 公网共享组件，请使用支持该功能的 RIKA 安装包，或改用局域网模式。',
  integrity: '公网共享组件校验未通过，RIKA 没有运行它。请使用可信的 RIKA 安装包。',
  address: '暂时无法从 Cloudflare 申请临时地址。请稍后重试，或使用自有中继。',
  edge: '临时地址申请成功，但无法连接 Cloudflare 中继（QUIC 和 HTTP/2）。请检查网络，或使用自有中继。',
  loopback: 'RIKA 本机房间未通过连通性自检。请重启 RIKA 后重试。',
  route: 'Cloudflare 已连接，但临时地址未能通过房间连通性验证。请稍后重试，或使用自有中继。',
  dns: '临时地址暂时无法解析（DNS）。请稍后重试，或使用自有中继。',
  tls: '本机未能建立可信的加密连接（TLS）。请检查系统时间、网络代理或证书设置。',
  refused: '临时地址拒绝了房间连接。请稍后重试，或使用自有中继。',
  upstream: 'Cloudflare 暂未把连接转发到本机房间。请稍后重试，或使用自有中继。',
  no_pong: '临时地址已建立 WebSocket，但没有收到 RIKA 房间响应。请稍后重试，或使用自有中继。',
  stopped: '已取消公网共享。',
  failed: '公网共享没有启动。请重试，或改用局域网模式。',
}
const failure = (code) => ({ok:false,message:MESSAGES[code] || MESSAGES.failed})
const problem = (code, retryRoute=false) => Object.assign(new Error(code), {tunnelCode:code,retryRoute})

function tunnelBinary({ isPackaged, resourcesPath, appPath }) {
  const base = isPackaged ? resourcesPath : path.join(appPath, 'build')
  return path.join(base, 'room-tunnel', 'cloudflared.exe')
}

function childEnvironment(home, parent) {
  // Pass only what Windows needs. Don't inherit TUNNEL_*, proxy credentials,
  // access tokens, a user Cloudflare config location, or a writable user PATH.
  const env = {}
  for (const name of ['SystemRoot','WINDIR','SYSTEMDRIVE','OS']) {
    const actual = Object.keys(parent).find(k => k.toUpperCase() === name.toUpperCase())
    if (actual && parent[actual]) env[name] = parent[actual]
  }
  const systemRoot = env.SystemRoot || env.WINDIR
  if (systemRoot) env.PATH = path.join(systemRoot, 'System32') + path.delimiter + systemRoot
  const drive = path.parse(home).root.replace(/[\\/]$/, '')
  return Object.assign(env, {
    HOME: home, USERPROFILE: home,
    HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length),
    APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, TMPDIR: home,
    XDG_CONFIG_HOME: home, XDG_DATA_HOME: home,
  })
}

async function verifyHelper(file, expectedSha, signal) {
  let stat
  try { stat = await fs.promises.lstat(file) }
  catch { throw problem('unavailable') }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > 128 * 1024 * 1024) throw problem('integrity')
  signal.throwIfAborted()
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file, {signal})) hash.update(chunk)
  if (hash.digest('hex') !== expectedSha) throw problem('integrity')
}

function readTunnelLine(line, result) {
  // cloudflared 2026.12.0 emits a log table for the provisioned URL and
  // 'Registered tunnel connection' only after the edge registration succeeds.
  if (line.includes('Your quick Tunnel has been created!')) result.banner = true
  if (result.banner && !result.host) {
    const url = line.match(/\|\s*https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com)\s*\|/i)
    if (url) result.host = url[1].toLowerCase()
  }
  if (/\bINF\s+Registered tunnel connection(?:\s|$)/.test(line)) result.registered = true
}

function monitorChild(child, signal, timeoutMs, onGone) {
  const result = { banner:false, host:null, registered:false }
  let failed = false
  let settled = false
  let timer
  let abort
  let settleReady
  let settleExit
  const exited = new Promise(resolve => { settleExit = resolve })
  const ready = new Promise((resolve, reject) => {
    settleReady = (err, url) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (abort) signal.removeEventListener('abort', abort)
      if (err) reject(err)
      else resolve(url)
    }
    abort = () => settleReady(problem('stopped'))
    signal.addEventListener('abort', abort, {once:true})
    timer = setTimeout(() => settleReady(problem(result.host ? 'edge' : 'address')), timeoutMs)
    if (signal.aborted) abort()
  })
  const quit = () => {
    if (failed) return
    failed = true
    settleExit()
    settleReady(problem(result.host ? 'edge' : 'address'))
    onGone()
  }
  child.once('error', quit)
  child.once('exit', quit)
  child.once('close', quit)
  const attach = (stream) => {
    if (!stream) return
    let partial = ''
    let overflow = false
    stream.on('data', (chunk) => {
      // Always drain both pipes; never write log contents anywhere. Partial
      // lines are bounded, and long lines are discarded until the next newline.
      if (settled) { partial = ''; return }
      const items = String(chunk).split('\n')
      for (const raw of items.slice(0,-1)) {
        if (!overflow && (partial.length + raw.length) <= 4096) {
          readTunnelLine((partial+raw).trimEnd(), result)
          if (result.host && result.registered) {
            partial = ''
            settleReady(null, 'wss://' + result.host + '/rika-room')
            return
          }
        }
        partial = ''
        overflow = false
      }
      const tail = items[items.length-1]
      if (!overflow && partial.length + tail.length <= 4096) partial += tail
      else { overflow = true; partial = '' }
    })
  }
  attach(child.stdout)
  attach(child.stderr)
  return { ready, exited, gone: () => failed }
}

function checkRoomRoute(url, {origin, signal, timeoutMs, describe=false}) {
  // No room, owner key, invite code or music data, just the relay handshake.
  const WebSocket = require('ws')
  return new Promise(resolve => {
    if (signal.aborted) return resolve(false)
    const ws = new WebSocket(url, {
      origin, handshakeTimeout:timeoutMs, followRedirects:false,
      maxPayload:1024, perMessageDeflate:false,
    })
    let done = false
    const sent = Date.now()
    const finish = (ok) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      ws.terminate()
      resolve(describe ? ok : ok === 'ok')
    }
    let opened = false
    const abort = () => finish('route')
    const timer = setTimeout(() => finish(opened ? 'no_pong' : 'route'), timeoutMs)
    signal.addEventListener('abort', abort, {once:true})
    ws.on('error', (error) => {
      const code = String(error?.code || '')
      if (['ENOTFOUND','EAI_AGAIN','EAI_FAIL'].includes(code)) return finish('dns')
      if (/^(?:ERR_TLS_|CERT_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_CERT|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(code)) return finish('tls')
      finish(opened ? 'no_pong' : 'route')
    })
    ws.once('unexpected-response', (request, response) => {
      const status = response.statusCode
      response.destroy()
      request.destroy()
      finish(status >= 500 ? 'upstream' : 'refused')
    })
    ws.once('close', () => finish(opened ? 'no_pong' : 'route'))
    ws.once('open', () => {
      opened = true
      ws.send(JSON.stringify({type:'ping',sent}), err => { if (err) finish('no_pong') })
    })
    ws.on('message', raw => {
      try {
        const value = JSON.parse(raw)
        if (value.type === 'pong' && value.sent === sent && Number.isFinite(value.serverNow)) finish('ok')
      } catch {}
    })
  })
}

async function verifyRoute(url, {origin, signal, verifyMs, probeRoute}) {
  const now = () => require('node:perf_hooks').performance.now()
  const until = now() + verifyMs
  let reason = 'route'
  for (let attempt=0; !signal.aborted && now()<until; attempt++) {
    try {
      const result = await probeRoute(url, {origin, signal, timeoutMs:Math.max(1,Math.min(5000,until-now())), describe:true})
      if (result === true || result === 'ok') return
      if (['dns','tls','refused','upstream','no_pong'].includes(result)) reason = result
      // A bad local trust chain isn't fixed by rotating the host/transport.
      if (reason === 'tls') break
    } catch {}
    const wait = Math.min(350 * 2 ** Math.min(attempt,2), until-now())
    if (wait > 0) await require('node:timers/promises').setTimeout(wait, undefined, {signal})
  }
  signal.throwIfAborted()
  throw problem(reason, reason !== 'tls')
}

function registerRoomTunnel({
  ipcMain,
  authorize,
  getBinary,
  platform = process.platform,
  expectedSha = PINNED_SHA256,
  startRelay = (options) => require('./rooms-relay.cjs').startRoomsRelay(options),
  launch = spawn,
  tempRoot = os.tmpdir,
  environment = process.env,
  timeoutMs = WAIT_MS,
  verifyMs = VERIFY_MS,
  probeRoute = checkRoomRoute,
  probeLocal = checkRoomRoute,
} = {}) {
  let active = null
  let shuttingDown = false

  const authorized = (event) => {
    try { return authorize(event) === true } catch { return false }
  }

  async function stopHelper(op) {
    let ok = true
    if (op.child && op.watch && !op.watch.gone()) {
      try { op.child.kill() } catch { ok = false }
      let timer
      const stopped = await Promise.race([
        op.watch.exited.then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 1800) }),
      ])
      clearTimeout(timer)
      if (!stopped) ok = false
    }
    return ok
  }

  function cleanup(op) {
    if (op.cleaning) return op.cleaning
    op.cleaning = Promise.resolve().then(async () => {
      // Close the listener first; even a slow helper exit cannot keep proxying it.
      let ok = true
      if (op.relay) {
        try { await op.relay.close() } catch { ok = false }
        op.relay = null
      }
      if (!(await stopHelper(op))) ok = false
      if (op.dir) {
        // Only remove the exact mkdtemp directory created by this operation.
        const rel = path.relative(op.tempBase, op.dir)
        if (rel.startsWith(TEMP_PREFIX) && !rel.includes(path.sep)) {
          try { await fs.promises.rm(op.dir, { recursive:true, force:true, maxRetries:3, retryDelay:70 }) }
          catch { ok = false }
        }
      }
      if (active === op) active = null
      return ok
    })
    return op.cleaning
  }

  async function boot(op, event) {
    const signal = op.controller.signal
    try {
      const binary = getBinary()
      await verifyHelper(binary, expectedSha, signal)
      signal.throwIfAborted()
      op.tempBase = path.resolve(tempRoot())
      op.dir = await fs.promises.mkdtemp(path.join(op.tempBase,TEMP_PREFIX))
      const config = path.join(op.dir,'config.yml')
      await fs.promises.writeFile(config,'{}\n',{flag:'wx',mode:0o600})
      signal.throwIfAborted()
      const createKey = randomBytes(24).toString('hex')
      op.relay = await startRelay({host:'127.0.0.1',port:0,ownerKey:createKey})
      signal.throwIfAborted()
      if (!authorized(event)) throw problem('denied')
      const port = op.relay.port
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw problem('failed')
      const launchHelper = (protocol) => {
        const attempt = new AbortController()
        const abort = () => attempt.abort()
        signal.addEventListener('abort', abort, {once:true})
        try {
          op.child = launch(binary, [
            'tunnel', '--config', config, '--no-autoupdate', '--protocol', protocol,
            '--loglevel', 'info', '--metrics', '127.0.0.1:0',
            '--url', 'http://127.0.0.1:' + port,
          ], {
            shell:false, windowsHide:true, cwd:op.dir, env:childEnvironment(op.dir,environment),
            stdio:['ignore','pipe','pipe'],
          })
          op.watch = monitorChild(op.child, attempt.signal, timeoutMs, () => {
            abort()
            if (op.reply) cleanup(op).catch(() => {})
          })
        } catch (err) {
          signal.removeEventListener('abort', abort)
          throw err
        }
        return {signal:attempt.signal, detach:() => signal.removeEventListener('abort',abort)}
      }
      let origin = 'http://127.0.0.1'
      try { origin = new URL(event.senderFrame.url).origin } catch {}
      if (!(await probeLocal('ws://127.0.0.1:' + port + '/rika-room', {origin, signal, timeoutMs:2000}))) {
        throw problem('loopback')
      }
      let url
      // QUIC can register successfully without forwarding application data.
      // Retry HTTP/2 at most once, before any invitation or room exists.
      for (const protocol of ['quic','http2']) {
        signal.throwIfAborted()
        if (!authorized(event)) throw problem('denied')
        const attempt = launchHelper(protocol)
        try {
          url = await op.watch.ready
          signal.throwIfAborted()
          if (!authorized(event)) throw problem('denied')
          await verifyRoute(url, {origin, signal:attempt.signal, verifyMs, probeRoute})
          signal.throwIfAborted()
          if (!authorized(event)) throw problem('denied')
          if (op.watch.gone()) throw problem('route')
          break
        } catch (err) {
          const fault = op.watch.gone() && !err?.tunnelCode ? problem('route',true) : err
          if (signal.aborted || protocol !== 'quic' || !(fault?.tunnelCode === 'edge' || fault?.retryRoute)) throw fault
          if (!(await stopHelper(op))) throw fault
          op.child = op.watch = null
        } finally {
          attempt.detach()
        }
      }
      op.reply = {ok:true,url,createKey}
      return op.reply
    } catch (err) {
      await cleanup(op)
      return failure(signal.aborted ? 'stopped' : err?.tunnelCode)
    }
  }

  async function stopCurrent() {
    const op = active
    if (!op) return {ok:true}
    op.controller.abort()
    if (!op.reply) await op.inFlight
    return (await cleanup(op)) ? {ok:true} : {ok:false,message:'公网共享未能完全关闭，请退出 RIKA。'}
  }

  ipcMain.handle(START, (event) => {
    if (!authorized(event) || shuttingDown) return failure('denied')
    if (platform !== 'win32') return failure('unavailable')
    if (active) {
      if (active.controller.signal.aborted || active.cleaning) return failure('stopped')
      return active.reply || active.inFlight
    }
    const op = {controller:new AbortController()}
    active = op
    op.inFlight = boot(op,event)
    return op.inFlight
  })
  ipcMain.handle(STOP, (event) => authorized(event) ? stopCurrent() : failure('denied'))

  return {
    stop: stopCurrent,
    shutdown() { shuttingDown = true; return stopCurrent() },
  }
}

module.exports = { registerRoomTunnel, checkRoomRoute, tunnelBinary, PINNED_SHA256 }
