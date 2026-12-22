'use strict'

// Prepares the unmodified official Windows x64 helper. Never launches a tunnel.
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const version = '2026.12.0'
const sha256 = 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba'
const source = 'https://github.com/cloudflare/cloudflared/releases/tag/' + version
const directory = path.resolve(__dirname, '..', 'build', 'room-tunnel')
const exe = path.join(directory, 'cloudflared.exe')
const license = path.join(directory, 'LICENSE.txt')
const notice = path.join(directory, 'NOTICE.txt')
const manifest = path.join(directory, 'manifest.json')
const exeUrl = 'https://github.com/cloudflare/cloudflared/releases/download/' + version + '/cloudflared-windows-amd64.exe'
const raw = 'https://raw.githubusercontent.com/cloudflare/cloudflared/' + version + '/'
const allowable = new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','raw.githubusercontent.com'])
const checkFile = (file) => {
  if (!fs.existsSync(file)) return false
  const stat=fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Unexpected resource file: '+path.basename(file))
  return true
}
async function sha(file) {
  const h=createHash('sha256')
  for await (const part of fs.createReadStream(file)) h.update(part)
  return h.digest('hex')
}
async function read(url){
  const signal=AbortSignal.timeout(80000)
  for(let n=0;n<6;n++){
    const u=new URL(url)
    if(u.protocol!=='https:'||!allowable.has(u.hostname)||u.username||u.password) throw Error('Unexpected Cloudflare asset host')
    const r=await fetch(u,{redirect:'manual',signal})
    if([301,302,303,307,308].includes(r.status)){
      const next=r.headers.get('location')
      await r.body?.cancel()
      if(!next) throw Error('Cloudflare download redirect malformed')
      url=new URL(next,u).href
      continue
    }
    return r
  }
  throw Error('Too many Cloudflare asset redirects')
}
async function writeAsset(url,file,max,validate,optional=false){
  const response=await read(url)
  if(optional&&response.status===404){await response.body?.cancel();return}
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>max){
    await response.body?.cancel()
    throw Error('Cloudflare asset download failed: HTTP '+response.status)
  }
  const temp=path.join(directory,'asset-'+randomUUID()+'.tmp')
  let size=0
  const cap=new Transform({transform(chunk,_enc,cb) {
    size+=chunk.length
    cb(size>max ? Error('Cloudflare asset exceeded size limit') : null, chunk)
  }})
  try{
    await pipeline(Readable.fromWeb(response.body),cap,fs.createWriteStream(temp,{flags:'wx'}))
    if(!await validate(temp)) throw Error('Cloudflare asset validation failed: '+path.basename(file))
    if(checkFile(file)) throw Error('Cloudflare asset already exists; not overwriting')
    fs.renameSync(temp,file)
  }finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
async function main(){
  if(!fs.existsSync(directory))fs.mkdirSync(directory)
  if(fs.lstatSync(directory).isSymbolicLink()||!fs.lstatSync(directory).isDirectory())throw Error('Invalid room tunnel resource directory')
  if(!checkFile(exe)) await writeAsset(exeUrl,exe,85*1024*1024,async f=>await sha(f)===sha256)
  if(await sha(exe)!==sha256)throw Error('Wrong cached cloudflared.exe SHA-256; restore the pinned official binary before packaging')
  const validLicense=(p)=>fs.readFileSync(p,'utf8').includes('Apache License')
  if(!checkFile(license))await writeAsset(raw+'LICENSE',license,100000,validLicense)
  if(!validLicense(license))throw Error('Invalid Cloudflare license file')
  // This pinned tag does not have NOTICE. Bundle it if upstream publishes one for this tag.
  if(!checkFile(manifest)&&!checkFile(notice))await writeAsset(raw+'NOTICE',notice,100000,p=>fs.statSync(p).size>0,true)
  checkFile(manifest)
  fs.writeFileSync(manifest,JSON.stringify({version,sha256,source,license:'Apache-2.0'},null,2)+'\n')
  console.log('Verified bundled Cloudflare helper '+version+' (Windows x64)')
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
