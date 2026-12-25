'use strict'
const fs=require('node:fs').promises
const path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')

const FILE='managed-downloads-v1.json'
const MAX_LEDGER_BYTES=4*1024*1024
const MAX_LEDGER_ENTRIES=20000
const KEY=/^(?:nc|qq)-[a-z\d_:-]{1,120}$/i
const NAME=/^([a-f0-9]{16}) - [^\\/:*?"<>|\x00-\x1f]+\.(?:mp3|flac|m4a|aac|ogg|wav|opus)$/i
const SHA=/^[a-f0-9]{64}$/
let jobs=Promise.resolve()

function matchingReceipt(key, name, bytes, sha256){
  if(typeof key!=='string'||!KEY.test(key)||typeof name!=='string'||name.length>130)return false
  const match=NAME.exec(name)
  return !!match&&match[1]===createHash('sha256').update(key).digest('hex').slice(0,16)&&
    Number.isSafeInteger(bytes)&&bytes>0&&bytes<=128*1024*1024&&typeof sha256==='string'&&SHA.test(sha256)
}

async function record(profile, directory, key, transfer){
  if(!transfer?.created||!matchingReceipt(key,transfer.name,transfer.bytes,transfer.sha256))return false
  const root=path.resolve(profile), chosen=path.resolve(directory), canonical=await fs.realpath(chosen)
  if(path.resolve(canonical).toLowerCase()!==chosen.toLowerCase())return false
  const target=path.join(canonical,transfer.name), file=await fs.lstat(target)
  if(!file.isFile()||file.isSymbolicLink()||file.size!==transfer.bytes||
      path.resolve(await fs.realpath(target))!==path.resolve(target))return false
  const ledger=path.join(root,FILE)
  let entries=[]
  try{
    const st=await fs.lstat(ledger)
    if(!st.isFile()||st.isSymbolicLink()||st.size>MAX_LEDGER_BYTES)return false
    const data=JSON.parse(await fs.readFile(ledger,'utf8'))
    if(data?.format!==1||!Array.isArray(data.entries)||data.entries.length>MAX_LEDGER_ENTRIES)return false
    entries=data.entries
  }catch(e){if(e?.code!=='ENOENT')throw e}
  const destination=path.resolve(target).toLowerCase()
  const entry={key,directory:canonical,name:transfer.name,bytes:transfer.bytes,sha256:transfer.sha256}
  const prior=entries.findIndex(x=>x&&typeof x.directory==='string'&&typeof x.name==='string'&&
    path.resolve(x.directory,x.name).toLowerCase()===destination)
  if(prior>=0)entries[prior]=entry
  else{
    if(entries.length>=MAX_LEDGER_ENTRIES)return false
    entries.push(entry)
  }
  const json=JSON.stringify({format:1,entries})
  if(Buffer.byteLength(json,'utf8')>MAX_LEDGER_BYTES)return false
  const staged=path.join(root,'.'+FILE+'-'+randomUUID()+'.tmp')
  try{
    await fs.writeFile(staged,json,{flag:'wx',mode:0o600})
    await fs.rename(staged,ledger)
  }finally{await fs.unlink(staged).catch(()=>{})}
  return true
}

function recordManagedDownload(profile,directory,key,transfer){
  // The main process accepts several concurrent downloads; serialize the JSON receipt commits.
  const job=jobs.then(()=>record(profile,directory,key,transfer))
  jobs=job.catch(()=>{})
  return job
}
module.exports={recordManagedDownload}
