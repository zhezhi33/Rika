;((w)=>{
  'use strict'
  const key='rika-room-history-v1', limit=20, dayMs=86400000
  w.addEventListener('DOMContentLoaded',()=>{
    const el=id=>document.getElementById(id)
    const api=w.RikaTogether
    const button=el('roomPresenceBtn'),dlg=el('roomPresenceDialog'),history=el('roomPresenceHistory')
    if(!api?.onPresence||!button||!dlg||!history)return
    const roomHistory=el('roomHistory'),leave=el('roomPresenceLeave'),amll=el('roomPresenceAmllBtn')
    const selves=[el('roomPresenceSelf'),el('roomPresenceAmllSelf')].filter(Boolean),peers=[el('roomPresencePeer'),el('roomPresenceAmllPeer')].filter(Boolean)
    const originalButton=el('playerTogetherBtn')
    let view={phase:'idle',members:0}, session=null, timer=0
    const valid=r=>r&&Number.isSafeInteger(r.at)&&r.at>0&&r.at<=Date.now()+1000&&
      Number.isSafeInteger(r.ms)&&r.ms>0&&r.ms<=7*dayMs
    function read(){
      try{
        const raw=w.localStorage.getItem(key)||'[]'
        if(raw.length>8192)return []
        const data=JSON.parse(raw)
        return (Array.isArray(data)?data:[]).slice(0,limit).filter(valid).map(r=>({at:r.at,ms:r.ms}))
      }catch{return []}
    }
    let past=read()
    function keep(row){
      if(!valid(row))return
      past=[row,...past].slice(0,limit)
      try{w.localStorage.setItem(key,JSON.stringify(past))}catch{}
    }
    const clocks=()=>w.performance.now()
    const isActive=()=>view.phase==='joined'||view.phase==='reconnecting'
    const duration=ms=>{
      const seconds=Math.floor(Math.max(0,ms)/1000)
      const h=Math.floor(seconds/3600),m=Math.floor(seconds/60)%60,s=seconds%60
      return h?h+' 小时 '+m+' 分钟':m?m+' 分钟 '+s+' 秒':s+' 秒'
    }
    const when=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
    function total(now=clocks()){
      return session?Math.min(7*dayMs, Math.round(session.ms+(session.sharedAt==null?0:Math.max(0,now-session.sharedAt)))):0
    }
    function finish(){
      if(!session)return
      const ms=total()
      // A solo room doesn't become a history record. Retain completed,
      // nontrivial two-person listening time, never room IDs or accounts.
      if(ms>=1000)keep({at:session.created,ms})
      session=null
    }
    function safeAvatar(raw){
      if(typeof raw!=='string'||raw.length>512)return ''
      try{
        const url=new URL(raw)
        if(!['https:','http:'].includes(url.protocol)||url.password||url.username||url.port||
          !/^(?:(?:[a-z0-9-]+\.)+music\.126\.net|(?:[a-z0-9-]+\.)*qlogo\.cn|y\.gtimg\.cn)$/i.test(url.hostname))return ''
        url.protocol='https:';return url.href
      }catch{return ''}
    }
    function paintSelf(){
      const state=w.__rika?.state,profile=state?.profile?.[state?.platform]
      const label=(typeof profile?.nickname==='string'?profile.nickname:'').match(/[\p{L}\p{N}]/u)?.[0]||'我'
      const url=safeAvatar(profile?.avatarUrl)
      for(const self of selves){
        if(self.dataset.photo===url&&self.dataset.mark===label)continue
        self.dataset.photo=url;self.dataset.mark=label
        self.textContent=label
        if(!url)continue
        const img=document.createElement('img')
        img.alt='';img.referrerPolicy='no-referrer';img.decoding='async'
        img.addEventListener('error',()=>img.remove(),{once:true})
        img.src=url
        self.append(img)
      }
    }
    function content(){
      const running=isActive()
      el('roomPresenceStatus').textContent=!running?'当前没有一起听房间':view.phase==='reconnecting'?'连接中断，正在重连':view.members<2?'等待另一位听友':'两人已连接'
      el('roomPresenceTime').textContent=running?duration(total()):'—'
      leave.hidden=!running
      roomHistory.hidden=!past.length
    }
    function renderHistory(){
      history.replaceChildren()
      if(!past.length){
        const blank=document.createElement('li')
        blank.className='rika-room-note';blank.textContent='还没有一起听记录。'
        history.append(blank);return
      }
      for(const row of past){
        const item=document.createElement('li'),at=document.createElement('time'),value=document.createElement('strong')
        at.textContent=when.format(row.at);at.dateTime=new Date(row.at).toISOString()
        value.textContent=duration(row.ms);item.append(at,value);history.append(item)
      }
    }
    function update(next){
      const was=isActive(), now=clocks()
      view=next
      const running=isActive()
      if(running&&!session)session={created:Date.now(),ms:0,sharedAt:null}
      if(session){
        const together=view.phase==='joined'&&view.members===2
        if(together&&session.sharedAt==null)session.sharedAt=now
        if(!together&&session.sharedAt!=null){session.ms+=Math.max(0,now-session.sharedAt);session.sharedAt=null}
      }
      if(was&&!running){finish();renderHistory()}
      button.hidden=!running
      if(amll)amll.hidden=!running
      for(const peer of peers){
        peer.toggleAttribute('data-awaiting',view.phase!=='joined'||view.members!==2)
        peer.textContent=view.members===2?'友':'…'
      }
      if(running)paintSelf()
      content()
    }
    function show(){
      if(dlg.open)return
      paintSelf();renderHistory();content()
      dlg.showModal()
      timer=w.setInterval(content,1000)
    }
    button.addEventListener('click',show)
    amll?.addEventListener('click',show)
    roomHistory.addEventListener('click',()=>{
      const from=el('rikaRoomDialog')
      if(from?.open)from.close()
      show()
    })
    leave.addEventListener('click',()=>{
      if(!isActive())return
      api.disconnect()
      dlg.close()
      if(!originalButton?.hidden)originalButton?.focus({preventScroll:true})
    })
    el('roomPresenceClose').addEventListener('click',()=>dlg.close())
    dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()})
    dlg.addEventListener('close',()=>{w.clearInterval(timer);timer=0})
    w.addEventListener('pagehide',finish)
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&isActive())paintSelf()})
    api.onPresence(update)
    renderHistory();content()
  })
})(window)
