'use strict'

const fs = require('node:fs')
const fsp = fs.promises
const path = require('node:path')
const http = require('node:http')
const { randomBytes, createHash } = require('node:crypto')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const GB = 1024 ** 3
const VERSION = 1
const DEFAULT_LIMIT = 3
const STORE = 'rika-playback-v1'
const MARKER = '.rika-playback-owner'
const OWNER = /^[0-9a-f]{32}$/
const HASH = /^[0-9a-f]{64}$/
const META = /^([0-9a-f]{64})\.json$/
const MAX_ROOTS = 16
const MAX_FILES = 12000
const MAX_ENTRY = 256 * 1024 ** 2
const audioType = value => typeof value === 'string' &&
  /^(?:audio\/[a-z0-9.+-]{1,40}|application\/octet-stream)$/i.test(value) ? value.toLowerCase() : ''
const safeLimit = value => Number.isInteger(value) && value >= 1 && value <= 20
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const readSmall = async (file, max) => {
  const st = await fsp.lstat(file)
  if (!st.isFile() || st.isSymbolicLink() || st.size > max) throw new Error('文件无效')
  return fsp.readFile(file, 'utf8')
}
const get = file => fsp.lstat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e })

function cacheDirectory(selected) {
  const dir = path.resolve(selected)
  if (path.basename(dir).toLowerCase() === 'cache' &&
      path.basename(path.dirname(dir)).toLowerCase() === 'rika') return dir
  if (path.basename(dir).toLowerCase() === 'rika') return path.join(dir, 'cache')
  return path.join(dir, 'RIKA', 'cache')
}

async function ownedDir(record) {
  if (!record || !OWNER.test(record.owner) || typeof record.directory !== 'string' ||
      !path.isAbsolute(record.directory) || path.basename(record.directory).toLowerCase() !== 'cache') return null
  const dir = path.join(record.directory, STORE)
  try {
    const st = await fsp.lstat(dir)
    if (!st.isDirectory() || st.isSymbolicLink()) return null
    // Resolve the complete chain, including junctions in a user-picked ancestor.
    if (!samePath(path.resolve(await fsp.realpath(dir)), path.resolve(dir))) return null
    return await readSmall(path.join(dir, MARKER), 33) === record.owner + '\n' ? dir : null
  } catch { return null }
}

function audioRange(raw, size) {
  if (raw == null) return null
  const m = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(raw)
  if (!m || (!m[1] && !m[2])) return false
  let start, end
  if (!m[1]) {
    const suffix = Number(m[2])
    if (!(suffix > 0)) return false
    start = Math.max(0, size - suffix); end = size - 1
  } else {
    start = Number(m[1]); end = m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
    if (start >= size || end < start) return false
  }
  return { start, end }
}

function openMedia(port, target, signal) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port,
      path: '/media?u=' + encodeURIComponent(target), signal }, resolve)
    req.once('error', reject)
    req.setTimeout(30000, () => req.destroy(new Error('缓存连接超时')))
  })
}

