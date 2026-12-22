'use strict'
const os = require('node:os')
const START = 'rika-rooms:start-lan'
const STOP = 'rika-rooms:stop-lan'

function privateV4(ip) {
  if (typeof ip !== 'string' || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return false
  const p = ip.split('.').map(Number)
  if (p.some((n,i) => n > 255 || String(n) !== ip.split('.')[i])) return false
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
}
function preferredLan(interfaces) {
  const candidates = []
  for (const [name, list] of Object.entries(interfaces || {})) {
    // Ignore virtual adapters: a different PC generally cannot route over them.
    if (/virtual|vEthernet|VMware|Hyper-V|VirtualBox|Docker|WSL|VPN|TAP|TUN|ZeroTier|Tailscale|Loopback|Bluetooth|Npcap/i.test(name)) continue
    const score = /Wi-?Fi|WLAN|无线/i.test(name) ? 3 : /Ethernet|以太网/i.test(name) ? 2 : 1
    for (const inf of list || []) {
      if (!inf.internal && (inf.family === 'IPv4' || inf.family === 4) && privateV4(inf.address)) {
        candidates.push({ip:inf.address,score})
      }
    }
  }
  return candidates.sort((a,b) => b.score-a.score || a.ip.localeCompare(b.ip))[0]?.ip || '127.0.0.1'
}

function registerRoomLan({ ipcMain, authorize, networkInterfaces = os.networkInterfaces, startRelay }) {
  // Deliberately do not import/start the relay unless a trusted main-window user chooses Create.
  const load = startRelay || ((options) => require('./rooms-relay.cjs').startRoomsRelay(options))
  let operation = Promise.resolve()
  let active = null
  let shutting = false
  function serialize(run) {
    const pending = operation.then(run, run)
    operation = pending.catch(() => {})
    return pending
  }
  async function closeCurrent() {
    if (!active) return
    const item = active
    active = null
    await item.relay.close()
  }
  const denied = () => ({ok:false,message:'只能在 RIKA 主窗口操作房间。'})
  ipcMain.handle(START, (event) => {
    if (!authorize(event) || shutting) return denied()
    return serialize(async () => {
      if (!authorize(event) || shutting) return denied()
      if (active) return active.reply
      let host = '127.0.0.1'
      try { host = preferredLan(networkInterfaces()) } catch {}
      try {
        let relay
        try { relay = await load({host,port:0}) }
        catch (err) {
          if (host === '127.0.0.1' || !['EADDRNOTAVAIL','EACCES','EPERM'].includes(err?.code)) throw err
          host = '127.0.0.1'
          relay = await load({host,port:0})
        }
        const port = relay.port
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          await relay.close()
          throw Error('relay did not bind a valid port')
        }
        const url = 'ws://'+host+':'+port+'/rika-room'
        const reply = {ok:true,url,urls:[url],lan:host!=='127.0.0.1'}
        active = {relay,reply}
        return reply
      } catch {
        return {ok:false,message:'房间服务没有启动。请检查当前网络后再试。'}
      }
    })
  })
  ipcMain.handle(STOP, (event) => {
    if (!authorize(event)) return denied()
    return serialize(async () => {
      if (!authorize(event)) return denied()
      try { await closeCurrent(); return {ok:true} }
      catch { return {ok:false,message:'关闭房间服务失败，退出 RIKA 后会停止。'} }
    })
  })
  return { shutdown() { shutting = true; return serialize(closeCurrent) } }
}

module.exports = { registerRoomLan, preferredLan, privateV4 }
