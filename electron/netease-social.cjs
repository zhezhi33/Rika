'use strict'
const { randomUUID, createHash } = require('node:crypto')
const { normalizeNetEaseChatText } = require('./netease-chat-text.cjs')
const { officialCard } = require('./netease-official-invite.cjs')
const { parseInvite, makeInvite } = require('../vendor/netease-room-invite.js')
const { extractShared } = require('../vendor/room-invite-link.js')

const CHANNELS = {
  contacts:'rika-rooms:netease-contacts', create:'rika-rooms:netease-create-room',
  officialCheck:'rika-rooms:netease-check-official-invite', officialDecide:'rika-rooms:netease-decide-official-invite',
  inbox:'rika-rooms:netease-inbox', history:'rika-rooms:netease-history', openPeer:'rika-rooms:netease-open-peer', chat:'rika-rooms:netease-send-text',
  preview:'rika-rooms:netease-preview-message', send:'rika-rooms:netease-send-message', invalidate:'rika-rooms:netease-invalidate',
}
const CONTACT_TTL = 5 * 60 * 1000, DRAFT_TTL = 2 * 60 * 1000
const MAX_CHAT_PER_MINUTE = 6, CHAT_COOLDOWN_MS = 900, UNKNOWN_TTL_MS = 2 * 60 * 1000
const denied = reason => ({ok:false,reason})
const digits = /^[1-9][0-9]{0,19}$/
const asId = value => {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) return ''
  return digits.test(String(value)) ? String(value) : ''
}
function safeAvatar(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return ''
  // The follow endpoints still emit http:// for some CDN photos. Only
  // accept original image paths on the NetEase CDN and always emit HTTPS.
  const m = /^(?:https?:)?\/\/((?:[a-z0-9-]+\.)+music\.126\.net)(\/[A-Za-z0-9_+=/-]{7,450}\.(?:jpg|jpeg|png|webp|avif))(?:\?param=[0-9]{1,4}y[0-9]{1,4})?$/i.exec(raw)
  if (!m || m[2].includes('//')) return ''
  return 'https://' + m[1].toLowerCase() + m[2] + '?param=80y80'
}
function person(raw, fallback = '', withAvatar = false) {
  const id = asId(raw?.userId)
  if (!id) return null
  const name = (typeof raw.nickname === 'string' ? raw.nickname : '').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,64)
  const avatarUrl = withAvatar ? safeAvatar(raw.avatarUrl) || safeAvatar(raw.avatar) : ''
  return {id,name:name || fallback || '网易云用户',...(avatarUrl?{avatarUrl}:{})}
}
function okBody(body) { return !!body && (body.code === 200 || body.code === '200') }
const unavailable = () => denied('unavailable')
function messageText(raw) {
  let value=raw
  if(typeof value==='string'&&value.length<=8192&&/^[\s]*[{[]/.test(value)) {
    try{value=JSON.parse(value)}catch{return ''}
  }
  if(value&&typeof value==='object')value=typeof value.msg==='string'?value.msg:value.text
  if(typeof value!=='string'||value.length>8192)return ''
  return value.replace(/\r\n?/g,'\n').replace(/[\p{Cc}\p{Cf}]/gu,c=>c==='\n'?'\n':' ').trim()
}
function messageSummary(raw, mine=false, authorVerified=false) {
  const text=messageText(raw?.lastMsg??raw?.msg??raw?.content)
  const time=Number(raw?.lastMsgTime??raw?.time??0)
  const invite=!mine&&authorVerified?extractShared(text,parseInvite):null
  return {text:text?text.slice(0,460):'请在网易云查看此类消息。',
    ...(invite?.kind==='rika'?{ticket:invite.value}:invite?.kind==='netease'?{officialLink:invite.value}:{}),
    at:Number.isSafeInteger(time)&&time>0?time:0,mine}
}

function createNetEaseSocial({ openSession, now = Date.now, random = randomUUID, pageSize = 50, maxPages = 8 }) {
  let contacts = null, draft = null, busy = false, knownRoom = null, generation = 0, verifiedId = '', inboxGrant = null
  let historyGrant = null, profilePeerGrant = null, chatAttempts = []
  const recentChat = new Map(), officialSeen = new Map()
  let officialReceipt=null, lastOfficialCheck=0
  function invalidate() { ++generation; verifiedId=''; contacts = draft = knownRoom = inboxGrant = historyGrant = profilePeerGrant = officialReceipt = null; return {ok:true} }
  async function single(operation) {
    if (busy) return denied('busy')
    busy = true
    try { return await operation() } finally { busy = false }
  }
  async function accountSession() {
    try {
      const session = openSession()
      if (typeof session !== 'function') return denied('needs_login')
      const reply = await session('login')
      const data = reply?.data
      if (!okBody(data)) return denied('needs_login')
      const account = person(data.profile,'当前网易云账号')
      if (!account) return denied('needs_login')
      if (verifiedId && verifiedId !== account.id) contacts = draft = knownRoom = inboxGrant = historyGrant = profilePeerGrant = officialReceipt = null
      verifiedId=account.id
      return {ok:true,account,session}
    } catch { return unavailable() }
  }
  async function fetchDirection(session, kind, me) {
    const people = new Map()
    const field = kind === 'follows' ? 'follow' : 'followeds'
    for (let p = 0; p < maxPages; p++) {
      const reply = await session(kind,{uid:me,offset:p*pageSize,limit:pageSize})
      if (!okBody(reply) || !Array.isArray(reply[field]) || reply[field].length > pageSize) throw Error('list')
      const list = reply[field]
      let fresh = 0
      for (const raw of list) {
        const item = person(raw,'',true)
        if (item && !people.has(item.id)) {
          people.set(item.id,item)
          fresh++
        }
      }
      const more = typeof reply.more === 'boolean' ? reply.more : list.length === pageSize
      if (!more) return {people,partial:false}
      if (!list.length || (p && !fresh)) return {people,partial:true}
    }
    return {people,partial:true}
  }
  const listCurrent = who => contacts && contacts.accountId === who && contacts.expiresAt > now()
  const sourceCurrent = source => source && (source===inboxGrant||source===profilePeerGrant) && source.until>now()
  function scopeFor(owner,peerId){
    if(inboxGrant?.owner===owner&&sourceCurrent(inboxGrant)){
      const thread=inboxGrant.peers.get(peerId)
      if(thread)return {source:inboxGrant,peer:thread.peer}
    }
    if(profilePeerGrant?.owner===owner&&sourceCurrent(profilePeerGrant)&&profilePeerGrant.peer.id===peerId)
      return {source:profilePeerGrant,peer:profilePeerGrant.peer}
    return null
  }
  async function readThread(auth, scope,g){
    const {source,peer}=scope
    try{
      const body=await auth.session('history',{uid:peer.id})
      if(g!==generation||!sourceCurrent(source))return denied('contacts_stale')
      if(!okBody(body)||!Array.isArray(body.msgs)||body.msgs.length>45)return denied('inbox_unavailable')
      const rows=body.msgs.flatMap(raw=>{
        const from=person(raw?.fromUser),mine=from?.id===auth.account.id
        if(from&&!mine&&from.id!==peer.id)return []
        return [messageSummary(raw,mine,from?.id===peer.id)]
      })
      historyGrant={source,owner:auth.account.id,peer:peer.id,until:source.until}
      return {ok:true,account:auth.account,peer,rows,more:body.more===true}
    }catch{return denied('inbox_unavailable')}
  }
  return {
    invalidate,
    loadContacts: (refresh = false) => single(async()=>{
      const g = generation
      const auth = await accountSession()
      if (g !== generation) return denied('contacts_stale')
      if (!auth.ok) { invalidate(); return auth }
      if (refresh !== true && listCurrent(auth.account.id)) return {ok:true,account:auth.account,
        friends:contacts.friends,partial:contacts.partial,validForMs:Math.max(0,contacts.expiresAt-now())}
      if (knownRoom?.accountId !== auth.account.id) knownRoom = null
      contacts = draft = null
      try {
        const [left,right] = await Promise.all([
          fetchDirection(auth.session,'follows',auth.account.id),
          fetchDirection(auth.session,'followers',auth.account.id),
        ])
        if (g !== generation) return denied('contacts_stale')
        const friends = [...left.people.values()].filter(t=>t.id !== auth.account.id && right.people.has(t.id))
          .map(t=>t.avatarUrl || !right.people.get(t.id).avatarUrl ? t : {...t,avatarUrl:right.people.get(t.id).avatarUrl})
        const partial = left.partial||right.partial
        contacts = {accountId:auth.account.id,people:new Map(friends.map(t=>[t.id,t])),friends,partial,expiresAt:now()+CONTACT_TTL}
        return {ok:true,account:auth.account,friends,partial,validForMs:CONTACT_TTL}
      } catch { return denied('list_unavailable') }
    }),
    inbox: () => single(async()=>{
      historyGrant=null
      const g=generation, auth=await accountSession()
      if(g!==generation)return denied('contacts_stale')
      if(!auth.ok){inboxGrant=null;return auth}
      try{
        const body=await auth.session('inbox')
        if(g!==generation)return denied('contacts_stale')
        if(!okBody(body)||!Array.isArray(body.msgs)||body.msgs.length>40)return denied('inbox_unavailable')
        const peers=new Map()
        for(const raw of body.msgs){
          const from=person(raw?.fromUser,'',true), to=person(raw?.toUser,'',true)
          const mine=from?.id===auth.account.id
          const peer=(mine?to:from)||person(raw?.user,'',true)
          if(!peer||peer.id===auth.account.id||peers.has(peer.id))continue
          peers.set(peer.id,{peer,...messageSummary(raw,mine,!!from)})
        }
        inboxGrant={owner:auth.account.id,peers,until:now()+CONTACT_TTL}
        return {ok:true,account:auth.account,threads:[...peers.values()],more:body.more===true}
      }catch{return denied('inbox_unavailable')}
    }),
    history: peerId => single(async()=>{
      historyGrant=null
      const g=generation, auth=await accountSession()
      if(g!==generation)return denied('contacts_stale')
      if(!auth.ok)return auth
      const scope=scopeFor(auth.account.id,asId(peerId))
      return scope ? readThread(auth,scope,g) : denied('contacts_stale')
    }),
    openPeer: rawPeerId => single(async()=>{
      historyGrant=null
      const peerId=asId(rawPeerId)
      if(!peerId)return denied('peer_not_authorized')
      const g=generation,auth=await accountSession()
      if(g!==generation)return denied('contacts_stale')
      if(!auth.ok)return auth
      if(peerId===auth.account.id)return denied('peer_not_authorized')
      const existing=scopeFor(auth.account.id,peerId)
      if(existing)return readThread(auth,existing,g)
      try{
        const mutual=listCurrent(auth.account.id)&&contacts.people.get(peerId)
        const peer=mutual || (await fetchDirection(auth.session,'follows',auth.account.id)).people.get(peerId)
        if(g!==generation)return denied('contacts_stale')
        if(!peer)return denied('peer_not_authorized')
        profilePeerGrant={owner:auth.account.id,peer,until:now()+CONTACT_TTL}
        return readThread(auth,{source:profilePeerGrant,peer},g)
      }catch{return denied('list_unavailable')}
    }),
    sendChatText: (rawPeer,rawText,rawOwner) => single(async()=>{
      const peer=asId(rawPeer), owner=asId(rawOwner), text=normalizeNetEaseChatText(rawText)
      if(!peer||!owner||peer===owner||!text)return denied('invalid_message')
      const g=generation, grant=historyGrant
      if(!grant||grant.peer!==peer||grant.owner!==owner||!sourceCurrent(grant.source)||grant.until<=now())
        return denied('contacts_stale')
      const auth=await accountSession()
      if(g!==generation||historyGrant!==grant||!sourceCurrent(grant.source)||grant.until<=now())return denied('contacts_stale')
      if(!auth.ok){historyGrant=null;return auth}
      if(auth.account.id!==owner)return denied('contacts_stale')
      const time=now()
      const fingerprint=createHash('sha256').update(JSON.stringify([owner,peer,text])).digest('hex')
      for(const [hash,recent] of recentChat)if(recent.until<=time)recentChat.delete(hash)
      if(recentChat.has(fingerprint))return denied(recentChat.get(fingerprint).reason)
      chatAttempts=chatAttempts.filter(t=>time-t<60000)
      if(chatAttempts.length>=MAX_CHAT_PER_MINUTE||chatAttempts.some(t=>time-t<CHAT_COOLDOWN_MS))
        return denied('rate_limited')
      chatAttempts.push(time)
      // The fingerprint is in-memory only and contains no cleartext. An
      // ambiguous outcome must not turn a double click into a second PM.
      recentChat.set(fingerprint,{reason:'send_unknown',until:time+UNKNOWN_TTL_MS})
      try{
        const sent=await auth.session('chat_text',{user_ids:peer,msg:text})
        if(okBody(sent)){
          recentChat.set(fingerprint,{reason:'rate_limited',until:now()+2000})
          return {ok:true}
        }
        const status=Number(sent?.code)
        if(Number.isInteger(status)&&status>=400&&status<500){
          recentChat.delete(fingerprint)
          return denied(status===429?'rate_limited':'send_rejected')
        }
      }catch{}
      recentChat.set(fingerprint,{reason:'send_unknown',until:now()+UNKNOWN_TTL_MS})
      return denied('send_unknown')
    }),
    checkOfficialInvite: () => single(async()=>{
      const g=generation, when=now()
      if(lastOfficialCheck&&when-lastOfficialCheck<3500)return denied('rate_limited')
      lastOfficialCheck=when
      const auth=await accountSession()
      if(g!==generation)return denied('contacts_stale')
      if(!auth.ok)return auth
      try{
        // A foreground, user-initiated check only. Discard regular messages
        // and never use this capability for RIKA invitation delivery.
        const body=await auth.session('inbox')
        if(g!==generation)return denied('contacts_stale')
        const raw=body?.msgs??body?.data?.msgs
        if(!okBody(body)||!Array.isArray(raw)||raw.length>40)return denied('inbox_unavailable')
        const moment=now()
        for(const [key,until] of officialSeen)if(until<=moment)officialSeen.delete(key)
        const best=raw.map(row=>{
          const payload=officialCard(row,auth.account.id,moment),sender=person(row?.fromUser)
          if(!payload||!sender)return null
          return {payload,sender,key:auth.account.id+'|'+payload.room+'|'+sender.id}
        }).filter(row=>row&&!officialSeen.has(row.key)).sort((a,b)=>b.payload.at-a.payload.at)[0]
        if(!best){officialReceipt=null;return {ok:true,invite:null}}
        const id=random()
        officialReceipt={...best,id,owner:auth.account.id}
        return {ok:true,invite:{id,sender:best.sender.name,expires:best.payload.expires}}
      }catch{return denied('inbox_unavailable')}
    }),
    decideOfficialInvite: (id,accept) => single(async()=>{
      const receipt=officialReceipt
      if(typeof id!=='string'||typeof accept!=='boolean'||!receipt||receipt.id!==id||receipt.payload.expires<=now())
        return denied('invite_expired')
      officialReceipt=null
      officialSeen.set(receipt.key,receipt.payload.expires)
      while(officialSeen.size>40)officialSeen.delete(officialSeen.keys().next().value)
      if(!accept)return {ok:true}
      const g=generation, auth=await accountSession()
      const fresh=()=>g===generation&&receipt.payload.expires>now()
      if(!fresh())return denied('invite_expired')
      if(!auth.ok)return auth
      if(auth.account.id!==receipt.owner)return denied('contacts_stale')
      const payload=receipt.payload
      const sameRoom=body=>okBody(body)&&body.data?.inRoom===true&&body.data.roomInfo?.roomId===payload.room
      try{
        // Don't overwrite another official room the account is currently in.
        const before=await auth.session('status')
        if(!fresh())return denied('invite_expired')
        if(!okBody(before)||typeof before.data?.inRoom!=='boolean')return denied('accept_unavailable')
        if(before.data.inRoom)return sameRoom(before)?{ok:true,...(payload.link?{url:payload.link}:{})}:denied('active_room')
        const joined=await auth.session('official_accept',{roomId:payload.room,inviterId:payload.inviter})
        const room=joined?.data?.roomInfo?.roomId
        if(!okBody(joined))return denied(joined&&Number(joined.code)>=400&&Number(joined.code)<500?'accept_rejected':'accept_unknown')
        if(room!==payload.room){
          if(room||!sameRoom(await auth.session('status')))return denied('accept_unknown')
        }
        if(!fresh())return denied('accept_unknown')
        return {ok:true,...(payload.link?{url:payload.link}:{})}
      }catch{return denied('accept_unknown')}
    }),
    createInvite: songId => single(async()=>{
      if (typeof songId !== 'string' || !asId(songId)) return denied('invalid_song')
      const g = generation
      const auth = await accountSession()
      if (g !== generation) return denied('contacts_stale')
      if (!auth.ok) { invalidate(); return auth }
      try {
        const status = await auth.session('status')
        if (g !== generation) return denied('contacts_stale')
        if (!okBody(status) || typeof status.data?.inRoom !== 'boolean') return denied('create_unavailable')
        if (status.data.inRoom) {
          const info = status.data.roomInfo
          const confirmed = info?.roomId && ((knownRoom?.accountId === auth.account.id && knownRoom.roomId === info.roomId) ||
            asId(info.creatorId ?? info.ownerId ?? info.inviterId) === auth.account.id)
          if (!confirmed) return denied('active_room')
          const link = makeInvite(info.roomId,auth.account.id,asId(info.songId) || songId)
          return link ? {ok:true,link,reused:true} : denied('active_room')
        }
        const created = await auth.session('create')
        if (g !== generation) return denied('contacts_stale')
        if (!okBody(created)) return denied('create_unavailable')
        const roomId = created.data?.roomInfo?.roomId
        const link = makeInvite(roomId,auth.account.id,songId)
        if (link) knownRoom = {accountId:auth.account.id,roomId}
        return link ? {ok:true,link} : denied('create_unavailable')
      } catch { return denied('create_unavailable') }
    }),
    prepareMessage: (friendId,raw) => single(async()=>{
      draft = null
      const invite = parseInvite(raw)
      if (!invite) return denied('invalid_invite')
      const g = generation
      const auth = await accountSession()
      if (g !== generation) return denied('contacts_stale')
      if (!auth.ok) { invalidate(); return auth }
      if (invite.inviterId !== auth.account.id) return denied('other_inviter')
      const friend = typeof friendId === 'string' && listCurrent(auth.account.id) && contacts.people.get(friendId)
      if (!friend) return denied('contacts_stale')
      const text = '想和你一起听歌，打开这个网易云音乐邀请链接加入：\n' + invite.url
      const shown = {id:random(),friend,link:invite.url,text}
      draft = {shown,accountId:auth.account.id,expiresAt:now()+DRAFT_TTL}
      return {ok:true,draft:shown}
    }),
    sendMessage: id => single(async()=>{
      if (typeof id !== 'string' || !draft || draft.shown.id !== id || draft.expiresAt <= now())
        return denied('draft_expired')
      const approved = draft
      draft = null // consume before the network request; never auto-resend after timeout
      const g = generation
      const auth = await accountSession()
      if (g !== generation) return denied('contacts_stale')
      if (!auth.ok) { invalidate(); return auth }
      if (auth.account.id !== approved.accountId || !listCurrent(auth.account.id) ||
          !contacts.people.has(approved.shown.friend.id)) return denied('contacts_stale')
      try {
        const sent = await auth.session('message',{user_ids:approved.shown.friend.id,msg:approved.shown.text})
        if (okBody(sent)) return {ok:true}
        return denied(sent && Number(sent.code) >= 400 && Number(sent.code) < 500 ? 'send_rejected' : 'send_unknown')
      } catch { return denied('send_unknown') }
    }),
  }
}

function registerNetEaseSocial({ipcMain,authorize,openSession}) {
  const social = createNetEaseSocial({openSession})
  for (const [key,method] of Object.entries({
    contacts:'loadContacts',create:'createInvite',preview:'prepareMessage',send:'sendMessage',invalidate:'invalidate',
    officialCheck:'checkOfficialInvite',officialDecide:'decideOfficialInvite',
    inbox:'inbox',history:'history',openPeer:'openPeer',chat:'sendChatText',
  })) {
    ipcMain.handle(CHANNELS[key],(event,...args)=>authorize(event) ? social[method](...args) : unavailable())
  }
  return social
}

module.exports = { createNetEaseSocial, registerNetEaseSocial, CHANNELS }
