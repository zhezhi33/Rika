const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { execFileSync, spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const pkg = require('../package.json')
const tgz = path.resolve('dist', pkg.name+'-'+pkg.version+'.tgz')
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'rika-npm-test-'))
const app = path.join(stage, 'package')
const data = path.join(stage, 'profile')
execFileSync('tar',['-xf', tgz,'-C',stage])
for (const f of ['steam-presence.js','brand/rika-brand/rika-icon.svg','desktop-lyric.html','mini.html','electron/origin.js']) {
  assert(fs.existsSync(path.join(app,f)), f)
}
for (const f of ['.session.json','.auth-state','.qq-session-secret']) assert(!fs.existsSync(path.join(app,f)))
// 复用已打包的生产依赖，隔离路径防止从源码目录意外解析文件。
fs.cpSync(path.resolve('dist/win-unpacked/resources/app.asar.unpacked/node_modules'), path.join(app,'node_modules'), { recursive:true })
const cli = spawn(process.execPath,['bin/rika-player.js'], {
  cwd:app, windowsHide:true, stdio:['ignore','pipe','pipe'],
  env:{ ...process.env, RIKA_DATA_DIR:'', YEHANG_DATA_DIR:data, WEB_PORT:'18340', NC_PORT:'18440', QQ_PORT:'18540',NODE_PATH:'' }
})
let log = '', verified = false
const timer = setTimeout(()=>{console.error('npm startup timeout'); cli.kill()},30000)
cli.stderr.on('data',d=>{log+=d})
cli.stdout.on('data',async d=>{
  log+=d
  const match = log.match(/http:\/\/localhost:(\d+)\//)
  if (!match || verified) return
  verified = true
  try {
    for (const file of ['/','/mini.html','/desktop-lyric.html','/brand/rika-brand/rika-icon.svg']) {
      const res=await fetch('http://127.0.0.1:'+match[1]+file)
      assert(res.ok && (await res.text()).length>30, file)
    }
    const favicon=await fetch('http://127.0.0.1:'+match[1]+'/favicon.ico')
    assert.equal(favicon.status,200)
    assert.equal(favicon.headers.get('content-type'),'image/x-icon')
    assert(Buffer.from(await favicon.arrayBuffer()).equals(fs.readFileSync(path.join(app,'electron','rika-tray.ico'))),'brand favicon')
    assert(fs.existsSync(path.join(data,'.qq-session-secret')))
    assert(!/MODULE_NOT_FOUND|启动失败/.test(log))
    console.log('PASS npm CLI, main, mini, lyrics, brand, legacy data path')
  } catch(err) { verified=false; console.error(err) }
  finally { cli.kill() }
})
cli.on('exit',()=>{
  clearTimeout(timer)
  if(!verified) {console.error(log.slice(-1000)); process.exitCode=1}
})
