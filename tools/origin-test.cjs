// 用 Chromium 的实际存储和两个隔离来源验证合库、去重、端口转发。
const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), http = require('node:http')
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'rika-origin-'))
app.setPath('userData', tmp)
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
const base = 'http://127.0.0.1:8080'
const wait = ms => new Promise(r => setTimeout(r, ms))
const server = http.createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, {'content-type':'text/html'})
    res.end('<!doctype html><title>local test</title>')
  } else {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => res.end(req.method + ':' + body))
  }
})
async function seed(names) {
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('rika-local',1)
    r.onupgradeneeded = () => r.result.createObjectStore('files',{ keyPath:'key' })
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  await new Promise((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite')
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
    names.forEach((name,i) => tx.objectStore('files').add({ key:i+1, name, blob:new Blob([name]) }))
  })
  db.close()
  const tracks = names.map((name,i) => ({key:'local-'+(i+1),source:'local',id:String(i+1),name}))
  for (const k of ['rika-recent','rika-mix']) localStorage.setItem(k,JSON.stringify(tracks))
  localStorage.setItem('rika-theme', names[0])
  localStorage.setItem('rika-volume','37')
}
async function inspect() {
  const rows = await new Promise((resolve,reject) => {
    const r = indexedDB.open('rika-local')
    r.onsuccess = () => {
      const all = r.result.transaction('files').objectStore('files').getAll()
      all.onsuccess = () => resolve(all.result)
      all.onerror = () => reject(all.error)
      r.result.close()
    }
  })
  const lists = ['rika-recent','rika-mix'].map(k => JSON.parse(localStorage.getItem(k)).map(t => rows.find(x => String(x.key) === t.id)?.name))
  const post = await (await fetch('/test', {method:'POST',body:'ok'})).text()
  return [location.origin, rows.map(x=>x.name).sort(), lists,localStorage.getItem('rika-theme'),localStorage.getItem('rika-volume'),post]
}
app.whenReady().then(async () => {
  const protocol = session.defaultSession.protocol
  protocol.handle('http', () => new Response('<!doctype html><body>',{headers:{'Content-Type':'text/html'}}))
  const win = new BrowserWindow({show:false})
  for (const [port,names] of [[8080,['A','B']],[8081,['C','A']]]) {
    await win.loadURL('http://127.0.0.1:'+port)
    await win.webContents.executeJavaScript('('+seed.toString()+')('+JSON.stringify(names)+')')
  }
  await win.loadURL('about:blank')
  await wait(200)
  protocol.unhandle('http')
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  const { useDesktopOrigin } = require('../electron/origin')
  const expected = [base,['A','B','C'],[['A','B','C'],['A','B','C']],'A','37','POST:ok']
  for (let i=0; i<2; ++i) {
    const port = await useDesktopOrigin(server.address().port, tmp)
    assert.equal(port,8080)
    await win.loadURL(base)
    const state = await win.webContents.executeJavaScript('('+inspect.toString()+')()')
    assert.deepEqual(state,expected)
    console.log('origin, GET/POST and migration pass', i+1)
    await win.loadURL('about:blank')
    protocol.unhandle('http')
  }
  server.close()
  app.exit(0)
}).catch(err=>{ console.error(err); app.exit(1) })
setTimeout(()=>{console.error('origin test timed out');app.exit(2)},45000)