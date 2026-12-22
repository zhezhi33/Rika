'use strict'
// Package a clean Electron stage, verifying its ASAR and the final embedded ZIP.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { parseArgs } = require('node:util')
const { path7za } = require('7zip-bin')
const { version } = require('../package.json')
const root = path.resolve(__dirname, '..')
const defaultOut = path.join(root, 'dist')
const setup = path.join(root, 'installer-shell')
const hash = (bytes, algorithm='sha256', format='hex') => crypto.createHash(algorithm).update(bytes).digest(format)
const run = (cmd, args, cwd=root) => execFileSync(cmd, args, { cwd, stdio:'inherit', windowsHide:true })

function getOptions(args, cwd=process.cwd()) {
  const { values } = parseArgs({args, options:{
    input:{type:'string'}, out:{type:'string'}, 'build-label':{type:'string'},
    'no-restore':{type:'boolean'}, help:{type:'boolean'}
  }, allowPositionals:false, strict:true})
  if (values.help) return {help:true}
  const label = values['build-label'] ?? null
  if (label !== null) {
    const m = /^([1-9]\d{3})-(\d{2})(\d{2})-\d{5,6}$/.exec(label)
    const date = m ? new Date(Date.UTC(+m[1], +m[2]-1, +m[3])) : null
    if (!date || date.getUTCFullYear() !== +m[1] || date.getUTCMonth() !== +m[2]-1 || date.getUTCDate() !== +m[3]) {
      throw Error('Invalid --build-label; expected a real date and five or six digits: YYYY-MMDD-NNNNN[N].')
    }
  }
  if (values.input === '' || values.out === '') throw Error('Empty input or output directory.')
  return {
    label,
    name: label ? 'RIKA-' + label + '.exe' : 'RIKA-' + version + '.exe',
    unpacked: path.resolve(cwd,values.input ?? path.join(defaultOut,'win-unpacked')),
    out: path.resolve(cwd,values.out ?? defaultOut),
    explicitOut: values.out !== undefined,
    noRestore: Boolean(values['no-restore'])
  }
}
function isWithin(base, candidate) {
  const rel=path.relative(base,candidate)
  return rel==='' || (!path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep))
}
function noLinks(dir) {
  const d=fs.lstatSync(dir)
  if (!d.isDirectory() || d.isSymbolicLink()) throw Error('Expected a real directory: '+dir)
  for (const item of fs.readdirSync(dir,{withFileTypes:true})) {
    const file=path.join(dir,item.name)
    if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory())) throw Error('Unexpected entry in stage: '+file)
    if (item.isDirectory()) noLinks(file)
  }
}

