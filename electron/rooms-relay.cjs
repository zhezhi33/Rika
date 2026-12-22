'use strict'

// Experimental metadata-only relay, independent of the RIKA music/credential server.
const http = require('node:http')
const net = require('node:net')
const { randomBytes, timingSafeEqual } = require('node:crypto')
const WebSocket = require('ws')

const ROOM_PATH = '/rika-room'
const MAX_CONNECTIONS = 64
const MAX_ROOMS = 32
const MAX_QUEUE = 100
const MAX_MESSAGE = 64 * 1024
const MAX_BUFFERED = 256 * 1024
const MAX_SECONDS = 24 * 60 * 60
const ROOM_GRACE_MS = 45_000
const START_DELAY_MS = 1_200
const CODE = /^[0-9a-f]{24}$/i
const OWNER_KEY = /^[0-9a-f]{48}$/
const ONLINE_ID = { netease: /^[0-9]{1,20}$/, qq: /^(?:[0-9]{1,20}|[a-z0-9]{8,32})$/i }
const QQ_MID = /^[a-z0-9]{8,32}$/i
const META_KEYS = new Set(['source', 'id', 'mid', 'name', 'artist', 'album', 'dur'])
const FILTER_TEXT = /[\u0000-\u001f\u007f]|(?:https?|wss?|ftp):\/\/|\b(?:file|data|blob|javascript):|(?:^|\s)[a-z]:[\\/]|\\\\/i
const REQUEST_KEYS = {
  ping: ['type', 'sent'],
  create: ['type', 'createKey'],
  join: ['type', 'code'],
  leave: ['type'],
  select: ['type', 'queue', 'index'],
  skip: ['type', 'delta'],
  play: ['type', 'playing'],
  seek: ['type', 'position'],
  ended: ['type', 'seq'],
}
const ERRORS = {
  invalid_message: '请求格式不正确',
  already_joined: '已在房间里，请先退出当前房间',
  not_joined: '请先创建或加入房间',
  owner_required: '只有创建者的 RIKA 可以开启这个临时房间。' ,
  room_not_found: '没有找到这个房间，或房间已过期',
  room_full: '房间已有两人',
  invalid_queue: '只能分享网易云音乐或 QQ 音乐的在线歌曲',
  invalid_action: '这个播放操作无效',
  capacity: '实验中继暂时已满',
  rate_limited: '操作太快，请稍等片刻',
}

const record = (obj) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
const owns = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const finite = (n) => typeof n === 'number' && Number.isFinite(n)
const loopbackOrigin = (origin) => {
  // Non-browser clients do not send Origin. Browser clients must be a local RIKA
  // renderer, not an arbitrary page making a cross-site WebSocket connection.
  if (origin === undefined) return true
  try {
    const u = new URL(origin)
    return origin === u.origin && (u.protocol === 'http:' || u.protocol === 'https:') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  } catch { return false }
}

function cleanTrack(t) {
  if (!record(t) || Object.keys(t).some((k) => !META_KEYS.has(k)) || (typeof t.source !== 'string' || !owns(ONLINE_ID, t.source))) return null
  const id = typeof t.id === 'string' ? t.id : Number.isSafeInteger(t.id) && t.id > 0 ? String(t.id) : ''
  if (!ONLINE_ID[t.source].test(id)) return null
  if (owns(t, 'mid') && (typeof t.mid !== 'string' ||
      (t.mid !== '' && (t.source !== 'qq' || !QQ_MID.test(t.mid))))) return null
  if (typeof t.name !== 'string' || !t.name.trim()) return null
  const out = { source: t.source, id, name: t.name.trim() }
  if (t.mid) out.mid = t.mid
  for (const key of ['name', 'artist', 'album']) {
    if (!owns(t, key)) continue
    const s = t[key]
    if (typeof s !== 'string' || s.length > 180 || FILTER_TEXT.test(s)) return null
    if (key !== 'name' && s.trim()) out[key] = s.trim()
  }
  if (owns(t, 'dur')) {
    if (!finite(t.dur) || t.dur < 0 || t.dur > MAX_SECONDS) return null
    if (t.dur) out.dur = t.dur
  }
  return out
}

const duration = (s) => s.queue[s.index]?.dur || MAX_SECONDS
const positionAt = (s, now) => Math.max(0, Math.min(duration(s),
  s.position + (s.playing ? Math.max(0, now - s.at) / 1000 : 0)))

