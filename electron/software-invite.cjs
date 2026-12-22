'use strict'
const {scheme,parse}=require('../vendor/room-invite-link.js')
const channels={take:'rika-rooms:take-software-invite',arrived:'rika-rooms:software-invite-arrived',association:'rika-rooms:enable-software-invites'}
function createSoftwareInviteBroker({ now=Date.now }={}){
  let current=null
  const seen=new Map()
  const ttl=5*60*1000
  return {
    capture(args){
      if(!Array.isArray(args))return false
      // Only command arguments delivered by Electron. Do not accept paths or
      // loose fragments; the canonical software link is exactly one argument.
      const raw=args.slice(0,40).find(value=>!!parse(value))
      if(!raw)return false
      const ticket=parse(raw)
      const moment=now()
      for(const [value,until] of seen)if(until<=moment)seen.delete(value)
      if(seen.has(ticket))return false
      if(seen.size>=20)seen.delete(seen.keys().next().value)
      seen.set(ticket,moment+ttl)
      current={ticket,until:moment+ttl}
      return true
    },
    take(){
      const item=current
      current=null
      return item&&item.until>now()?item.ticket:''
    },
  }
}
function registerSoftwareInvites({ipcMain,authorize,broker,enable}){
  ipcMain.handle(channels.take,event=>authorize(event)?broker.take():'')
  ipcMain.handle(channels.association,event=>authorize(event)?enable():{ok:false})
}
module.exports={scheme,channels,createSoftwareInviteBroker,registerSoftwareInvites}