function makeRelease(options) {
  const {label,name,unpacked,out,explicitOut,noRestore}=options
  if (path.basename(unpacked).toLowerCase()!=='win-unpacked' || isWithin(unpacked,out)) {
    throw Error('Use a freshly built win-unpacked and an output outside it.')
  }
  noLinks(unpacked)
  const app=path.join(unpacked,'RIKA.exe')
  const asar=path.join(unpacked,'resources','app.asar')
  const files=fs.readdirSync(unpacked,{withFileTypes:true})
  if (!files.some(f=>f.name==='RIKA.exe' && f.isFile()) || files.some(f=>f.isDirectory() ? !/^(locales|resources)$/i.test(f.name) : !/^(RIKA\.exe|[\w.-]+\.(bin|dll|pak|dat|json|txt|html))$/i.test(f.name))) {
    throw Error('Stage must contain only freshly built RIKA program files.')
  }
  const asarTools=require('@electron/asar')
  for (const f of ['cloud.html','mini.html','desktop-lyric.html','app.css','tokens.css','server.js','steam-presence.js','electron/main.js','electron/origin.js','electron/preload.js','electron/rika-tray.ico','brand/rika-brand/rika-icon.svg','vendor/liquid-glass/liquid-glass.js']) {
    if (!asarTools.extractFile(asar,path.normalize(f)).equals(fs.readFileSync(path.join(root,f)))) throw Error('Staged app.asar does not match current source: '+f)
  }
  if (!fs.readFileSync(path.join(root,'build','icon.ico')).equals(fs.readFileSync(path.join(root,'electron','rika-tray.ico')))) {
    throw Error('Installer and tray icons differ. Regenerate them with npm run build:icons.')
  }
  if (JSON.parse(asarTools.extractFile(asar,'package.json')).version!==version) throw Error('Staged version differs from package version.')
  const sha=hash(fs.readFileSync(asar))
  const portableSha256=hash(fs.readFileSync(app))
  const stamp=new Date().toISOString(), build=stamp.replace(/\D/g,'').slice(0,14)
  const stem=path.basename(name,'.exe')
  const manifest=stem+'.json'
  const portable=stem+'-portable.zip'
  const outputNames=[name,portable,'latest.yml',manifest]
  fs.mkdirSync(out,{recursive:true})
  const actualOut=fs.realpathSync(out)
  if (isWithin(fs.realpathSync(unpacked),actualOut)) throw Error('Resolved output cannot be inside the stage.')
  if (explicitOut && outputNames.some(f=>fs.existsSync(path.join(actualOut,f)))) {
    throw Error('Output already contains release artifacts; choose a new --out directory.')
  }

  // Compile from a fresh, private project directory. No shared payload.zip, bin or obj is written.
  const tmpBase=fs.realpathSync(os.tmpdir())
  const work=fs.mkdtempSync(path.join(tmpBase,'RIKA-release-'))
  try {
    const buildSetup=path.join(work,'installer-shell')
    fs.mkdirSync(buildSetup)
    fs.mkdirSync(path.join(work,'build'))
    for (const f of ['RikaSetup.csproj','Program.cs','Payload.cs','ManagedInstall.cs','UninstallApp.cs','UninstallDataCleanup.cs','UninstallDataFixture.cs','ui.html','uninstall.ps1']) fs.copyFileSync(path.join(setup,f),path.join(buildSetup,f))
    fs.copyFileSync(path.join(root,'build','icon.ico'),path.join(work,'build','icon.ico'))
    if (noRestore) {
      const obj=path.join(buildSetup,'obj')
      fs.mkdirSync(obj)
      for (const f of ['project.assets.json','RikaSetup.csproj.nuget.g.props','RikaSetup.csproj.nuget.g.targets']) {
        const source=path.join(setup,'obj',f)
        if (!fs.existsSync(source)) throw Error('--no-restore requires existing installer NuGet assets; omit it on first build.')
        fs.copyFileSync(source,path.join(obj,f))
      }
    }
    const zip=path.join(buildSetup,'payload.zip')
    run(path7za,['a','-tzip','-mx=5','-mmt=4',zip,...files.map(x=>x.name)],unpacked)
    run(path7za,['t',zip],unpacked)
    const saved=execFileSync(path7za,['e','-so',zip,'resources/app.asar'],{maxBuffer:128*1024*1024,windowsHide:true})
    if (hash(saved)!==sha) throw Error('ZIP app.asar verification failed.')
    const payload=fs.readFileSync(zip)
    const payloadSha256=hash(payload)
    fs.writeFileSync(path.join(buildSetup,'payload.sha256'),payloadSha256)
    const shared=['publish','RikaSetup.csproj','-c','Release','-r','win-x64','--self-contained','false','-p:NuGetAudit=false','-p:Version='+version]
    if (noRestore) shared.push('--no-restore')
    run('dotnet',[...shared,'-o','uninstaller-out','-p:RikaUninstaller=true'],buildSetup)
    const uninstaller=fs.readFileSync(path.join(buildSetup,'uninstaller-out','Uninstall-RIKA.exe'))
    if (uninstaller.length > 16*1024*1024 || uninstaller.indexOf(payload)>=0 || uninstaller.subarray(0,2).toString()!=='MZ') {
      throw Error('Expected a lightweight, standalone RIKA uninstaller without the player payload.')
    }
    const args=[...shared,'-o','out']
    if (label) args.push('-p:SetupBuildLabel='+label)
    run('dotnet',args,buildSetup)
    const exe=path.join(buildSetup,'out',name)
    const bytes=fs.readFileSync(exe)
    const offset=bytes.indexOf(payload)
    if (offset<0 || hash(bytes.subarray(offset,offset+payload.length))!==payloadSha256) throw Error('Installer ZIP bytes do not match verified payload.')
    if (bytes.indexOf(uninstaller)<0) throw Error('Standalone EXE not embedded intact in installer.')
    const uninstallerSha256=hash(uninstaller)
    const release={ version, build, ...(label ? {buildLabel:label} : {}), file:name, size:bytes.length,
      sha256:hash(bytes), asarSha256:sha, payloadSha256, portableFile:portable, portableSha256, uninstallerSha256 }
    fs.copyFileSync(exe,path.join(actualOut,name),explicitOut ? fs.constants.COPYFILE_EXCL : 0)
    fs.copyFileSync(zip,path.join(actualOut,portable),explicitOut ? fs.constants.COPYFILE_EXCL : 0)
    const sha512=hash(bytes,'sha512','base64')
    const flags=explicitOut ? {flag:'wx'} : {}
    fs.writeFileSync(path.join(actualOut,manifest),JSON.stringify(release,null,2),flags)
    fs.writeFileSync(path.join(actualOut,'latest.yml'),[
      'version: '+version,'files:','  - url: '+name,'    sha512: '+sha512,'    size: '+bytes.length,
      'path: '+name,'sha512: '+sha512,"releaseDate: '"+stamp+"'",''
    ].join('\n'),flags)
    console.log(release)
    return release
  } finally {
    const actualWork=fs.realpathSync(work)
    if (path.dirname(actualWork)===tmpBase && path.basename(actualWork).startsWith('RIKA-release-')) {
      fs.rmSync(actualWork,{recursive:true,force:true})
    }
  }
}
if (require.main===module) {
  try {
    const options=getOptions(process.argv.slice(2))
    if (options.help) console.log('node tools/release.cjs [--input path/to/win-unpacked] [--out release-dir] [--build-label YYYY-MMDD-NNNNN[N]] [--no-restore]')
    else makeRelease(options)
  } catch (error) {
    console.error(error.message)
    process.exitCode=1
  }
}
module.exports={getOptions,makeRelease}