function createPlaybackCache({ dataDir, mediaTarget, fetchMedia = openMedia, byteUnit = GB }) {
  const file = path.join(dataDir, 'playback-cache.json')
  const defaultDirectory = path.join(dataDir, 'cache')
  let directory = defaultDirectory
  let limitGb = DEFAULT_LIMIT
  let roots = []
  let clock = 0
  let bytes = 0
  let epoch = 0
  let closed = false
  let serial = Promise.resolve()
  let active = null
  let task = null
  let busyChoice = false
  const entries = new Map()
  const tokens = new Map()
  const readers = new Map()
  const deferred = new Set()
  const queue = []
  const maxBytes = () => limitGb * byteUnit
  const status = () => ({ ok: true, directory, limitGb, bytes, count: entries.size, pendingCount:deferred.size })
  const error = (message, extra = {}) => ({ ...status(), ok: false, error: message, ...extra })
  const modify = callback => {
    const result = serial.then(callback)
    serial = result.catch(() => {})
    return result
  }
  const remove = async file => {
    try {
      const st = await get(file)
      if (!st) return true
      if (st.isFile() && !st.isSymbolicLink()) { await fsp.unlink(file); return true }
    } catch {}
    return false
  }

  async function persist(nextLimit, nextDir, nextRoots) {
    const temp = file + '.tmp'
    await fsp.writeFile(temp, JSON.stringify({ version:VERSION, limitGb:nextLimit,
      directory:nextDir, roots:nextRoots }) + '\n', { flag:'wx' })
    try { await fsp.rename(temp, file) }
    finally { await remove(temp) }
  }

  async function acquire(next) {
    const prior = roots.find(record => samePath(record.directory, next))
    if (prior && await ownedDir(prior)) return prior
    if (!prior && roots.length >= MAX_ROOTS) throw new Error('已达可管理的缓存文件夹上限')
    await fsp.mkdir(next, { recursive: true })
    const resolved = path.resolve(await fsp.realpath(next))
    if (!samePath(resolved, next)) throw new Error('请选择非链接的本地文件夹')
    const store = path.join(next, STORE)
    const owner = randomBytes(16).toString('hex')
    // A pre-existing store without our saved ownership is never adopted.
    await fsp.mkdir(store)
    try { await fsp.writeFile(path.join(store, MARKER), owner + '\n', {flag:'wx'}) }
    catch (err) { await fsp.rmdir(store).catch(() => {}); throw err }
    return { directory: next, owner }
  }

  async function forget(entry) {
    if (readers.get(entry.key)) { deferred.add(entry.key); return false }
    deferred.delete(entry.key)
    const dir = await ownedDir(entry.root)
    if (!dir || !await remove(path.join(dir, entry.key + '.audio'))) return false
    await remove(path.join(dir, entry.key + '.json'))
    if (entries.delete(entry.key)) bytes -= entry.size
    return true
  }

  async function trim(reserve = 0) {
    let willRelease = 0, willRemove = 0
    for (const entry of entries.values()) {
      if (bytes - willRelease + reserve <= maxBytes() && entries.size - willRemove <= (reserve ? MAX_FILES - 1 : MAX_FILES))
        return !reserve || willRelease === 0
      if (reserve && readers.get(entry.key)) return false
      if (await forget(entry)) continue
      if (deferred.has(entry.key)) {
        if (reserve) return false
        willRelease += entry.size; willRemove++
      } else if (reserve) return false
    }
    return bytes - willRelease + reserve <= maxBytes() && entries.size - willRemove <= (reserve ? MAX_FILES - 1 : MAX_FILES)
  }

  async function scan(root, output) {
    const dir = await ownedDir(root)
    if (!dir) return
    for await (const item of await fsp.opendir(dir)) {
      if (!item.isFile() || item.isSymbolicLink()) continue
      const name = item.name
      if (/^[a-f0-9]{64}\.(?:audio|json)\.part$/.test(name)) { await remove(path.join(dir, name)); continue }
      const m = META.exec(name)
      if (!m) continue
      const key = m[1]
      try {
        const meta = JSON.parse(await readSmall(path.join(dir, name), 2048))
        const stat = await fsp.lstat(path.join(dir, key + '.audio'))
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== meta.size ||
          !(meta.size > 0 && meta.size <= MAX_ENTRY) || !audioType(meta.type) ||
          !Number.isSafeInteger(meta.order) || meta.order <= 0) continue
        output.push({ key, root, size:meta.size, type:meta.type, order:meta.order })
      } catch {}
    }
    // A crash can leave a renamed audio file before its metadata commit.
    for await (const item of await fsp.opendir(dir)) {
      if (!item.isFile() || item.isSymbolicLink() || !/^[a-f0-9]{64}\.audio$/.test(item.name)) continue
      if (!await get(path.join(dir, item.name.slice(0, -6) + '.json'))) await remove(path.join(dir, item.name))
    }
  }

  const ready = modify(async () => {
    await remove(file + '.tmp')
    try {
      const p = JSON.parse(await readSmall(file, 65000))
      if (p.version === VERSION) {
        if (safeLimit(p.limitGb)) limitGb = p.limitGb
        roots = (Array.isArray(p.roots) ? p.roots : []).slice(0,MAX_ROOTS)
          .filter(v => typeof v?.directory === 'string' && OWNER.test(v?.owner ?? '') && path.isAbsolute(v.directory) &&
            path.basename(v.directory).toLowerCase() === 'cache')
        if (typeof p.directory === 'string' && roots.some(r => samePath(r.directory, p.directory))) directory = p.directory
      }
    } catch {}
    const found = []
    for (const root of roots) await scan(root, found).catch(() => {})
    found.sort((a,b) => a.order - b.order || a.key.localeCompare(b.key))
    for (const entry of found) {
      if (entries.has(entry.key)) continue
      entries.set(entry.key, entry)
      bytes += entry.size
      clock = Math.max(clock, entry.order)
    }
    await trim()
  }).catch(() => {})

  function validated(input) {
    if (!input || !['netease','qq'].includes(input.source) ||
      !/^[a-z0-9_-]{1,32}$/i.test(input.id || '') || !/^[a-z0-9_-]{1,64}$/i.test(input.account || '') ||
      !/^[a-z0-9:_-]{1,90}$/i.test(input.rendition || '') ||
      typeof input.url !== 'string' || input.url.length > 4096) return null
    try {
      const target = mediaTarget(input.url)
      if (!target || target.username || target.password || target.port) return null
      const key = createHash('sha256').update(JSON.stringify([input.source,input.id,input.account,input.rendition])).digest('hex')
      return { key, url:target.href }
    } catch { return null }
  }

  async function setLimit(value) {
    if (!safeLimit(value)) return error('缓存大小须为 1–20 GB 的整数')
    return modify(async () => {
      try {
        await persist(value,directory,roots)
        limitGb = value
        if (bytes + (active?.size || 0) > maxBytes()) { ++epoch; queue.length = 0; active?.controller.abort() }
        return await trim() ? status() : {...status(), warning:'上限已保存，但有文件暂时无法移除'}
      } catch { return error('无法保存缓存设置') }
    })
  }

  async function choose(picker) {
    if (busyChoice) return {...await settings(), ok:false, canceled:true}
    busyChoice = true
    try {
      const selected = await picker()
      if (!selected) return {...await settings(), ok:false, canceled:true}
      return await modify(async () => {
        try {
          const next = cacheDirectory(selected)
          if (samePath(directory, next)) return status()
          const root = await acquire(next)
          const nextRoots = [...roots.filter(r => !samePath(r.directory, next)), root]
          await persist(limitGb,next,nextRoots)
          roots = nextRoots; directory = next
          ++epoch; queue.length = 0; active?.controller.abort()
          return {...status(), retainedCount:[...entries.values()].filter(entry => entry.root !== root).length}
        } catch { return error('无法使用所选目录，未改动原缓存位置') }
      })
    } catch { return error('无法打开缓存目录选择器') }
    finally { busyChoice = false }
  }

  async function settings() { await ready; return status() }

  async function remember(input, port) {
    await ready
    const job = validated(input)
    if (closed || !job || entries.has(job.key) || active?.key === job.key || queue.some(v => v.key === job.key)) return
    // Only one small bounded stream at a time; fast skips don't accumulate unbounded work.
    if (queue.length >= 3) queue.shift()
    queue.push({ ...job, port, epoch })
    service()
  }

  function service() {
    if (active || closed || !queue.length) return
    const job = queue.shift()
    const controller = new AbortController()
    active = { ...job, controller, size: 0 }
    task = storeTrack(active).catch(() => {}).finally(() => { active = null; task = null; service() })
  }

  async function storeTrack(job) {
    if (entries.has(job.key) || job.epoch !== epoch) return
    const { signal } = job.controller
    const timeout = setTimeout(() => job.controller.abort(), 180000)
    timeout.unref?.()
    let upstream, stage, metadata
    try {
      upstream = await fetchMedia(job.port, job.url, signal)
      const size = Number(upstream.headers['content-length'])
      const type = audioType(upstream.headers['content-type'])
      const encoding = upstream.headers['content-encoding']
      if (upstream.statusCode !== 200 || !type || (encoding && encoding !== 'identity') ||
          !Number.isSafeInteger(size) || size <= 0 || size > MAX_ENTRY || size > maxBytes()) return
      job.size = size
      let root, dir
      await modify(async () => {
        if (job.epoch !== epoch || signal.aborted || entries.has(job.key)) return
        root = roots.find(record => samePath(record.directory,directory))
        if (!root || !await ownedDir(root)) {
          root = await acquire(directory)
          const nextRoots = [...roots.filter(r => !samePath(r.directory,directory)), root]
          await persist(limitGb,directory,nextRoots)
          roots = nextRoots
        }
        if (await trim(size)) dir = await ownedDir(root)
      })
      if (!dir || signal.aborted || job.epoch !== epoch) return
      stage = path.join(dir, job.key + '.audio.part')
      metadata = path.join(dir, job.key + '.json.part')
      let written = 0
      const count = new Transform({ transform(chunk,_encoding,callback) {
        written += chunk.length
        callback(written > size ? new Error('缓存长度超限') : null, chunk)
      } })
      await pipeline(upstream,count,fs.createWriteStream(stage,{ flags:'wx' }),{ signal })
      if (written !== size) return
      await modify(async () => {
        if (signal.aborted || job.epoch !== epoch || await ownedDir(root) !== dir || bytes + size > maxBytes()) return
        const order = Math.max(Date.now(), clock + 1)
        await fsp.writeFile(metadata, JSON.stringify({ size,type,order })+'\n',{ flag:'wx' })
        const payload = path.join(dir, job.key + '.audio')
        const index = path.join(dir, job.key + '.json')
        if (await get(payload) || await get(index)) return
        await fsp.rename(stage,payload)
        try { await fsp.rename(metadata,index) }
        catch (err) { await remove(payload); throw err }
        clock = order
        entries.set(job.key,{ key:job.key,root,size,type,order })
        bytes += size
      })
    } finally {
      clearTimeout(timeout)
      upstream?.destroy()
      if (stage) await remove(stage)
      if (metadata) await remove(metadata)
    }
  }

  async function clear() {
    await ready
    ++epoch; queue.length = 0; active?.controller.abort()
    await task
    return modify(async () => {
      let all = true
      for (const root of roots) {
        const dir = await ownedDir(root)
        if (!dir) { all = false; continue }
        try {
          for await (const item of await fsp.opendir(dir)) {
            if (!item.isFile() || item.isSymbolicLink() || !/^[a-f0-9]{64}\.(?:audio|json)(?:\.part)?$/.test(item.name)) continue
            const key = item.name.slice(0,64)
            if (readers.get(key)) { deferred.add(key); continue }
            if (!await remove(path.join(dir,item.name))) all = false
          }
          for (const entry of entries.values()) {
            if (entry.root === root && !await get(path.join(dir,entry.key+'.audio'))) {
              entries.delete(entry.key); bytes -= entry.size
            }
          }
        } catch { all = false }
      }
      return all ? status() : error('部分缓存文件暂时无法移除')
    })
  }

  async function source(input) {
    await ready
    const item = validated(input)
    if (!item || !entries.has(item.key) || deferred.has(item.key)) return null
    const token = randomBytes(24).toString('hex')
    tokens.set(token, { ...item, expires:Date.now()+60*60*1000 })
    while (tokens.size > 256) tokens.delete(tokens.keys().next().value)
    return '/playback-cache/' + token
  }

  async function serve(req,res) {
    const token = /^\/playback-cache\/([a-f0-9]{48})$/.exec(req.url)?.[1]
    const granted = token && tokens.get(token)
    const finish = status => { res.writeHead(status,{'cache-control':'no-store'}); res.end() }
    if (!['GET','HEAD'].includes(req.method) || !granted || granted.expires < Date.now()) return finish(404)
    const entry = !deferred.has(granted.key) && entries.get(granted.key)
    if (entry) readers.set(entry.key,(readers.get(entry.key) || 0) + 1)
    let handle
    try {
      const dir = entry && await ownedDir(entry.root)
      const file = dir && path.join(dir,entry.key+'.audio')
      if (file) {
        try {
          const before = await fsp.lstat(file)
          if (before.isFile() && !before.isSymbolicLink() && before.size === entry.size && before.nlink === 1) handle = await fsp.open(file, 'r')
        } catch {}
      }
      if (!handle) {
        res.writeHead(307,{'location':'/media?u='+encodeURIComponent(granted.url),'cache-control':'no-store'})
        return res.end()
      }
      const range = req.headers['if-range'] ? null : audioRange(req.headers.range,entry.size)
      const headers = { 'content-type':entry.type, 'cache-control':'no-store', 'accept-ranges':'bytes' }
      if (range === false) {
        res.writeHead(416, { ...headers, 'content-range':'bytes */'+entry.size })
        return res.end()
      }
      const length = range ? range.end - range.start + 1 : entry.size
      res.writeHead(range ? 206 : 200, { ...headers, 'content-length':length,
        ...(range ? {'content-range':'bytes '+range.start+'-'+range.end+'/'+entry.size} : {}) })
      if (req.method === 'HEAD') return res.end()
      await pipeline(handle.createReadStream(range || undefined),res)
    } finally {
      if (handle) await handle.close().catch(() => {})
      if (entry && readers.get(entry.key) <= 1) {
        readers.delete(entry.key)
        if (deferred.has(entry.key)) await modify(() => forget(entry))
      } else if (entry) readers.set(entry.key,readers.get(entry.key)-1)
    }
  }

  async function close() { closed = true; ++epoch; queue.length = 0; active?.controller.abort(); await task; await serial }
  return {settings,setLimit,choose,clear,remember,source,serve,close}
}

function registerPlaybackCacheIpc({ ipcMain, authorize, getCache, getPort, pickDirectory }) {
  const channel = 'rika-playback-cache:'
  const allowed = event => authorize(event) && getCache()
  ipcMain.handle(channel + 'settings', event => allowed(event) ? getCache().settings() : {ok:false})
  ipcMain.handle(channel + 'limit', (event, value) => allowed(event) ? getCache().setLimit(value) : {ok:false})
  ipcMain.handle(channel + 'clear', event => allowed(event) ? getCache().clear() : {ok:false})
  ipcMain.handle(channel + 'choose', event => allowed(event) ? getCache().choose(pickDirectory) : {ok:false})
  ipcMain.handle(channel + 'source', (event, input) => allowed(event) ? getCache().source(input) : null)
  ipcMain.on(channel + 'played', (event, input) => {
    if (allowed(event)) void getCache().remember(input,getPort()).catch(() => {})
  })
}

module.exports = { createPlaybackCache, registerPlaybackCacheIpc, audioRange, cacheDirectory, STORE, MARKER }
