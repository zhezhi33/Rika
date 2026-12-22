const {createHash,randomUUID}=require('node:crypto')
const fs=require('node:fs')
const fsp=fs.promises
const http=require('node:http')
const path=require('node:path')
const {Transform}=require('node:stream')
const {pipeline}=require('node:stream/promises')
const MAX_BYTES=128 * 1024 * 1024
const EXT=Object.freeze({mp3:'audio/mpeg',flac:'audio/flac',m4a:'audio/mp4',aac:'audio/aac',ogg:'audio/ogg',wav:'audio/wav',opus:'audio/opus'})
const HOST=/(^|\.)(126\.net|127\.net|qq\.com|gtimg\.cn)$/i
const KEY=/^(?:nc|qq)-[a-z\d_:-]{1,120}$/i
const ID=/^([0-9a-f]{16}) - [^\\/:*?"<>|\x00-\x1f]+\.(mp3|flac|m4a|aac|ogg|wav|opus)$/i
const digest=key=>createHash('sha256').update(key).digest('hex').slice(0,16)

function cleanTitle(value){
  return String(value||'曲目').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().slice(0,100).trim().replace(/[ .]+$/g,'')||'曲目'
}
function sourceUrl(raw) {
  if(typeof raw!=='string'||raw.length>8192) throw new Error('音频地址无效')
  const u=new URL(raw)
  if(!/^https?:$/.test(u.protocol)||!HOST.test(u.hostname)||u.username||u.password||u.port) throw new Error('音频地址不受支持')
  return u
}
function extension(ct, source, hint) {
  const m=String(ct||'').toLowerCase().split(';')[0].trim()
  const byType={'audio/x-flac':'flac','audio/x-m4a':'m4a','audio/x-wav':'wav','audio/mp3':'mp3','application/ogg':'ogg'}
  if(!m.startsWith('audio/') && m!=='application/octet-stream'&&m!=='application/ogg'&&m) throw new Error('服务器未返回音频文件')
  const matched=Object.keys(EXT).find(ext=>EXT[ext]===m)||byType[m]
  const fromUrl=path.posix.extname(source.pathname).slice(1).toLowerCase()
  return matched || (Object.hasOwn(EXT,fromUrl) && fromUrl) || (Object.hasOwn(EXT,hint) && hint) || 'mp3'
}
function request(url,signal){
  return new Promise((resolve,reject)=>{
    const req=http.get(url,{signal},resolve)
    req.setTimeout(15000,()=>req.destroy(new Error('音频下载超时')))
    req.on('error',reject)
  })
}
function validateKey(key){
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error('曲目标识无效')
}
async function existing(dir,key,name){
  validateKey(key)
  const match=typeof name==='string'&&name.length<=130&&ID.exec(name)
  if(!match||match[1]!==digest(key)) throw new Error('下载文件标识无效')
  const target=path.join(dir,name)
  const st=await fsp.lstat(target)
  if(!st.isFile()||st.isSymbolicLink()||!st.size||st.size>MAX_BYTES) throw new Error('下载文件不可用')
  if(path.resolve(await fsp.realpath(target))!==path.resolve(target)) throw new Error('下载文件位置无效')
  return {target,type:EXT[match[2].toLowerCase()],size:st.size}
}
const NO_LINK=new Set(['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'])
const MAX_FILE_CANDIDATES=32

async function matchesDownload(dir,key,name,bytes,checksum,signal){
  try{
    const {target,size}=await existing(dir,key,name)
    if(size!==bytes) return false
    const hash=createHash('sha256')
    let read=0
    // Bound the read even if another application edits the file while it is open.
    for await(const chunk of fs.createReadStream(target,{signal,start:0,end:bytes})){
      read+=chunk.length
      hash.update(chunk)
    }
    return read===bytes&&hash.digest('hex')===checksum
  }catch(err){
    // A bad, locked or removed file is never considered a completed download.
    signal.throwIfAborted()
    return false
  }
}

async function commitDownload({dir,key,title,ext,temp,bytes,checksum,signal}){
  let canLink=true
  for(let i=1;i<=MAX_FILE_CANDIDATES;i++){
    signal.throwIfAborted()
    const suffix=i===1?'':' ('+i+')'
    const stem=title.slice(0,100-suffix.length).replace(/[ .\uD800-\uDBFF]+$/g,'')||'曲目'
    const name=digest(key)+' - '+stem+suffix+'.'+ext
    const dest=path.join(dir,name)
    try{
      if(canLink){
        try {await fsp.link(temp,dest); return {name,created:true}}
        catch(err){if(!NO_LINK.has(err.code)) throw err; canLink=false}
      }
      signal.throwIfAborted()
      await fsp.copyFile(temp,dest,fs.constants.COPYFILE_EXCL)
      return {name,created:true}
    }catch(err){
      if(err.code!=='EEXIST') throw err
      if(await matchesDownload(dir,key,name,bytes,checksum,signal)) return {name,created:false}
    }
  }
  throw new Error('此曲目的同名文件过多，未覆盖任何文件')
}
async function transfer({dir,port,track,onProgress=()=>{},onCommitted}){
  validateKey(track.key)
  const source=sourceUrl(track.url)
  const base=new URL('http://127.0.0.1:'+port+'/media')
  base.searchParams.set('u',source.href)
  await fsp.mkdir(dir,{recursive:true})
  const temp=path.join(dir,'.rika-download-'+randomUUID()+'.part')
  const abort=new AbortController()
  const timer=setTimeout(()=>abort.abort(), 120000)
  let response
  try {
    response=await request(base,abort.signal)
    if(response.statusCode!==200) throw new Error('音频下载失败（HTTP '+response.statusCode+'）')
    const ext=extension(response.headers['content-type'],source,track.type)
    const total=Number(response.headers['content-length'])||0
    if(total>MAX_BYTES) throw new Error('音频文件超过 128 MB')
    const hash=createHash('sha256')
    let received=0, last=0
    onProgress({received,total})
    const monitor=new Transform({transform(chunk,_enc,cb){
      received+=chunk.length
      if(received>MAX_BYTES) return cb(new Error('音频文件超过 128 MB'))
      hash.update(chunk)
      const now=Date.now()
      if(now-last>=120){ last=now; onProgress({received,total}) }
      cb(null,chunk)
    }})
    await pipeline(response,monitor,fs.createWriteStream(temp,{flags:'wx'}),{signal:abort.signal})
    if(!received||(total&&total!==received)) throw new Error('音频不完整，请重试')
    const title=cleanTitle([track.name,track.artist].filter(Boolean).join(' - '))
    const sha256=hash.digest('hex')
    const {name,created}=await commitDownload({dir,key:track.key,title,ext,temp,bytes:received,checksum:sha256,signal:abort.signal})
    if(created&&onCommitted) await onCommitted({name,bytes:received,sha256,created})
    onProgress({received,total:total||received})
    return {name,bytes:received}
  }finally{
    clearTimeout(timer)
    response?.destroy()
    await fsp.unlink(temp).catch(()=>{})
  }
}
module.exports={transfer,existing}
