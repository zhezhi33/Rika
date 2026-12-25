;((w)=>{
  'use strict'
  function formatInboxTime(value,now=Date.now()){
    const stamp=Number(value)
    if(!Number.isSafeInteger(stamp)||stamp<=0||stamp>=8640000000000000)return ''
    const d=new Date(stamp),today=new Date(now)
    const hhmm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')
    const sameDay=(a,b)=>a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate()
    if(sameDay(d,today))return hhmm
    const yesterday=new Date(today);yesterday.setDate(yesterday.getDate()-1)
    if(sameDay(d,yesterday))return '昨天 '+hhmm
    const monthDay=(d.getMonth()+1)+'月'+d.getDate()+'日 '+hhmm
    return d.getFullYear()===today.getFullYear()?monthDay:d.getFullYear()+'年'+monthDay
  }
  if(typeof module==='object'&&module.exports){module.exports={formatInboxTime};return}
  w.addEventListener('DOMContentLoaded',()=>{
    const el=id=>document.getElementById('rikaInbox'+id)
    const dlg=el('Dialog'),trigger=document.getElementById('accountInboxBtn')
    if(!dlg||!trigger)return
    const tabN=el('NetEase'),tabQ=el('QQ'),account=el('Account'),body=el('Body'),status=el('Status')
    const refresh=el('Refresh'),back=el('Back'),official=el('Official'),title=el('Title'),avatarSlot=el('Avatar')
    const form=el('Compose'),input=el('ComposeText'),send=el('Send'),insertInvite=el('InsertInvite')
    const recent=Object.create(null)
    const client=()=>w.rikaRooms
    const current=source=>w.__rika?.state?.profile?.[source]
    const profileId=source=>String(current(source)?.userId||'')
    const provider=()=>page==='netease'?'网易云音乐':'QQ 音乐'
    let page='netease',seq=0,busy=false,sending=false,peer=null,ownerId='',historyReady=false
    let avatarSignature=''
    const writeStatus=text=>{status.textContent=text}
    const sendMethod=()=>page==='netease'?client()?.neteaseSendText:client()?.qqSendText
    const availableInvite=()=>page==='netease'&&dlg.open&&peer&&historyReady&&ownerId&&ownerId===profileId(page)&&!busy&&!sending&&
      typeof sendMethod()==='function' ? w.RikaTogether?.softwareInviteForMessage?.()||'' : ''
    const method=(op,source=page)=>{
      const name=(source==='netease'?'netease':'qq')+(op==='list'?'Inbox':'History')
      return typeof client()?.[name]==='function'?client()[name]:null
    }
    const matches=(token,source,id)=>token===seq && dlg.open && page===source && profileId(source)===id
    function control(){
      const nc=page==='netease'
      trigger.setAttribute('aria-expanded',String(dlg.open))
      dlg.toggleAttribute('data-inbox-thread',!!peer)
      tabN.setAttribute('aria-pressed',String(nc));tabQ.setAttribute('aria-pressed',String(!nc))
      el('Tabs').hidden=!!peer
      el('AccountRow').hidden=!!peer
      el('Footer').hidden=!!peer||nc
      back.hidden=!peer
      title.textContent=peer?.name||'账号私信'
      title.title=peer?.name||''
      const avatarPerson=nc?peer:null
      const signature=avatarPerson?[avatarPerson.id,avatarPerson.name,avatarPerson.avatarUrl].join('\n'):''
      if(avatarSlot&&signature!==avatarSignature){
        avatarSignature=signature;avatarSlot.replaceChildren()
        const avatar=avatarPerson&&w.RikaNetEaseInvite?.contactAvatar(avatarPerson)
        if(avatar)avatarSlot.append(avatar)
        avatarSlot.hidden=!avatar
      }
      refresh.hidden=!method('list')
      refresh.disabled=busy||sending
      form.hidden=!peer||typeof sendMethod()!=='function'
      input.disabled=sending
      send.disabled=busy||sending||!historyReady||!ownerId||!input.value.trim()
      if(insertInvite)insertInvite.hidden=!availableInvite()
      official.href='https://y.qq.com/'
      official.textContent='打开 QQ 音乐官网'
    }
    function owner(native){
      const profile=current(page)
      const name=native?.name||profile?.nickname||(profile?'已登录':'未登录')
      const id=native?.id||profile?.userId
      account.textContent=provider()+' · '+name+(id?' · '+id:'')
      account.title=account.textContent
      ownerId=String(native?.id||'')
    }
    function error(result,kept=false) {
      const reason=result?.reason
      if(reason==='needs_login')return '请先在 RIKA 登录'+provider()+'。'
      if(reason==='busy')return '有另一项请求正在处理，请稍后重试。'
      if(reason==='peer_not_authorized')return '关注对方后才能从主页发起私信；已有聊天可在私信列表打开。'
      if(reason==='list_unavailable')return '暂时无法验证关注关系，请稍后再试。'
      if(reason==='contacts_stale')return '账号或会话已变更，请返回列表刷新。'
      if(reason==='inbox_unavailable'&&page==='qq')return '当前 QQ 音乐登录方式无法读取站内私信。请在 QQ 音乐官方客户端查看。这里不会读取 QQ 聊天。'
      return kept?'暂时未能刷新，仍显示上次读取的会话。':'暂时读不到私信。可以重试，或在'+provider()+'中查看。'
    }
    function make(tag,cls,value){
      const node=document.createElement(tag)
      if(cls)node.className=cls
      if(typeof value==='string')node.textContent=value
      return node
    }
    function time(value){
      const stamp=Number(value)
      const node=make('time')
      const formatted=formatInboxTime(stamp)
      if(formatted){
        node.textContent=formatted
        node.dateTime=new Date(stamp).toISOString()
      }
      return node
    }
    function cache(){
      const c=recent[page],id=profileId(page)
      if(!id||c?.key!==id){delete recent[page];return null}
      return c
    }
    function showThreads(c,{position=0}={}){
      owner(c?.account)
      const rows=c?.threads||[]
      body.replaceChildren(...rows.map(({peer:other,at,text})=>{
        const btn=make('button','rika-inbox-thread');btn.type='button'
        // Peer portraits come from the already-authorized thread metadata, never from message text.
        const avatar=w.RikaNetEaseInvite?.contactAvatar(other,{lazy:true,source:page})
        if(avatar)btn.append(avatar)
        btn.append(make('strong','rika-inbox-thread-name',other.name),time(at),make('span','rika-inbox-thread-preview',text))
        btn.addEventListener('click',()=>void openThread(other))
        return btn
      }))
      body.scrollTop=position
      if(c)writeStatus(rows.length?(c.more?'显示最近 '+rows.length+' 个会话。':''):'没有可显示的私信。')
    }
    async function load(force=false){
      if(busy||sending||!dlg.open||peer)return
      const fn=method('list'),previous=cache()
      if(!fn){writeStatus(error({reason:'inbox_unavailable'}));return}
      if(!force&&previous&&Date.now()-previous.loadedAt<30000)return
      const nonce=++seq,source=page,id=profileId(source)
      busy=true;control();if(!previous)writeStatus('正在读取'+provider()+'私信…')
      let result
      try{result=await fn()}catch{}
      if(!matches(nonce,source,id)){
        if(nonce===seq&&dlg.open&&page===source)select(source)
        return
      }
      busy=false
      if(!result?.ok){
        if(result?.reason==='needs_login'||result?.reason==='contacts_stale'){delete recent[source];showThreads(null)}
        writeStatus(error(result,!!cache()));control();return
      }
      const threads=Array.isArray(result.threads)?result.threads.slice(0,30).filter(x=>x?.peer?.id&&typeof x.peer.name==='string'):[]
      const value={key:id,account:result.account,threads,more:result.more,loadedAt:Date.now()}
      if(id)recent[source]=value
      showThreads(value,{position:body.scrollTop})
      control()
    }
    function showThread(rows){
      const byTime=rows.map((row,index)=>({row,index})).sort((a,b)=>(Number(a.row.at)||0)-(Number(b.row.at)||0)||a.index-b.index)
      const other=peer
      body.replaceChildren(...byTime.map(({row})=>{
        const node=make('article','rika-inbox-message')
        node.toggleAttribute('data-mine',!!row.mine)
        const meta=make('div','rika-inbox-meta')
        meta.append(make('strong','',row.mine?'我':other.name),time(row.at))
        const bubble=make('div','rika-inbox-bubble')
        bubble.append(make('span','',row.text))
        const room=!row.mine&&w.RikaRoomInviteLink?.canonical(row.ticket)
        const officialInvite=!row.mine&&w.RikaNetEaseInvite?.parseInvite(row.officialLink)?.url
        if(room||officialInvite){
          const button=make('button','btn-ghost rika-inbox-room-action',room?'加入跨平台一起听':'查看网易云一起听邀请')
          button.type='button';button.dataset.roomInvite=room?'rika':'netease'
          button.addEventListener('click',()=>{
            if(!dlg.open||peer!==other||ownerId!==profileId(page)||!w.RikaTogetherPopup?.prefillInvitation)return
            if(room&&!w.RikaTogether?.canJoin?.()){
              writeStatus('已有一起听房间或正在连接，请退出后再打开此邀请。');return
            }
            dlg.close()
            w.RikaTogetherPopup.prefillInvitation(room?'rika':'netease',room||officialInvite)
          })
          bubble.append(button)
        }
        node.append(meta,bubble)
        return node
      }))
      body.scrollTop=body.scrollHeight
    }
    async function openThread(selected,{sent=false,direct=false}={}){
      const fn=direct?client()?.neteaseOpenPeer:method('history')
      if(busy||sending||!dlg.open||!fn)return
      const nonce=++seq,source=page,id=profileId(source)
      if(peer?.id!==selected.id){body.replaceChildren();input.value=''}
      peer=selected;historyReady=false;busy=true;control()
      writeStatus(sent?'已发送，正在更新对话…':'正在读取私信…')
      let result
      try{result=await fn(selected.id)}catch{}
      if(!matches(nonce,source,id)){
        if(nonce===seq&&dlg.open&&page===source)select(source)
        return
      }
      busy=false
      if(!result?.ok){writeStatus(sent?'已发送，但暂时读不到更新后的对话。':error(result));control();return}
      if(result.peer?.id===selected.id&&result.peer.name)peer=result.peer
      owner(result.account)
      historyReady=page!=='qq'||result.canSend===true
      const rows=Array.isArray(result.rows)?result.rows.slice(0,30).filter(row=>row&&typeof row.text==='string'):[]
      writeStatus(page==='qq'&&!historyReady?'暂无法确认此 QQ 会话可发文字，请在 QQ 音乐客户端发送。':rows.length?(result.more?'显示最近 '+rows.length+' 条私信。':''):'会话暂无可显示的私信。')
      showThread(rows)
      control()
    }
    async function submit(event){
      event.preventDefault()
      const text=input.value.trim()
      const sendCurrent=sendMethod()
      if(sending||busy||!historyReady||!ownerId||!peer||!text||typeof sendCurrent!=='function')return
      const nonce=seq,source=page,id=profileId(source),other=peer
      sending=true;control();writeStatus('正在发送…')
      let result
      try{result=await sendCurrent(other.id,text,ownerId)}catch{}
      sending=false
      if(!matches(nonce,source,id)){if(dlg.open)control();return}
      if(result?.ok){
        input.value=''
        void openThread(other,{sent:true})
        return
      }
      control()
      const reason=result?.reason
      if(!result||reason==='send_unknown')writeStatus('无法确认是否发送成功。请先在'+provider()+'查看，避免重复发送。')
      else if(reason==='rate_limited')writeStatus('操作过于频繁，请稍后再发。')
      else if(reason==='send_rejected')writeStatus(provider()+'未能发送这条私信，草稿已保留。')
      else if(reason==='invalid_message')writeStatus('请输入 300 字以内的消息。')
      else writeStatus(error(result))
    }
    function reset(next=page){
      ++seq;page=next;busy=false;peer=null;historyReady=false;input.value=''
      body.replaceChildren();writeStatus('');owner();control()
    }
    function select(next){
      reset(next)
      showThreads(cache())
      if(!method('list'))writeStatus(error({reason:'inbox_unavailable'}))
      else void load()
    }
    trigger.addEventListener('click',()=>{
      if(dlg.open)return
      dlg.showModal()
      select(w.__rika?.state?.platform==='qq'?'qq':'netease')
    })
    w.addEventListener('rika-inbox-open-peer',event=>{
      const {source,id,name}=event.detail||{}
      if(source!=='netease'||!/^\d{1,20}$/.test(String(id||''))||!client()?.neteaseOpenPeer||sending)return
      if(!dlg.open)dlg.showModal()
      reset('netease')
      void openThread({id:String(id),name:typeof name==='string'?name.slice(0,80):'网易云用户'},{direct:true})
    })
    el('Close').addEventListener('click',()=>dlg.close())
    dlg.addEventListener('close',()=>{if(!dlg.open)reset()})
    dlg.addEventListener('click',event=>{if(event.target===dlg)dlg.close()})
    tabN.addEventListener('click',()=>{if(page!=='netease')select('netease')})
    tabQ.addEventListener('click',()=>{if(page!=='qq')select('qq')})
    refresh.addEventListener('click',()=>void load(true))
    back.addEventListener('click',()=>select(page))
    form.addEventListener('submit',submit)
    insertInvite?.addEventListener('click',()=>{
      const invite=availableInvite()
      if(!invite)return
      const previous=input.value.trimEnd()
      if(previous.split(/\r?\n/).includes(invite))return
      const joined=[previous,invite].filter(Boolean).join('\n')
      if(joined.length>input.maxLength){writeStatus('剩余字数不足，删减正文后才能插入邀请。');return}
      input.value=joined;control()
      writeStatus('邀请已插入草稿，核对后可手动发送。')
      input.focus({preventScroll:true})
      input.setSelectionRange(joined.length,joined.length)
    })
    w.RikaTogether?.onPresence?.(()=>{if(dlg.open)control()})
    input.addEventListener('input',control)
    input.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing&&!send.disabled){
        e.preventDefault()
        form.requestSubmit(send)
      }
    })
    for(const source of ['netease','qq']){
      for(const suffix of ['account-change','signout']){
        w.addEventListener('rika-'+source+'-'+suffix,()=>{
          delete recent[source]
          if(!dlg.open||page!==source)return
          if(suffix==='signout'){reset();writeStatus('已退出'+provider()+'，请重新登录后查看私信。')}
          else select(source)
        })
      }
    }
  })
})(typeof window==='object'?window:null)

