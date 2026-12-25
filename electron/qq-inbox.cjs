'use strict'

const path = require('node:path')
const {createHash,randomUUID} = require('node:crypto')
const {normalizeNetEaseChatText:normalizeChatText} = require('./netease-chat-text.cjs')
const PACKAGE = '@yakult-green-tea/qq-music-api'
const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const PRIVATE_READ = 'music.privateMsg.PrivateMsgRead'
const PRIVATE_WRITE = 'music.privateMsg.PrivateMsgWrite'
const SEND_MIN_GAP = 900, SEND_MAX_PER_MINUTE = 6, SEND_UNKNOWN_MS = 120_000
const LIST_SIZE = 20, HISTORY_SIZE = 30, GRANT_MS = 5 * 60 * 1000
const MAX_BODY = 512 * 1024
const SESSION_ID = /^[a-z0-9_=:+@/.-]{1,192}$/i
const TOKEN = /^[a-z0-9._~-]{1,2048}$/i
const digits = /^[1-9][0-9]{0,39}$/
const denied = reason => ({ok:false,reason})
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const idOf = (value, pattern) =>
  (typeof value === 'string' || Number.isSafeInteger(value)) && pattern.test(String(value)) ? String(value) : ''
const stale = () => Object.assign(Error('qq_session_changed'),{code:'qq_session_changed'})

