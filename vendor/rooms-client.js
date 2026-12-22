/* RIKA Together: ephemeral trial client. No private playback credentials or audio travel over this socket. */
;(function (global) {
  'use strict'
  const LIMIT = 100
  const CODE = /^[0-9a-fA-F]{24}$/
  const OWNER_KEY = /^[0-9a-f]{48}$/
  const publicMessage = (value, fallback) => typeof value === 'string' && value.trim() ?
    value.replace(/[0-9a-f]{48}/gi, '〔已隐藏〕').replace(/[\r\n]+/g, ' ').trim().slice(0, 150) : fallback
  function endpoint(input) {
    const raw = String(input || '').trim()
    if (!raw || raw.length > 512 || /[\s?#@\\]/.test(raw)) return ''
    try {
      const u = new URL(raw)
      if (u.pathname !== '/rika-room' || u.username || u.password) return ''
      if (u.protocol === 'wss:' && /^wss:\/\//i.test(raw)) return u.href
      const literal = /^ws:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\/rika-room$/i.exec(raw)
      if (u.protocol !== 'ws:' || !literal || literal[1] !== u.hostname) return ''
      const [a, b] = u.hostname.split('.').map(Number)
      if (a !== 10 && a !== 127 && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168)) return ''
      return u.href
    } catch { return '' }
  }
  function parseInvite(input) {
    const m = /^RIKA1[ \t\r\n]+(\S+)[ \t\r\n]+(\S+)$/i.exec(String(input || '').trim())
    const url = m && endpoint(m[1])
    if (!url || !CODE.test(m[2])) return null
    return {url, code:m[2].toLowerCase()}
  }
  function makeInvite(url, code) {
    const valid = endpoint(url)
    return valid && CODE.test(code) ? 'RIKA1 ' + valid + ' ' + code : ''
  }
  function queueOf(value) {
    if (!Array.isArray(value) || value.length > LIMIT) return null
    const out = []
    for (const track of value) {
      if (!track || !['netease','qq'].includes(track.source)) return null
      const id = String(track.id ?? '')
      const mid = String(track.mid ?? '')
      if ((!id && !mid) || id.length>100 || mid.length>100) return null
      const item = {source:track.source, id, name:String(track.name || '未知歌曲').slice(0,160)}
      if (mid) item.mid = mid
      if (track.artist) item.artist = String(track.artist).slice(0,160)
      if (track.album) item.album = String(track.album).slice(0,160)
      if (Number.isFinite(track.dur) && track.dur>=0) item.dur = Math.min(track.dur,86400)
      out.push(item)
    }
    return out
  }
  function roomState(v) {
    if (!v || !Number.isSafeInteger(v.seq) || v.seq<0 || !Number.isFinite(v.at) ||
        !Number.isFinite(v.position) || v.position<0 || typeof v.playing!=='boolean') return null
    const queue = queueOf(v.queue)
    if (!queue || !Number.isInteger(v.index) || (queue.length ? v.index<0 || v.index>=queue.length : v.index!==-1)) return null
    return {seq:v.seq,queue,index:v.index,playing:v.playing,position:v.position,at:v.at}
  }
  function commandOf(x) {
    if (!x || typeof x!=='object') return null
    if (x.type==='select') {
      const queue=queueOf(x.queue)
      if (!queue?.length || !Number.isInteger(x.index)||x.index<0||x.index>=queue.length) return null
      return {type:x.type,queue,index:x.index}
    }
    if (x.type==='skip' && (x.delta===1 || x.delta===-1)) return {type:x.type,delta:x.delta}
    if (x.type==='play' && typeof x.playing==='boolean') return {type:x.type,playing:x.playing}
    if (x.type==='seek' && Number.isFinite(x.position) && x.position>=0) return {type:x.type,position:Math.min(x.position,86400)}
    if (x.type==='ended' && Number.isSafeInteger(x.seq) && x.seq>=0) return {type:x.type,seq:x.seq}
    return null
  }

  function createTransport(env) {
    const activeListeners = new Set(), leaveListeners = new Set(), uiListeners = new Set()
    let socket = null, request = null, current = null, everJoined = false, memberCount = 0
    let phase = 'idle', message = '', clockOffset = 0, samples = [], pendingPings = new Map()
    let connectTimer, pingTimer, retryTimer, reconnectUntil = 0, attempts = 0, lastPong = 0
    const clock = env.now
    const publish = (listeners,...args) => {
      for (const fn of listeners) { try {fn(...args)} catch (err) { env.report?.(err) } }
    }
    const ui = () => ({phase,message,members:memberCount,code:everJoined ? request?.code : '',url:everJoined ? request?.url : '',created:!!request?.created})
    const notify = () => publish(uiListeners,ui())
    function retire() {
      env.clearTimeout(connectTimer);env.clearTimeout(retryTimer);env.clearInterval(pingTimer)
      connectTimer=retryTimer=pingTimer=null
      pendingPings.clear()
      const old=socket
      socket=null
      try{old?.close()}catch{}
    }
    function reset(reason = '', failed = false) {
      const wasJoined=everJoined
      retire();request=current=null;everJoined=false;memberCount=0
      samples=[];clockOffset=0;reconnectUntil=attempts=0
      phase=failed ? 'error' : 'idle';message=reason
      notify()
      if(wasJoined)publish(leaveListeners,reason)
    }
    function sendRaw(obj,to=socket) {
      if (!to || to.readyState!==1) return false
      try { to.send(JSON.stringify(obj)); return true } catch { return false }
    }
    const initialError = () => request?.createKey
      ? '临时地址已通过本机验证，但 RIKA 未能进入房间。请重试，或使用自有中继。'
      : '未连上公网房间。请确认创建者的 RIKA 仍开着，或请对方重新发送邀请。'
    function disconnect(reason) {
      const wasConnected = phase === 'joined'
      retire()
      const now=clock()
      if (!request || !everJoined) {
        if(request?.initialUntil && now<request.initialUntil) {
          phase='connecting';message='正在重试连接公网房间…';notify()
          retryTimer=env.setTimeout(open,Math.min(1800,350*2**Math.min(attempts++,3)))
        } else reset(request?.remote ? initialError() : (reason || '无法连接房间，请检查地址。'),true)
        return
      }
      if (!reconnectUntil) reconnectUntil=now+14000
      if (now>=reconnectUntil) { reset('重新连接失败，已离开房间。',true);return }
      phase='reconnecting';message='连接中断，正在重新连接…';notify()
      if(wasConnected && current)publish(activeListeners,current,{connected:false})
      retryTimer=env.setTimeout(open,Math.min(2600,400*2**Math.min(attempts++,3)))
    }
    function ping(to) {
      const sent=clock()
      if(pendingPings.size>=5) pendingPings.delete(pendingPings.keys().next().value)
      if(sendRaw({type:'ping',sent},to))pendingPings.set(sent,sent)
    }
    function clockSample(data) {
      if(!pendingPings.has(data.sent) || !Number.isFinite(data.serverNow))return false
      const started=pendingPings.get(data.sent)
      pendingPings.delete(data.sent)
      const elapsed=clock()-started
      if(elapsed<0 || elapsed>10000)return false
      lastPong=clock()
      samples.push({elapsed,offset:data.serverNow-(started+elapsed/2)})
      if(samples.length>12)samples.shift()
      const best=samples.slice().sort((a,b)=>a.elapsed-b.elapsed).slice(0,4).map(v=>v.offset).sort((a,b)=>a-b)
      const i=best.length>>1
      clockOffset=best.length%2 ? best[i] : (best[i-1]+best[i])/2
      return true
    }
    function receive(data,to,handshake) {
      if (!data || typeof data!=='object') return
      if (data.type==='pong') {
        if(clockSample(data))handshake()
        return
      }
      if(data.type==='error'){
        const detail=publicMessage(data.message,'服务器未接受请求。')
        if(phase==='joined'){message=detail;notify()}
        else if(everJoined && ['full','room_full'].includes(data.code))disconnect(detail)
        else reset(detail,true)
        return
      }
      if(data.type!=='joined' && data.type!=='state')return
      const state=roomState(data.state)
      if(!state)return
      if(data.type==='joined'){
        if(phase==='joined'||typeof data.code!=='string'||!CODE.test(data.code)||!request||(!samples.length))return
        env.clearTimeout(connectTimer)
        if(request.code && data.code.toLowerCase()!==request.code.toLowerCase()){reset('中继返回了不同的房间。',true);return}
        request.code=data.code.toLowerCase()
        request.createKey=''
        request.initialUntil=0
        everJoined=true
        phase='joined';reconnectUntil=attempts=0
      }else if(phase!=='joined')return
      if(current && state.seq < current.seq)return
      memberCount=Array.isArray(data.members) ? Math.min(2,data.members.length) :
        Number.isInteger(data.members) ? Math.max(1,Math.min(2,data.members)) : memberCount||1
      current=state;message='';notify()
      publish(activeListeners,state,{connected:true})
    }
    function open() {
      if(!request)return
      if(reconnectUntil && clock()>=reconnectUntil){reset('重新连接失败，已离开房间。',true);return}
      if(request.initialUntil && clock()>=request.initialUntil){reset(initialError(),true);return}
      let to
      try {to=env.connect(request.url)} catch {disconnect('房间地址无法连接。');return}
      socket=to
      let sentHandshake=false
      const remote=request.remote
      const loginWait=remote ? 8500 : 6000
      connectTimer=env.setTimeout(()=>{
        if(socket===to)disconnect(remote ? initialError() : '房间连接超时，请确认在同一局域网。')
      },Math.min(loginWait,reconnectUntil || request.initialUntil ? Math.max(1,(reconnectUntil || request.initialUntil)-clock()) : loginWait))
      to.addEventListener('open',()=>{
        if(socket!==to)return
        lastPong=clock()
        ping(to)
        pingTimer=env.setInterval(()=>{
          if(socket!==to)return
          if(clock()-lastPong>11000){disconnect('连接已超时。');return}
          ping(to)
        },4000)
      })
      to.addEventListener('message',event=>{
        if(socket!==to||typeof event.data!=='string'||event.data.length>262144)return
        let raw
        try{raw=JSON.parse(event.data)}catch{return}
        receive(raw,to,()=>{
          if(sentHandshake||socket!==to||!request)return
          sentHandshake=true
          const obj=request.code ? {type:'join',code:request.code} : request.createKey ?
            {type:'create',createKey:request.createKey} : {type:'create'}
          sendRaw(obj,to)
        })
      })
      to.addEventListener('close',()=>{if(socket===to)disconnect('连接已关闭，请检查地址和主机。')})
      to.addEventListener('error',()=>{if(socket===to)disconnect('无法连接房间，请检查主机、防火墙和网络。')})
    }
    function begin(target,created=false) {
      if(request)return false
      const url=endpoint(target?.url),code=target?.code
      const createKey=target?.createKey || ''
      if(!url || (!created&&!CODE.test(code)) || (createKey&&(typeof createKey!=='string'||!created||!url.startsWith('wss:')||!OWNER_KEY.test(createKey))))return false
      const remote=url.startsWith('wss:')
      request={url,code:created?'':code,created,createKey,remote,initialUntil:remote ? clock()+20000 : 0}
      phase='connecting';message='正在连接…';notify();open()
      return true
    }
    return {
      inRoom:()=>everJoined,
      serverNow:()=>clock()+clockOffset,
      send(obj){const cmd=commandOf(obj);return !!(phase==='joined' && cmd && sendRaw(cmd))},
      onState(fn){activeListeners.add(fn);if(everJoined&&current)fn(current,{connected:phase==='joined'});return()=>activeListeners.delete(fn)},
      onLeave(fn){leaveListeners.add(fn);return()=>leaveListeners.delete(fn)},
      onUI(fn){uiListeners.add(fn);fn(ui());return()=>uiListeners.delete(fn)},
      begin, getUI:ui,
      leave(){if(phase==='joined')sendRaw({type:'leave'});reset()},
      reconnect(){if(phase!=='reconnecting'||!request)return;retire();open()}
    }
  }

  if(typeof module==='object' && module.exports){module.exports={endpoint,parseInvite,makeInvite,createTransport};return}
  const origin=Date.now()-performance.now()
  const together=createTransport({
    now:()=>origin+performance.now(),connect:url=>new WebSocket(url),
    setTimeout:global.setTimeout.bind(global),clearTimeout:global.clearTimeout.bind(global),
    setInterval:global.setInterval.bind(global),clearInterval:global.clearInterval.bind(global),
    report:()=>console.warn('RIKA Together callback failed.')
  })
  global.RikaRoomInviteSyntax={parseInvite,makeInvite}
  global.RikaTogether={
    inRoom:together.inRoom, send:together.send, serverNow:together.serverNow,
    onState:together.onState, onLeave:together.onLeave,
    onPresence(listener){ return together.onUI(({phase,members})=>listener({phase,members})) }
  }
  global.addEventListener('DOMContentLoaded',()=>{
    const el=id=>document.getElementById(id)
    const panel=el('rikaRoomDialog')
    if(!panel)return

    const native=global.rikaRooms
    let host=null, pending=null, stopping=null, providerMessage=null
    const ready=info=>info.phase==='idle'||info.phase==='error'
    const stopNative=kind=>Promise.resolve().then(()=>kind==='remote' ? native?.stopRemote?.() : native?.stopLan?.()).catch(()=>{})
    function stopHost() {
      if(!host)return
      const old=host
      host=null
      const task=stopNative(old.kind)
      stopping=task
      task.finally(()=>{if(stopping===task){stopping=null;render(together.getUI())}})
    }
    const status=(txt,isError=false)=>{
      const out=el('roomStatus');out.textContent=txt
      out.toggleAttribute('data-error',isError)
    }
    function updateInvite(info) {
      const sel=el('roomLanAddress'), out=el('roomInvite')
      const target=sel.value||info.url
      out.value=makeInvite(target,info.code)
      el('roomCopySoftware').hidden=!host||!global.RikaRoomInviteLink?.make(out.value)
    }
    function render(info) {
      const connected=info.phase==='joined'||info.phase==='reconnecting'
      const idle=ready(info)
      if(idle&&!pending)stopHost()
      const locked=!idle||!!pending||!!stopping
      el('roomLobby').hidden=connected
      el('roomActive').hidden=!connected
      el('roomCancelConnect').hidden=!pending&&info.phase!=='connecting'
      el('roomCancelConnect').disabled=!!pending?.cancelled
      el('roomCreateAutomatic').disabled=locked||!native?.startRemote
      el('roomCreate').disabled=locked||!native?.startLan
      el('roomJoin').disabled=el('roomCreateRemote').disabled=locked
      el('roomReconnect').hidden=info.phase!=='reconnecting'
      const waitText=pending?.cancelled ? '正在取消…' : pending?.kind==='remote' ? '正在申请并验证临时地址，可以随时取消…' :
        pending ? '正在启动局域网房间…' : ''
      status(waitText || providerMessage?.text || info.message || (connected ? '房间已连接 · ' + info.members+'/2 人' : '未加入房间'),
        !waitText && (!!providerMessage?.error || info.phase==='error'))
      el('roomSoftwareOptions').hidden=!native?.enableSoftwareInvites
      if(connected){
        const choices=host?.urls?.length ? host.urls : [info.url]
        const sel=el('roomLanAddress'), prev=sel.value
        if(sel.options.length!==choices.length || choices.some((u,i)=>sel.options[i]?.value!==u)){
          sel.replaceChildren(...choices.map(url=>{
            const opt=document.createElement('option');opt.value=url;opt.textContent=new URL(url).hostname;return opt
          }))
          if(choices.includes(prev))sel.value=prev
        }
        el('roomLanAddressRow').hidden=choices.length<2
        el('roomLoopback').hidden=!(host?.kind==='lan' && !host.lan)
        el('roomHostHint').hidden=!host
        if(host)el('roomHostHint').textContent=host.kind==='remote' ?
          '临时异地地址不保证所有网络均可连接。请保持创建者的 RIKA 打开；离开后隧道关闭。' :
          '这是局域网房间。请保持主机的 RIKA 打开；主机离开会结束房间。'
        updateInvite(info)
      } else {
        el('roomInvite').value=''
        el('roomLanAddress').replaceChildren()
      }
    }
    together.onUI(render)
    function cancelStarting(){
      if(pending&&!pending.cancelled){
        pending.cancelled=true
        pending.cancelJob=stopNative(pending.kind)
        render(together.getUI())
      }else if(together.getUI().phase==='connecting')together.leave()
    }
    el('roomClose').addEventListener('click',()=>{cancelStarting();panel.close()})
    panel.addEventListener('cancel',cancelStarting)
    panel.addEventListener('close',cancelStarting)
    el('roomCancelConnect').addEventListener('click',cancelStarting)
    global.RikaTogether.disconnect=()=>{providerMessage=null;together.leave();stopHost()}
    el('roomLeave').addEventListener('click',()=>global.RikaTogether.disconnect())
    el('roomReconnect').addEventListener('click',()=>together.reconnect())
    el('roomLanAddress').addEventListener('change',()=>updateInvite(together.getUI()))
    if(!native?.startLan || !native?.startRemote)el('roomNativeHint').hidden=false

    async function startHost(kind) {
      const remote=kind==='remote'
      if(!ready(together.getUI())||pending||stopping||!(remote ? native?.startRemote : native?.startLan))return
      const op={kind,cancelled:false,cancelJob:null}
      pending=op;providerMessage=null;render(together.getUI())
      let started=false
      try{
        const result=await (remote ? native.startRemote() : native.startLan())
        started=!!result?.ok
        if(op.cancelled){await op.cancelJob;if(started)await stopNative(kind);return}
        const url=endpoint(result?.url)
        if(!started||!url||!url.startsWith(remote?'wss:':'ws:')||
            (remote&&(typeof result.createKey!=='string'||!OWNER_KEY.test(result.createKey)))){
          throw Error(publicMessage(result?.message,remote?'无法启动临时隧道，请稍后重试。':'无法启动局域网房间。'))
        }
        const urls=remote ? [url] :
          [...new Set([...(Array.isArray(result.urls)?result.urls:[]),url].map(endpoint).filter(x=>x&&x.startsWith('ws:')))]
            .sort((a,b)=>Number(new URL(a).hostname.startsWith('127.'))-Number(new URL(b).hostname.startsWith('127.')))
        host={kind,urls,lan:!remote&&result.lan!==false&&!new URL(urls[0]).hostname.startsWith('127.')}
        pending=null
        if(!together.begin(remote?{url,createKey:result.createKey}:{url},true))throw Error('房间正在连接，请稍后。')
      }catch(err){
        if(op.cancelled)await op.cancelJob
        else {
          if(host)stopHost()
          else if(started)await stopNative(kind)
          providerMessage={text:publicMessage(err?.message,remote?'无法启动临时隧道。':'无法启动局域网房间。'),error:true}
        }
      }finally{
        if(pending===op)pending=null
        if(op.cancelled)providerMessage={text:'已取消创建。',error:false}
        render(together.getUI())
      }
    }

    el('roomCreateAutomatic').addEventListener('click',()=>{void startHost('remote')})
    el('roomCreate').addEventListener('click',()=>{void startHost('lan')})
    el('roomRelayForm').addEventListener('submit',event=>{
      event.preventDefault()
      if(pending||stopping||!ready(together.getUI()))return
      const url=endpoint(el('roomRelayUrl').value)
      if(!url?.startsWith('wss:')){status('请输入有效的 wss://…/rika-room 中继地址。',true);return}
      providerMessage=null
      if(together.begin({url},true))el('roomRelayUrl').value=''
    })
    function requestJoin(raw){
      if(pending||stopping||!ready(together.getUI()))return false
      const invite=parseInvite(global.RikaRoomInviteLink?.parse(raw)||raw)
      if(!invite){status('请粘贴完整的软件邀请或 RIKA1 邀请码。',true);return false}
      providerMessage=null
      if(!together.begin(invite))return false
      el('roomInvitation').value=''
      return true
    }
    global.RikaTogether.canJoin=()=>!pending&&!stopping&&ready(together.getUI())
    global.RikaTogether.requestJoin=requestJoin
    global.RikaTogether.softwareInviteForMessage=()=>{
      const info=together.getUI()
      if(host?.kind!=='remote'||info.phase!=='joined'||!together.inRoom())return ''
      return global.RikaRoomInviteLink?.make(makeInvite(info.url,info.code))||''
    }
    global.RikaTogether.prepareSoftwareInvitation=()=>{
      global.RikaTogetherPopup?.open('rika')
      if(!host||!together.inRoom()){
        status(together.inRoom()?'只有创建者可以发软件邀请。':'请先创建异地房间，再发送软件邀请。');return
      }
      const link=global.RikaRoomInviteLink?.make(el('roomInvite').value)
      if(!link){status('此房间请用「复制邀请码」，让听友粘贴加入。');return}
      void copySoftwareInvite(link)
    }
    async function copySoftwareInvite(link){
      try {
        await navigator.clipboard.writeText(link)
        status('软件邀请已复制。分享给对方后，打开或粘贴到 RIKA 即可。')
      }catch{
        const input=el('roomInvite');input.value=link;input.focus();input.select()
        status('软件邀请已选中，请按 Ctrl+C 后分享。')
      }
    }
    el('roomCopySoftware').addEventListener('click',()=>global.RikaTogether.prepareSoftwareInvitation())
    el('roomEnableSoftwareInvite').addEventListener('click',async(event)=>{
      const button=event.currentTarget
      button.disabled=true
      try{
        const result=await native?.enableSoftwareInvites?.()
        status(result?.ok?'此版本现在可以打开软件邀请。':result?.reason==='already_associated'?
          '当前已有其他版本打开 RIKA 邀请。可在系统默认应用中更改，也可以直接粘贴加入。':result?.reason==='isolated'?'隔离测试版不修改系统关联，仍可粘贴邀请加入。':'未能启用邀请链接。仍可在 RIKA 里粘贴加入。',!result?.ok)
      }catch{status('未能启用邀请链接。仍可在 RIKA 里粘贴加入。',true)}
      finally{button.disabled=false}
    })
    el('roomJoinForm').addEventListener('submit',event=>{
      event.preventDefault()
      if(!global.RikaTogether.canJoin())return
      const field=el('roomInvitation'),raw=field.value.trim()
      const software=global.RikaRoomInviteLink?.parse(raw)
      if(software){
        if(global.RikaSoftwareInvite?.offer?.(software)){field.value='';panel.close();return}
        // If the popup is unavailable, don't silently skip its confirmation.
        field.value=software
        status('邀请已读取。请再次点击「加入」确认连接。')
        return
      }
      requestJoin(raw)
    })
    el('roomCopy').addEventListener('click',async()=>{
      const input=el('roomInvite')
      const invite=makeInvite(el('roomLanAddress').value||together.getUI().url,together.getUI().code)
      if(!invite)return
      input.value=invite
      try { await navigator.clipboard.writeText(invite);status('邀请码已复制。对方可在 RIKA 里粘贴加入。') }
      catch { input.focus();input.select();status('无法读取剪贴板权限，请手动复制选中的邀请。') }
    })
  })
})(typeof window==='object'?window:globalThis)
