'use strict'

const { BrowserWindow, session, net } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const PORT = 8080
const ORIGIN = 'http://127.0.0.1:' + PORT
const MIGRATE = '/.rika-library-transfer'

// 下面两个函数只在临时的本机空白页中运行。Blob 由 Chromium 跨窗口传递，
// 不把音频或用户配置发给 HTTP 服务，也不打开其它站点的存储。
async function readOldLibrary() {
  const target = 'http://127.0.0.1:8080'
  try {
    if (!(await indexedDB.databases()).some(d => d.name === 'rika-local')) {
      parent.postMessage({ skip: true }, target)
      return
    }
    const rows = await new Promise((resolve, reject) => {
      const req = indexedDB.open('rika-local')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const files = db.transaction('files').objectStore('files').getAll()
        files.onsuccess = () => resolve(files.result)
        files.onerror = () => reject(files.error)
        db.close()
      }
    })
    const prefs = {}
    for (const key of Object.keys(localStorage)) {
      if (/^rika-(?:theme|layout|play-prefs|volume|quality|accent|sidebar-vis|font|fade|lyric-.+|shortcuts-v1|amll-.+|desktop-lyric-cfg|pill-cfg|motion-cover|mini-layout|splash|session|mix|downloads|recent|download-dir)$/.test(key)) {
        prefs[key] = localStorage.getItem(key)
      }
    }
    parent.postMessage({ rows, prefs }, target)
  } catch (err) {
    parent.postMessage({ error: String(err.message) }, target)
  }
}

async function mergeLibraries(ports) {
  function getPage(origin) {
    const frame = document.createElement('iframe')
    const url = origin + '/.rika-library-transfer'
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish({ error: '读取旧曲库超时' }), 30000)
      function finish(data) {
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        frame.remove()
        if (data.error) reject(new Error(data.error))
        else resolve(data)
      }
      function receive(event) {
        if (event.source === frame.contentWindow && event.origin === origin) finish(event.data)
      }
      window.addEventListener('message', receive)
      frame.src = url
      document.body.appendChild(frame)
    })
  }
  function request(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }
  async function equalAudio(a, b) {
    if (a.size !== b.size) return false
    const chunk = 1024 * 1024
    for (let pos = 0; pos < a.size; pos += chunk) {
      const x = new Uint8Array(await a.slice(pos, pos + chunk).arrayBuffer())
      const y = new Uint8Array(await b.slice(pos, pos + chunk).arrayBuffer())
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
    }
    return true
  }
  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) || fallback } catch { return fallback }
  }
  for (const port of ports) {
    const flag = 'rika-imported-port-' + port
    if (localStorage.getItem(flag)) continue
    const old = await getPage('http://127.0.0.1:' + port)
    if (old.skip) continue
    const open = indexedDB.open('rika-local', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'key' })
    const db = await request(open)
    const ids = new Map()
    try {
      const existing = await request(db.transaction('files').objectStore('files').getAll())
      const insert = []
      for (const rec of old.rows) {
        if (!(rec.blob instanceof Blob)) continue
        let match
        for (const other of existing) {
          if (other.name === rec.name && other.blob && await equalAudio(rec.blob, other.blob)) {
            match = other
            break
          }
        }
        if (!match) {
          match = { ...rec, key: crypto.randomUUID() }
          existing.push(match)
          insert.push(match)
        }
        ids.set('local-' + rec.key, String(match.key))
      }
      if (insert.length) await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
        for (const row of insert) tx.objectStore('files').add(row)
      })
    } finally { db.close() }
    function remap(item) {
      if (!item || item.source !== 'local') return item
      const id = ids.get(item.key) || ('missing-' + port + '-' + item.id)
      return { ...item, key: 'local-' + id, id }
    }
    for (const [key, raw] of Object.entries(old.prefs)) {
      if (['rika-recent','rika-mix','rika-downloads'].includes(key)) {
        const current = read(key, [])
        const saved = JSON.parse(raw)
        if (!Array.isArray(current) || !Array.isArray(saved)) continue
        const all = [...current, ...saved.map(remap)].filter(t => t && t.key)
        if (key === 'rika-recent') all.sort((a,b) => (b.playedAt || 0) - (a.playedAt || 0))
        const seen = new Set()
        const merged = all.filter(t => !seen.has(t.key) && seen.add(t.key))
        localStorage.setItem(key, JSON.stringify(key === 'rika-recent' ? merged.slice(0, 200) : merged))
      } else if (key === 'rika-session') {
        const prior = read(key, {})
        const saved = JSON.parse(raw)
        if (saved?.current && (!prior.current || saved.at > prior.at)) {
          saved.current = remap(saved.current)
          saved.queue = (saved.queue || []).map(remap)
          localStorage.setItem(key, JSON.stringify(saved))
        }
      } else if (localStorage.getItem(key) === null) localStorage.setItem(key, raw)
    }
    localStorage.setItem(flag, '1')
  }
}

// 固定三个窗口的来源。端口占用时只替换后端路由，地址栏和站点存储保持不变。
async function useDesktopOrigin(backend, dataDir) {
  const protocol = session.defaultSession.protocol
  const directory = path.join(dataDir, 'IndexedDB')
  const oldPorts = fs.existsSync(directory) ? fs.readdirSync(directory)
    .map(name => /^http_127\.0\.0\.1_(\d+)\.indexeddb\.leveldb$/.exec(name))
    .filter(Boolean).map(m => Number(m[1])).filter(p => p !== PORT && p > 0 && p <= 65535) : []
  if (!oldPorts.length && backend === PORT) return PORT
  let migrating = oldPorts.length > 0
  protocol.handle('http', req => {
    const url = new URL(req.url)
    if (migrating && url.hostname === '127.0.0.1' && url.pathname === MIGRATE &&
        (url.origin === ORIGIN || oldPorts.includes(Number(url.port)))) {
      const script = url.origin === ORIGIN ? '' : '<script>(' + readOldLibrary.toString() + ')()</script>'
      return new Response('<!doctype html><body>' + script, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
    }
    if (url.origin !== ORIGIN) return net.fetch(req, { bypassCustomProtocolHandlers: true })
    url.port = String(backend)
    return net.fetch(url.href, {
      method: req.method, headers: req.headers, body: req.body, duplex: 'half',
      bypassCustomProtocolHandlers: true
    })
  })
  if (migrating) {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    try {
      await win.loadURL(ORIGIN + MIGRATE)
      await win.webContents.executeJavaScript('(' + mergeLibraries.toString() + ')(' + JSON.stringify(oldPorts) + ')')
    } catch (err) {
      console.warn('[rika] 旧曲库合并未完成，保留原库，下次启动重试', err.message)
    } finally {
      migrating = false
      win.destroy()
      if (backend === PORT) protocol.unhandle('http')
    }
  }
  return PORT
}

module.exports = { useDesktopOrigin }