function rejectUpgrade(socket, status, label) {
  socket.end('HTTP/1.1 ' + status + ' ' + label + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
}

async function startRoomsRelay({ host = '127.0.0.1', port = 0, ownerKey } = {}) {
  if (typeof host !== 'string' || (!net.isIP(host) && host !== 'localhost')) throw new TypeError('Relay host must be an IP or localhost')
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid relay port')

  const temporary = ownerKey !== undefined
  if (temporary && (host !== '127.0.0.1' || typeof ownerKey !== 'string' || !OWNER_KEY.test(ownerKey))) {
    throw new TypeError('Temporary public relay must use an owner key and bind only to IPv4 loopback')
  }
  const expectedOwner = temporary ? Buffer.from(ownerKey, 'hex') : null
  const maxConnections = temporary ? 16 : MAX_CONNECTIONS
  const rooms = new Map()
  const peers = new Map()
  const server = http.createServer({ headersTimeout: 8_000, requestTimeout: 12_000, keepAliveTimeout: 5_000 }, (_req, res) => {
    res.writeHead(404, { 'Content-Length': 0, Connection: 'close' })
    res.end()
  })
  server.maxConnections = maxConnections + 8
  const wss = new WebSocket.Server({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false })

  const send = (peer, msg) => {
    if (peer.ws.readyState !== WebSocket.OPEN) return
    if (peer.ws.bufferedAmount > MAX_BUFFERED) { peer.ws.terminate(); return }
    peer.ws.send(JSON.stringify(msg), (err) => { if (err) peer.ws.terminate() })
  }
  const fail = (p, code) => send(p, { type: 'error', code, message: ERRORS[code] })
  const snapshot = (r) => ({ type: 'state', state: r.state, members: r.members.size, serverNow: Date.now() })
  const broadcast = (r, except) => {
    const msg = snapshot(r)
    for (const p of r.members) if (p !== except) send(p, msg)
  }
  const prune = (now) => {
    for (const [code, room] of rooms) if (room.emptyAt !== null && now - room.emptyAt >= ROOM_GRACE_MS) rooms.delete(code)
  }
  const leave = (peer) => {
    const r = peer.room
    if (!r) return
    peer.room = null
    if (temporary && peer.ws.readyState === WebSocket.OPEN) {
      clearTimeout(peer.idle)
      peer.idle = setTimeout(() => { if (!peer.room) peer.ws.terminate() }, 18_000)
    }
    r.members.delete(peer)
    if (r.members.size > 0) broadcast(r)
    else r.emptyAt = Date.now()
  }
  const join = (peer, message, now) => {
    if (peer.room) return fail(peer, 'already_joined')
    prune(now)
    let room
    if (message.type === 'create') {
      if (temporary) {
        const key = message.createKey
        if (typeof key !== 'string' || !OWNER_KEY.test(key) || !timingSafeEqual(expectedOwner, Buffer.from(key, 'hex'))) return fail(peer, 'owner_required')
      } else if (owns(message, 'createKey')) return fail(peer, 'invalid_message')
      if (rooms.size >= (temporary ? 1 : MAX_ROOMS)) return fail(peer, 'capacity')
      let code
      do { code = randomBytes(12).toString('hex') } while (rooms.has(code))
      room = { code, members: new Set(), emptyAt: null, state: { seq: 0, queue: [], index: -1, playing: false, position: 0, at: now } }
      rooms.set(code, room)
    } else {
      if (typeof message.code !== 'string' || !CODE.test(message.code)) return fail(peer, 'room_not_found')
      room = rooms.get(message.code.toLowerCase())
      if (!room) return fail(peer, 'room_not_found')
      if (room.members.size === 2) return fail(peer, 'room_full')
    }
    peer.room = room
    clearTimeout(peer.idle)
    room.members.add(peer)
    room.emptyAt = null
    send(peer, { ...snapshot(room), type: 'joined', code: room.code, memberId: peer.id })
    broadcast(room, peer)
  }
  const action = (peer, message, now) => {
    const room = peer.room
    if (!room) return fail(peer, 'not_joined')
    const s = room.state
    let next
    switch (message.type) {
      case 'select': {
        if (!Array.isArray(message.queue) || !message.queue.length || message.queue.length > MAX_QUEUE)
          return fail(peer, 'invalid_queue')
        const queue = message.queue.map(cleanTrack)
        if (queue.some((t) => !t)) return fail(peer, 'invalid_queue')
        if (!Number.isInteger(message.index) || message.index < 0 || message.index >= queue.length)
          return fail(peer, 'invalid_action')
        next = { queue, index: message.index, playing: true, position: 0, at: now + START_DELAY_MS }
        break
      }
      case 'skip': {
        if (message.delta !== -1 && message.delta !== 1) return fail(peer, 'invalid_action')
        if (s.index < 0) return fail(peer, 'invalid_action')
        const index = s.index + message.delta
        if (index < 0 || index >= s.queue.length) return send(peer, snapshot(room))
        next = { index, playing: true, position: 0, at: now + START_DELAY_MS }
        break
      }
      case 'play':
        if (s.index < 0 || typeof message.playing !== 'boolean') return fail(peer, 'invalid_action')
        if (s.playing === message.playing) return send(peer, snapshot(room))
        next = { playing: message.playing, position: positionAt(s, now), at: now + (message.playing ? START_DELAY_MS : 0) }
        if (message.playing && next.position >= duration(s)) next.position = 0
        break
      case 'seek':
        if (s.index < 0 || !finite(message.position) || message.position < 0 || message.position > MAX_SECONDS)
          return fail(peer, 'invalid_action')
        next = { position: Math.min(duration(s), message.position), at: now + START_DELAY_MS }
        break
      case 'ended': {
        if (!Number.isSafeInteger(message.seq) || message.seq < 0) return fail(peer, 'invalid_action')
        if (message.seq !== s.seq || !s.playing || s.index < 0 || now < s.at)
          return send(peer, snapshot(room))
        const pos = positionAt(s, now)
        const dur = s.queue[s.index].dur
        if (dur && pos + 3 < dur) return send(peer, snapshot(room))
        next = s.index + 1 < s.queue.length
          ? { index: s.index + 1, playing: true, position: 0, at: now + START_DELAY_MS }
          : { playing: false, position: dur || pos, at: now }
        break
      }
      default: return fail(peer, 'invalid_message')
    }
    room.state = { ...s, ...next, seq: s.seq + 1 }
    broadcast(room)
  }
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== ROOM_PATH) return rejectUpgrade(socket, 404, 'Not Found')
    if (!loopbackOrigin(req.headers.origin)) return rejectUpgrade(socket, 403, 'Forbidden')
    if (peers.size >= maxConnections) return rejectUpgrade(socket, 503, 'Service Unavailable')
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws))
  })
  wss.on('connection', (ws) => {
    const peer = { ws, id: randomBytes(12).toString('hex'), room: null, alive: true, tokens: 24, refilled: Date.now(), strikes: 0, idle: null }
    if (temporary) peer.idle = setTimeout(() => { if (!peer.room) ws.terminate() }, 18_000)
    peers.set(ws, peer)
    ws.on('pong', () => { peer.alive = true })
    ws.on('error', () => { ws.terminate() })
    ws.on('close', () => { clearTimeout(peer.idle); peers.delete(ws); leave(peer) })
    ws.on('message', (raw, binary) => {
      const now = Date.now()
      peer.tokens = Math.min(24, peer.tokens + Math.max(0, now - peer.refilled) * 0.008)
      peer.refilled = now
      if (peer.tokens < 1) {
        if (++peer.strikes > 16) { ws.terminate(); return }
        return fail(peer, 'rate_limited')
      }
      peer.tokens -= 1
      peer.strikes = 0
      // ws 7 emits strings for text and Buffer for binary; ws 8 also supplies isBinary.
      if (binary === true || (binary === undefined && typeof raw !== 'string')) return fail(peer, 'invalid_message')
      let msg
      try { msg = JSON.parse(raw.toString()) } catch { return fail(peer, 'invalid_message') }
      if (!record(msg) || typeof msg.type !== 'string' || !owns(REQUEST_KEYS, msg.type) ||
        Object.keys(msg).some((key) => !REQUEST_KEYS[msg.type].includes(key)))
        return fail(peer, 'invalid_message')
      if (msg.type === 'ping') {
        if (!finite(msg.sent)) return fail(peer, 'invalid_message')
        return send(peer, { type: 'pong', sent: msg.sent, serverNow: now })
      }
      if (msg.type === 'create' || msg.type === 'join') return join(peer, msg, now)
      if (msg.type === 'leave') {
        leave(peer)
        return send(peer, { type: 'left' })
      }
      action(peer, msg, now)
    })
  })

  await new Promise((resolve, reject) => {
    const onError = (err) => { server.off('listening', onListen); reject(err) }
    const onListen = () => { server.off('error', onError); resolve() }
    server.once('error', onError)
    server.once('listening', onListen)
    server.listen(port, host)
  })

  let heartbeatTicks = 0
  const interval = setInterval(() => {
    prune(Date.now())
    if (++heartbeatTicks % 4 !== 0) return
    for (const [ws, peer] of peers) {
      if (!peer.alive) { ws.terminate(); continue }
      if (ws.readyState === WebSocket.OPEN) {
        peer.alive = false
        ws.ping()
      }
    }
  }, 5_000)
  interval.unref()
  let closing
  const close = () => (closing ||= new Promise((resolve) => {
    clearInterval(interval)
    rooms.clear()
    for (const ws of peers.keys()) ws.terminate()
    wss.close()
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  return { server, port: server.address().port, close }
}

module.exports = { startRoomsRelay }

if (require.main === module) {
  const opts = { host: '127.0.0.1', port: 8787 }
  try {
    const rest = process.argv.slice(2)
    while (rest.length) {
      const name = rest.shift()
      if (name === '--help') {
        console.log('Usage: node electron/rooms-relay.cjs [--host 127.0.0.1] [--port 8787]')
        process.exit(0)
      }
      if (!['--host', '--port'].includes(name) || !rest.length) throw Error('Unknown/missing option ' + name)
      const value = rest.shift()
      opts[name.slice(2)] = name === '--port' ? Number(value) : value
    }
    startRoomsRelay(opts).then(({ port, close }) => {
      console.log('RIKA experimental rooms relay: ws://' + (net.isIPv6(opts.host) ? '[' + opts.host + ']' : opts.host) + ':' + port + ROOM_PATH)
      if (!['127.0.0.1', '::1', 'localhost'].includes(opts.host)) {
        console.warn('Opt-in network listener: WS is plaintext. For Internet use, place behind a trusted TLS reverse proxy.')
      }
      const stop = () => { close().then(() => { process.exitCode = 0 }) }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    }).catch((err) => { console.error(err.message); process.exitCode = 1 })
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
