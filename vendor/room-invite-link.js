;(function(root,factory){
  'use strict'
  if(typeof module==='object'&&module.exports) module.exports=factory(require('./rooms-client.js'))
  else root.RikaRoomInviteLink=factory(root.RikaRoomInviteSyntax)
})(typeof window==='object'?window:globalThis,function(syntax){
  'use strict'
  const scheme='rika-together'
  const prefix=scheme+'://join/?invite='
  const publicRelay=/^[a-z0-9](?:[a-z0-9-]{0,62})\.trycloudflare\.com$/i
  function canonical(raw){
    const parsed=syntax?.parseInvite(typeof raw==='string'?raw:'')
    if(!parsed)return ''
    const relay=new URL(parsed.url)
    // Native launch links may reach only the managed public relay, never a
    // user-supplied host, LAN service, URL with credentials, or alternate port.
    if(relay.protocol!=='wss:'||relay.port||!publicRelay.test(relay.hostname))return ''
    return syntax.makeInvite(parsed.url,parsed.code)
  }
  function make(raw){
    const safe=canonical(raw)
    return safe?prefix+encodeURIComponent(safe):''
  }
  function parse(raw){
    if(typeof raw!=='string'||raw.length>1400||!raw.startsWith(prefix))return ''
    try{
      const decoded=decodeURIComponent(raw.slice(prefix.length))
      return make(decoded)===raw?decoded:''
    }catch{return ''}
  }
  // Read a whole accepted link or an invite embedded in ordinary prose.
  // The heavy lifting (host/protocol/parameters) is still done by the
  // established canonical parsers. Never interpret URLs in quoted markup or
  // inside another URL, or pick a destination when the message gives two.
  function extractShared(text,neteaseParser){
    if(typeof text!=='string'||text.length>1600)return null
    const pieces=/(?:^|[\s:：“‘「『（(])((?:rika-together:\/\/|https:\/\/st\.music\.163\.com\/)[^\s<>"'“”‘’「」『』（）()]+|RIKA1[ \t\r\n]+wss:\/\/[^\s<>"'“”‘’「」『』（）()]+[ \t\r\n]+[a-f0-9]{24})(?=$|[\s。，；！.,;!”’」』）)])/gim
    const found=new Map()
    const add=(kind,value)=>{if(value)found.set(kind+'\n'+value,{kind,value})}
    for(const match of text.matchAll(pieces)){
      const value=match[1].replace(/[。，；！.,;!]+$/u,'')
      add('rika',parse(value)||canonical(value))
      add('netease',neteaseParser?.(value)?.url)
      if(found.size>1)return null
    }
    return found.values().next().value||null
  }
  function extract(text){return extractShared(text)?.value||''}
  return {scheme,make,parse,extract,extractShared,canonical}
})