function textOf(value,max) {
  if (typeof value !== 'string' || value.length > Math.max(max,8192)) return ''
  return value.replace(/\r\n?/g,'\n').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu,c=>c==='\n'?c:' ').trim().slice(0,max)
}
function safeAvatar(value) {
  if (typeof value!=='string'||value.length>512) return ''
  if (/^\/\//.test(value)) value='https:'+value
  try {
    const u=new URL(value)
    if (!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port ||
        !['q1.qlogo.cn','q2.qlogo.cn','q3.qlogo.cn','q4.qlogo.cn','q.qlogo.cn','thirdqq.qlogo.cn','thirdwx.qlogo.cn',
          'y.qq.com','y.gtimg.cn','y.qqmusic.qq.com','yymusic-privmsg.y.qq.com'].includes(u.hostname)) return ''
    u.protocol='https:'
    u.hash=''
    return u.href
  } catch { return '' }
}
function milliseconds(value) {
  if (typeof value==='string' && !/^\d{1,14}$/.test(value)) return 0
  if (typeof value!=='number'&&typeof value!=='string') return 0
  const n=Number(value)
  return Number.isSafeInteger(n)&&n>0&&n<1e14 ? (n<1e11 ? n*1000:n) : 0
}
function message(raw, self, fallbackTime) {
  const from=raw?.from_user
  const ids=[idOf(from?.uin,digits),idOf(from?.encrypt_uin,SESSION_ID)].filter(Boolean)
  const mine=ids.some(id=>self.has(id))
  const meta=object(raw?.meta_data)?raw.meta_data:null
  let value=meta?.content
  if(typeof value==='string'&&/^\s*[{[]/.test(value)&&value.length<=8192){
    // Rich records are never forwarded as JSON, URLs, or HTML.
    try{
      const data=JSON.parse(value)
      value=object(data)?data.text??data.content:''
    }catch{} // Keep ordinary text that just starts with a bracket.
  }
  const text=textOf(value,460)||textOf(meta?.title,160)||
    (object(raw)?'这种消息请在 QQ 音乐查看。':'')
  return {text,at:milliseconds(raw?.time??raw?.sort_time??fallbackTime),mine}
}

async function qqHttpPost(url, payload, options={}, fetcher=globalThis.fetch) {
  if (url !== MUSICU) throw Error('qq_inbox_bad_upstream')
  const signal=AbortSignal.timeout(8500)
  const response=await fetcher(MUSICU,{method:'POST',redirect:'error',cache:'no-store',signal,
    headers:{'Content-Type':'application/json','Accept':'application/json',
      'User-Agent':options.headers?.['User-Agent']||'RIKA',
      ...(options.headers?.Cookie?{Cookie:options.headers.Cookie}:{})},
    body:typeof payload==='string'?payload:JSON.stringify(payload)})
  if (!response.ok) {
    await response.body?.cancel().catch(()=>{})
    const retry = response.headers.get('retry-after')
    const retryAfterMs = retry && /^\d+$/.test(retry) ? Number(retry)*1000 : Math.max(0,Date.parse(retry || '')-Date.now())
    throw Object.assign(Error('qq_inbox_rejected'),{httpStatus:response.status,
      retryAfterMs:Number.isFinite(retryAfterMs)?retryAfterMs:0})
  }
  const advisory=Number(response.headers.get('content-length'))
  if (advisory>MAX_BODY||!response.body) {
    await response.body?.cancel().catch(()=>{})
    throw Error('qq_inbox_response_too_large')
  }
  const chunks=[]
  const reader=response.body.getReader()
  let bytes=0
  try {
    for (;;) {
      const entry=await reader.read()
      if(entry.done)break
      bytes+=entry.value.byteLength
      if(bytes>MAX_BODY)throw Error('qq_inbox_response_too_large')
      chunks.push(Buffer.from(entry.value))
    }
  } catch (err) {
    await reader.cancel().catch(()=>{})
    throw err
  } finally {reader.releaseLock()}
  return {status:response.status,data:JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'))}
}

// Use the already-running login singleton and its device/protocol formatting.
// These two internal module locations are from the installed (lockfile-pinned) 3.3.6.
// A package change that removes them fails closed, never falls back to another account.
function runtime() {
  const src=path.dirname(require.resolve(PACKAGE))
  // Match the package's own operation controller's default export.
  const qqLoginService=require(path.join(src,'services','auth','qrLogin.node.js')).default
  const {callMusicu}=require(path.join(src,'services','auth','musicuProtocol.js'))
  if (typeof qqLoginService?.resolveSession!=='function'||typeof callMusicu!=='function')
    throw Error('qq_inbox_runtime_unavailable')
  return {resolve:token=>qqLoginService.resolveSession(token),
    request:(auth,method,param,module=PRIVATE_READ)=>callMusicu(
      {post:qqHttpPost},auth.device,module===PRIVATE_WRITE?'rika-chat-submit':'rika-inbox',module,method,param,auth.credential)}
}

// QQMusicApi/qm-api-rs document SendMessageAsync but not a fixed plain-text
// type. Accept a witnessed plain message format only in the verified thread;
// never guess a type, invent a recipient or fall back to another write RPC.
const specialChannel=value=>value!==undefined&&value!==null&&value!==''&&value!==0&&value!=='0'
function chatContext(thread,body,self){
  const recipient=thread.recipient
  if(!recipient||self.has(recipient)||thread.special)return null
  const replyPeer=body.session?.user?.uin
  if(replyPeer!==undefined&&replyPeer!==null&&replyPeer!==''&&idOf(replyPeer,digits)!==recipient)return null
  if(specialChannel(body.session?.SmStarVirtaulUin))return null
  const plain=body.messages.find(row=>{
    if(row?.msg_type!==0&&row?.msg_type!==1)return false
    const author=idOf(row.from_user?.uin,digits)
    const authorCipher=idOf(row.from_user?.encrypt_uin,SESSION_ID)
    const belongs=author ? (author===recipient||self.has(author)) :
      !!authorCipher&&(authorCipher===thread.recipientCipher||self.has(authorCipher))
    const meta=row.meta_data
    const sample=meta?.content
    return belongs && object(meta) && typeof sample==='string' &&
      !!normalizeChatText(sample) && !/^\s*[<{[]/.test(sample) &&
      !Object.entries(meta).some(([key,value])=>key!=='content'&&value!==null&&value!==undefined&&value!==''&&value!==0&&value!==false)
  })
  if(!plain)return null
  const latest=body.messages.reduce((a,b)=>Number.isSafeInteger(b?.sequence)&&b.sequence>0&&b.sequence>(a?.sequence||0)?b:a,null)
  return {recipient,msgType:plain.msg_type,lastId:idOf(latest?.id,SESSION_ID),lastSeq:latest?.sequence||0}
}
function chatAck(body,clientKey,sessionId,text,self) {
  if ((body?.reason && body.reason!=='0') || (body?.subcode!==undefined&&body.subcode!==0&&body.subcode!=='0'))
    return 'send_rejected'
  if (body?.session?.session_id && idOf(body.session.session_id,SESSION_ID)!==sessionId) return 'send_unknown'
  if (!Array.isArray(body?.messages)||body.messages.length>HISTORY_SIZE) return 'send_unknown'
  const row=body.messages.find(msg=>msg?.client_key===clientKey)
  if(!row)return 'send_unknown'
  if(row.result!==undefined&&row.result!==0&&row.result!=='0')return 'send_rejected'
  const from=row.from_user
  const mine=self.has(idOf(from?.uin,digits))||self.has(idOf(from?.encrypt_uin,SESSION_ID))
  return mine&&idOf(row.id,SESSION_ID)&&row.meta_data?.content===text ? 'confirmed':'send_unknown'
}

// No network endpoint is exposed; only trusted main-frame IPC can submit.
async function beginQQInbox({current,load=runtime}) {
  const snapshot=current()
  if (!snapshot || typeof snapshot.token!=='string' || !TOKEN.test(snapshot.token)) return null
  const stillCurrent=()=>{
    const active=current()
    return active?.token===snapshot.token&&active.epoch===snapshot.epoch
  }
  const driver=load()
  const auth=await driver.resolve(snapshot.token)
  if (!stillCurrent()) throw stale()
  const credential=auth?.credential
  const id=idOf(credential?.str_musicid,digits)||idOf(credential?.musicid,digits)
  if (!auth || auth.token!==snapshot.token || !id || !auth.device || !Number.isInteger(credential?.loginType) ||
      typeof credential?.musickey!=='string' || !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/.test(credential.musickey))
    return null
  const account={id,name:textOf(credential.nick||credential.nickname,64)||'当前 QQ 音乐账号'}
  const self=new Set([id,idOf(credential.encryptUin??credential.encrypt_uin,SESSION_ID)].filter(Boolean))
  const read=async (method,param)=>{
    if(!stillCurrent())throw stale()
    let data
    try{data=await driver.request(auth,method,param)}
    catch(error){if(!stillCurrent())throw stale();throw error}
    if(!stillCurrent())throw stale()
    if(!object(data)||(data.subcode!==undefined&&data.subcode!==0&&data.subcode!=='0'))throw Error('qq_inbox_invalid_result')
    return data
  }
  return {account,self,epoch:snapshot.epoch,stillCurrent,
    list:()=>read('GetSessionList',{from:0,size:LIST_SIZE,order:1,last_id:'',last_time:0,FansFlag:1}),
    history:sessionId=>{
      if(typeof sessionId!=='string'||!SESSION_ID.test(sessionId))throw Error('qq_inbox_bad_session')
      return read('GetMessage',{session_id:sessionId,order:1,size:HISTORY_SIZE,flag:0})
    },
    sendText:async (sessionId,context,text,clientKey)=>{
      if(!SESSION_ID.test(sessionId)||!digits.test(context?.recipient)||self.has(context.recipient)||
         ![0,1].includes(context?.msgType)||normalizeChatText(text)!==text||!text||!TOKEN.test(clientKey))
        throw Object.assign(Error('qq_inbox_invalid_write'),{httpStatus:400})
      if(!stillCurrent())throw stale()
      const params={session_id:sessionId,user_id:context.recipient,msg_type:context.msgType,
        last_msg_seq:context.lastSeq||0,entrance:0,client_key:clientKey,
        meta_data:{content:text},user_input:text}
      if(context.lastId)params.last_id=context.lastId
      // One POST. No alternate RPC, handshake, replay, or redirect.
      const data=await driver.request(auth,'SendMessageAsync',params,PRIVATE_WRITE)
      return stillCurrent()?data:null
    }}
}

function createQQInbox({openSession,now=Date.now,makeId=randomUUID,makeClientKey=randomUUID}) {
  let pending=false, grant=null, historyGrant=null, blockedUntil=0, blockEpoch=null
  let attempts=[]
  const duplicates=new Map()
  const failure=error=>error?.code==='qq_session_changed'?denied('contacts_stale'):denied('inbox_unavailable')
  async function single(work){
    if (pending) return denied('busy')
    pending=true
    try{return await work()}finally{pending=false}
  }
  const isRateLimit=error=>error?.httpStatus===429||error?.upstreamCode===429
  function markBlocked(error,session){
    if(isRateLimit(error)&&session?.stillCurrent()){
      blockEpoch=session.epoch
      blockedUntil=now()+Math.max(30_000,error.retryAfterMs||0)
    }
  }
  function handleError(error,session){
    markBlocked(error,session)
    return failure(error)
  }
  const blocked=session=>session.epoch===blockEpoch&&now()<blockedUntil
  return {
    inbox:()=>single(async()=>{
      grant=historyGrant=null
      let session
      try{
        session=await openSession()
        if(!session)return denied('needs_login')
        if(blocked(session))return denied('inbox_unavailable')
        const body=await session.list()
        if(!session.stillCurrent())return denied('contacts_stale')
        if(!Array.isArray(body.sessions)||body.sessions.length>LIST_SIZE)throw Error('qq_inbox_invalid_list')
        const threads=[], allowed=new Map(), upstreamIds=new Set()
        for(const raw of body.sessions){
          const realId=idOf(raw?.session_id,SESSION_ID)
          if(!realId||upstreamIds.has(realId))continue
          upstreamIds.add(realId)
          const profile=raw.user,name=textOf(profile?.nick,64)||'QQ 音乐会话'
          const avatarUrl=safeAvatar(profile?.avatar)
          const peer={id:makeId(),name,...(avatarUrl?{avatarUrl}:{})}
          allowed.set(peer.id,{realId,peer,recipient:idOf(profile?.uin,digits),
            recipientCipher:idOf(profile?.encrypt_uin,SESSION_ID),special:specialChannel(raw.SmStarVirtaulUin)})
          threads.push({peer,...message(raw.new_msg,session.self,raw.sort_time)})
        }
        grant={account:session.account.id,epoch:session.epoch,allowed,until:now()+GRANT_MS}
        return {ok:true,account:session.account,threads,more:body.has_more===1||body.has_more===true}
      } catch(error) {return handleError(error,session)}
    }),
    history:id=>single(async()=>{
      historyGrant=null
      if(typeof id!=='string'||id.length>64||!grant||grant.until<=now()||!grant.allowed.has(id))return denied('contacts_stale')
      const selection=grant, thread=selection.allowed.get(id)
      let session
      try{
        session=await openSession()
        if(!session){grant=null;return denied('needs_login')}
        if(session.account.id!==selection.account||session.epoch!==selection.epoch||selection.until<=now()){
          grant=null
          return denied('contacts_stale')
        }
        if(blocked(session))return denied('inbox_unavailable')
        const body=await session.history(thread.realId)
        if(!session.stillCurrent()||grant!==selection||selection.until<=now())return denied('contacts_stale')
        if(!Array.isArray(body.messages)||body.messages.length>HISTORY_SIZE ||
          (body.session?.session_id && idOf(body.session.session_id,SESSION_ID)!==thread.realId))
          throw Error('qq_inbox_invalid_history')
        const context=chatContext(thread,body,session.self)
        historyGrant={selection,id,context,thread}
        return {ok:true,account:session.account,peer:thread.peer,canSend:!!context,
          rows:body.messages.filter(object).map(row=>message(row,session.self)).reverse(),
          more:body.has_more===1||body.has_more===true}
      }catch(error){return handleError(error,session)}
    }),
    sendText:(id,rawText,expectedAccountId)=>single(async()=>{
      const text=normalizeChatText(rawText)
      const owner=typeof expectedAccountId==='string'?idOf(expectedAccountId,digits):''
      if(typeof id!=='string'||id.length>64||!owner||!text)return denied('invalid_message')
      const active=historyGrant, selection=active?.selection
      if(!active||active.id!==id||selection!==grant||selection.account!==owner||selection.until<=now())
        return denied('contacts_stale')
      if(!active.context)return denied('send_rejected')
      let session
      try{session=await openSession()}catch(error){return failure(error)}
      if(!session){grant=historyGrant=null;return denied('needs_login')}
      if(!session.stillCurrent()||session.account.id!==owner||session.epoch!==selection.epoch||
         historyGrant!==active||selection.until<=now())return denied('contacts_stale')
      const stamp=now()
      if(blocked(session))return denied('rate_limited')
      const key=createHash('sha256').update(JSON.stringify([owner,active.thread.realId,text])).digest('hex')
      for(const [hash,old] of duplicates)if(old.until<=stamp)duplicates.delete(hash)
      if(duplicates.has(key))return denied(duplicates.get(key).reason)
      attempts=attempts.filter(at=>stamp-at<60_000)
      if(attempts.length>=SEND_MAX_PER_MINUTE||attempts.some(at=>stamp-at<SEND_MIN_GAP))
        return denied('rate_limited')
      const clientKey=makeClientKey()
      attempts.push(stamp)
      duplicates.set(key,{reason:'send_unknown',until:stamp+SEND_UNKNOWN_MS})
      try{
        const sent=await session.sendText(active.thread.realId,active.context,text,clientKey)
        const outcome=chatAck(sent,clientKey,active.thread.realId,text,session.self)
        if(outcome==='confirmed'){
          duplicates.set(key,{reason:'rate_limited',until:now()+2_000})
          return {ok:true}
        }
        if(outcome==='send_rejected'){
          duplicates.delete(key)
          return denied(outcome)
        }
      }catch(error){
        if(error?.code==='qq_session_changed'){duplicates.delete(key);return denied('contacts_stale')}
        if(isRateLimit(error)){
          duplicates.delete(key)
          markBlocked(error,session)
          return denied('rate_limited')
        }
        if(Number.isInteger(error?.httpStatus)&&error.httpStatus>=400&&error.httpStatus<500&&error.httpStatus!==408){
          duplicates.delete(key)
          return denied('send_rejected')
        }
      }
      duplicates.set(key,{reason:'send_unknown',until:now()+SEND_UNKNOWN_MS})
      return denied('send_unknown')
    }),
  }
}

function registerQQInbox({ipcMain,authorize,openSession}) {
  const inbox=createQQInbox({openSession})
  for(const [method,channel] of [['inbox','rika-rooms:qq-inbox'],['history','rika-rooms:qq-history'],['sendText','rika-rooms:qq-send-text']]){
    ipcMain.handle(channel,(event,...args)=>authorize(event)?inbox[method](...args):denied('unavailable'))
  }
  return inbox
}

module.exports={registerQQInbox,createQQInbox,beginQQInbox,qqHttpPost}

