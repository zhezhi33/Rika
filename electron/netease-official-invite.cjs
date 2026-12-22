'use strict'
const {makeInvite}=require('../vendor/netease-room-invite.js')
const ID=/^[1-9]\d{0,19}$/
const ROOM=/^[a-zA-Z0-9][a-zA-Z0-9_-]{6,126}[a-zA-Z0-9]$/
const MAX_AGE=5*60*1000
const TOO_FAR_AHEAD=15000
const allowedRoute=/^(?:\/listen[-_]?together(?:\/(?:invite|invitation|accept|share|index\.html))?\/?)$/i
const validRoom=room=>typeof room==='string'&&ROOM.test(room)
const userId=value=>typeof value==='string' || Number.isSafeInteger(value) ? (ID.test(String(value))?String(value):'') : ''
function checkLink(raw){
  if(typeof raw!=='string'||raw.length>1600)return null
  // An official card has been observed with up to two encoding layers. Only
  // an explicitly recognized provider route is parsed; no raw URL is opened.
  let value=raw
  for(let i=0;i<3;i++){
    if(/[\u0000-\u0020\u007f]/.test(value))return null
    let address
    try{address=new URL(value)}catch{}
    if(address){
      const path=address.pathname
      const safeNative=address.protocol==='orpheus:'&&(
        (address.hostname==='nm'&&allowedRoute.test(path)) ||
        (address.hostname==='listentogether'&&(path===''||path==='/')))
      const safeOfficial=address.protocol==='https:'&&address.hostname==='st.music.163.com'&&
        /^\/listen-together\/share(?:\/(?:index\.html)?)?$/i.test(path)
      if(!safeNative&&!safeOfficial||address.port||address.hash||address.username||address.password)return null
      const params=address.searchParams
      if(params.getAll('roomId').length!==1||params.getAll('inviterId').length!==1||params.getAll('songId').length>1)return null
      const room=params.get('roomId'), inviter=params.get('inviterId'), song=params.get('songId')
      if(!validRoom(room)||!ID.test(inviter||'')||(song && !ID.test(song)))return null
      return {room,inviter,...(song?{link:makeInvite(room,inviter,song)}:{})}
    }
    try{const next=decodeURIComponent(value);if(next===value)return null;value=next}catch{return null}
  }
  return null
}
function officialCard(row,owner,now){
  const from=userId(row?.fromUser?.userId),to=userId(row?.toUser?.userId)
  const stamp=Number(row?.lastMsgTime??row?.time)
  if(!from||from===owner||(to&&to!==owner)||!Number.isSafeInteger(stamp)||stamp<=0||
    stamp>now+TOO_FAR_AHEAD||now-stamp>=MAX_AGE)return null
  let message=row?.lastMsg??row?.msg
  if(typeof message==='string'){
    if(message.length>8192)return null
    try{message=JSON.parse(message)}catch{return null}
  }
  if(!message||(message.type!==23&&message.type!=='23')||!message.generalMsg)return null
  const result=checkLink(message.generalMsg.nativeUrl)
  return result&&result.inviter===from ? {...result,at:stamp,expires:stamp+MAX_AGE} : null
}

module.exports={ officialCard, validRoom }
