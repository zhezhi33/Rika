;((w)=>{
  'use strict'
  w.addEventListener('DOMContentLoaded',()=>{
    const el=id=>document.getElementById('neteaseTogether'+id)
    const panel=document.getElementById('togetherPanelNetease'), dlg=document.getElementById('rikaRoomDialog')
    const form=el('Form');if(!panel||!dlg||!form)return
    const load=el('LoadContacts'), search=el('Search'), list=el('ContactList'), body=el('ContactBody'), notice=el('ListNotice')
    const link=el('Invite'), copy=el('Copy'), status=el('ContactStatus'), checkOfficial=el('CheckOfficial')
    const headingState=new WeakMap()
    const write=(node,key,value)=>{if(node[key]!==value)node[key]=value}
    const text=(node,value)=>write(node,'textContent',value)
    const defaultHint=link.placeholder, openShared=el('OpenShared'), shareHint=el('ShareHint')
    const preview=el('Draft'), who=el('DraftRecipient'), message=el('DraftText'), send=el('Send'), cancel=el('CancelDraft')
    const choice=el('Choice'), choiceWho=el('ChoiceRecipient'), choiceBack=el('BackChoice'), privateChoice=el('PrivateChoice')
    let contacts=[], requested=false, draft=null, selectedFriend=null, pending=false, generation=0
    let attempted=new Set(), rowButtons=new Map(), accountNotice=''
    let expiryTimer=0, openedTab=false, signingOut=false, changingAccount=false
    let view=0, accountId='', stale=false, own=null, shownSong=''
    const key=(id,url)=>id+'\n'+url
    const labels={
      needs_login:'请先在 RIKA 登录网易云音乐，再读取互相关注。',
      list_unavailable:'暂时读取不到互相关注，请检查网络或稍后重试。',
      contacts_stale:'账号或联系人名单已变动，请重新读取互相关注。',
      invalid_invite:'请粘贴完整的网易云一起听官方链接。',
      other_inviter:'只能通过私信发送自己创建的邀请。',
      active_room:'网易云已有一起听房间，请把该房间的分享链接粘贴到下方。',
      song_changed:'当前歌曲已切换，请重新点击。',
      invalid_song:'请切换到公开的网易云歌曲再创建邀请。',
      create_unavailable:'网易云未返回邀请链接。请在网易云创建，再把链接粘贴到下方。',
      send_rejected:'网易云拒绝了私信，请在官方客户端查看账号状态。',
      send_unknown:'未能确认私信是否送达。请先到网易云核对，不要重复发送。',
      draft_expired:'预览已失效，请重新点击邀请。',
      open_failed:'未能打开官方邀请，请稍后重试或复制链接。',
      busy:'上一项操作还在处理，请稍等。',
      unavailable:'此版本不能读取联系人。仍可用下方官方链接打开网易云。',
      inbox_unavailable:'暂时查不到网易云邀请。请稍后重试，或在网易云查看。',
      rate_limited:'请稍等几秒再检查网易云邀请。',
    }
    function say(value){ text(status,value||'');write(status,'hidden',!value) }
    const failure=(result,fallback)=>say(labels[result?.reason]||labels[fallback]||labels.unavailable)
    const canonical=raw=>{
      const data=typeof raw==='string'?w.RikaNetEaseInvite?.parseInvite(raw.trim()):null
      return data&&data.ok!==false&&typeof data.url==='string'?data.url:''
    }
    const active=()=>dlg.open&&!panel.hidden
    const publicCurrent=()=>{
      const state=w.__rika?.state, track=state?.queue?.[state.index]
      const id=track?.id
      return track?.source==='netease'&&!track.privateCloud&&(typeof id==='string'||Number.isSafeInteger(id))&&/^[1-9]\d{0,19}$/.test(id)?String(id):''
    }
    const safeAvatar=value=>w.RikaNetEaseInvite?.safeAvatarUrl(value)||''
    function renderRecipient(node,person,prefix){
      const signature=person?[person.id,person.name,person.avatarUrl].join('\n'):''
      if(headingState.get(node)===signature)return
      headingState.set(node,signature)
      node.replaceChildren()
      if(!person)return
      const name=document.createElement('strong');name.textContent=prefix+' '+person.name
      const avatar=w.RikaNetEaseInvite?.contactAvatar(person)
      if(avatar)node.append(avatar)
      node.append(name)
    }
    function render(){
      const api=w.RikaNetEaseInvite, native=w.rikaRooms, uri=canonical(link.value)
      shownSong=publicCurrent()
      if(own&&own.song!==shownSong)own=null
      write(link,'placeholder',own?.uri||defaultHint)
      const busy=pending||changingAccount
      write(load,'disabled',busy||signingOut||!native?.loadNetEaseContacts)
      write(load,'textContent',requested?'刷新名单':'读取互相关注')
      write(link,'readOnly',pending||!!draft||!!selectedFriend)
      write(copy,'disabled',busy||!!draft||!!selectedFriend||(!uri&&(!api?.createInvite||!native?.createNetEaseInvite||signingOut||!!link.value.trim())))
      write(copy,'title',uri?'复制邀请链接':'复制当前网易云歌曲的一起听邀请链接')
      if(openShared){write(openShared,'hidden',!uri||!!draft||!!selectedFriend);write(openShared,'disabled',busy)}
      if(shareHint)write(shareHint,'hidden',!uri||!!draft||!!selectedFriend)
      write(send,'disabled',busy||stale||!draft||!native?.sendNetEaseMessage)
      write(cancel,'disabled',pending)
      if(checkOfficial){
        write(checkOfficial,'hidden',!native?.checkNetEaseOfficialInvite||!!uri||!!draft||!!selectedFriend)
        write(checkOfficial,'disabled',busy||signingOut)
      }
      write(preview,'hidden',!draft);write(choice,'hidden',!selectedFriend||!!draft);write(body,'hidden',!!draft||!!selectedFriend)
      renderRecipient(choiceWho,selectedFriend,'邀请')
      write(privateChoice,'disabled',busy||stale||!native?.previewNetEaseMessage)
      const invitation=uri||(!link.value.trim()?own?.uri:'')
      for(const [id,b] of rowButtons){
        const blocked=!!invitation&&attempted.has(key(id,invitation))
        write(b,'disabled',busy||stale||blocked||!api?.prepareMessage||!native?.previewNetEaseMessage)
        write(b,'textContent',blocked?'已处理':'邀请')
      }
      renderRecipient(who,draft?.friend,'发给')
      text(message,draft?.text||'')
    }
    function repaint(){
      const query=search.value.trim().normalize('NFKC').toLocaleLowerCase()
      const matches=contacts.filter(x=>!query||x.name.normalize('NFKC').toLocaleLowerCase().includes(query))
      rowButtons=new Map()
      const frag=document.createDocumentFragment()
      for(const friend of matches){
        const row=document.createElement('li');row.className='netease-contact-row'
        const avatar=w.RikaNetEaseInvite?.contactAvatar(friend,{lazy:true})||document.createElement('span')
        const name=document.createElement('bdi');name.className='netease-contact-name';name.textContent=friend.name;name.title=friend.name
        const button=document.createElement('button');button.className='btn-ghost';button.type='button'
        button.setAttribute('aria-label','邀请 '+friend.name)
        button.addEventListener('click',()=>{
          if(pending||stale||draft)return
          selectedFriend=friend;say('');render();choiceBack.focus({preventScroll:true})
        })
        rowButtons.set(friend.id,button)
        row.append(avatar,name,button);frag.append(row)
      }
      // Complete labels and button state while rows are detached. The glass observer sees one insertion, not hundreds of row edits.
      render()
      list.replaceChildren(frag);write(list,'hidden',!matches.length)
      notice.textContent=query&&contacts.length&&!matches.length?'没有匹配的昵称。':accountNotice||(!w.rikaRooms?.loadNetEaseContacts?labels.unavailable:'只能邀请网易云互相关注的人，无需交换好友码。')
    }
    function clearDraft(restore=false){
      const target=draft?.friend.id||selectedFriend?.id
      draft=null;selectedFriend=null;render()
      if(restore&&target)(rowButtons.get(target)||search).focus({preventScroll:true})
    }
    // A panel switch cancels drafts, not the account's in-memory snapshot.
    // A native contact grant still expires even when these rows remain visible.
    function reset(){
      ++generation;++view;w.clearTimeout(expiryTimer)
      draft=null;selectedFriend=null;contacts=[];requested=false;stale=false;own=null;accountId=''
      search.value='';link.value='';accountNotice='';say('');repaint()
    }
    function markStale(){
      stale=true;clearDraft()
      accountNotice='请刷新名单后再邀请。'
      notice.textContent=accountNotice
    }
    function autoLoad(){
      if(requested||pending||!active()||signingOut||changingAccount||dlg.dataset.inboxShare==='netease'||!w.rikaRooms?.loadNetEaseContacts)return
      readContacts(false)
    }
    function showChanged(){
      const open=active()
      if(open===openedTab)return
      openedTab=open
      if(open){render();autoLoad()}
      else {++view;link.value='';clearDraft();say('')}
    }
    function accountChanged(event){
      signingOut=event.type==='rika-netease-signout'
      changingAccount=true;attempted.clear();reset()
      const g=generation
      if(signingOut)say(labels.needs_login)
      Promise.resolve(w.RikaNetEaseInvite?.invalidateContacts?.()).finally(()=>{
        if(g!==generation)return
        changingAccount=false;render();autoLoad()
      }).catch(()=>{})
    }
    async function operation(progress,fn,done,fallback,roster=false){
      if(pending||changingAccount||!active())return
      pending=true;const g=generation, v=view
      say(progress);render()
      let outcome
      try{outcome=await fn()}catch{}
      pending=false
      if(g!==generation){render();autoLoad();return}
      if(['needs_login','contacts_stale','unavailable'].includes(outcome?.reason)){
        const pasted=roster&&v===view&&active()?canonical(link.value):''
        reset();requested=true
        if(pasted)link.value=pasted
        failure(outcome,fallback)
      }else if(roster||v===view&&active()){
        if(outcome?.ok)done(outcome)
        else{
          if(roster&&contacts.length)markStale()
          failure(outcome,fallback)
        }
      }
      render();autoLoad()
    }
    const src=document.getElementById('srcTag')
    if(src)new w.MutationObserver(()=>{
      if(active()&&shownSong!==publicCurrent())render()
    }).observe(src,{attributes:true,childList:true,subtree:true})
    dlg.addEventListener('close',showChanged)
    const observe=new w.MutationObserver(showChanged)
    observe.observe(panel,{attributes:true,attributeFilter:['hidden']})
    observe.observe(dlg,{attributes:true,attributeFilter:['open']})
    w.addEventListener('rika-netease-account-change',accountChanged)
    w.addEventListener('rika-netease-signout',accountChanged)
    search.addEventListener('input',repaint)
    link.addEventListener('input',()=>{clearDraft();say('')})
    form.addEventListener('submit',event=>{
      event.preventDefault()
      const uri=canonical(link.value)
      if(!uri){failure({reason:'invalid_invite'});return}
      if(draft||selectedFriend)return
      void operation('正在打开网易云官方邀请…',()=>w.RikaNetEaseInvite.openInvite(uri),
        result=>say(result?.simulated?'离线演示：模拟打开成功，不会启动网易云。':'已交给系统打开，请在网易云确认加入。'),'open_failed')
    })
    // Always ask the existing native endpoint to verify/reuse a room. A
    // placeholder is display-only, never a submitted value or a send grant.
    async function ownInvite(song){
      const v=view
      const result=await w.RikaNetEaseInvite.createInvite(song)
      if(!result?.ok)return result
      if(v!==view||!active()||song!==publicCurrent())return {ok:false,reason:'song_changed'}
      const data=w.RikaNetEaseInvite.parseInvite(result.link)
      if(!data?.url)return {ok:false,reason:'create_unavailable'}
      if(accountId&&data.inviterId!==accountId)return {ok:false,reason:'contacts_stale'}
      if(data.songId!==song)return {ok:false,reason:'active_room'}
      own={song,uri:data.url}
      return {ok:true,uri:data.url}
    }
    copy.addEventListener('click',()=>{
      if(copy.disabled)return
      const pasted=canonical(link.value),song=publicCurrent(),v=view
      if(!pasted&&!song){failure(null,'invalid_song');return}
      void operation('正在复制邀请链接…',async()=>{
        const result=pasted?{ok:true,uri:pasted}:await ownInvite(song)
        if(!result?.ok||v!==view||!active())return result
        try{await navigator.clipboard.writeText(result.uri);return {ok:true}}
        catch{return {ok:true,manual:result.uri}}
      },r=>{
        if(r.manual){link.value=r.manual;link.focus();link.select();say('链接已选中，请按 Ctrl+C 复制。')}
        else say('链接已复制。')
      },'create_unavailable')
    })
    choiceBack.addEventListener('click',()=>{clearDraft(true);say('')})
    privateChoice.addEventListener('click',()=>{if(selectedFriend&&!privateChoice.disabled)review(selectedFriend)})
    checkOfficial?.addEventListener('click',()=>{
      if(checkOfficial.disabled||checkOfficial.hidden)return
      void operation('正在检查近期网易云弹窗邀请…',()=>w.rikaRooms.checkNetEaseOfficialInvite(),result=>{
        if(!result.invite){say('未发现有效的网易云弹窗邀请。如果收到的是分享链接，请粘贴后点「打开网易云」。');return}
        if(!w.RikaSoftwareInvite?.offerOfficial?.(result.invite)){say('邀请暂不可用，请在网易云查看。');return}
        dlg.close()
      },'inbox_unavailable')
    })
    cancel.addEventListener('click',()=>{clearDraft(true);say('未发送私信。')})
    load.addEventListener('click',()=>{ if(!load.disabled)readContacts(true) })
    function readContacts(force){
      requested=true;w.clearTimeout(expiryTimer);draft=null;selectedFriend=null
      void operation('正在读取互相关注…',()=>w.RikaNetEaseInvite.loadContacts(force),r=>{
        const id=String(r.account?.id||'')
        if(accountId&&accountId!==id){attempted.clear();reset();requested=true}
        accountId=id
        const next=Array.isArray(r.friends)?r.friends.filter(x=>x&&/^[1-9]\d{0,19}$/.test(x.id)&&typeof x.name==='string'):[]
        const fresh=Array.from(new Map(next.map(f=>[String(f.id),{id:String(f.id),name:f.name.slice(0,100)||'网易云用户',avatarUrl:safeAvatar(f.avatarUrl)}])).values())
        const same=contacts.length===fresh.length&&fresh.every((t,i)=>t.id===contacts[i].id&&t.name===contacts[i].name&&t.avatarUrl===contacts[i].avatarUrl)
        contacts=fresh;stale=false
        accountNotice=(contacts.length?contacts.length+' 位互相关注':'本次未找到互相关注。')+(r.partial?' · 名单未完全读取':'')
        if(!same)repaint()
        else if(!list.hidden||!contacts.length)notice.textContent=accountNotice
        say('')
        const ttl=Math.min(300000,Number(r.validForMs))
        if(ttl>0)expiryTimer=w.setTimeout(markStale,ttl)
        else markStale()
      },'list_unavailable',true)
    }
    function review(friend){
      if(pending||stale||draft||!rowButtons.has(friend.id))return
      let uri=canonical(link.value)
      const song=publicCurrent()
      if(!uri&&link.value.trim()){failure({reason:'invalid_invite'});link.focus();return}
      if(!uri&&!song){say('请先播放一首公开的网易云歌曲，或在下方粘贴你创建的网易云邀请。');link.focus();return}
      if(uri&&attempted.has(key(friend.id,uri)))return
      void operation('正在准备邀请和私信预览…',async()=>{
        if(!uri){
          const result=await ownInvite(song)
          if(!result?.ok)return result
          uri=result.uri
        }
        if(stale)return {ok:false,reason:'draft_expired'}
        if(attempted.has(key(friend.id,uri)))return {ok:false,reason:'send_unknown'}
        return w.RikaNetEaseInvite.prepareMessage(friend.id,uri)
      },r=>{
        const d=r.draft
        if(stale||typeof d?.id!=='string'||d.friend?.id!==friend.id||canonical(d.link)!==uri||typeof d.text!=='string'||!d.text.trim()||d.text.length>1600){
          failure(null,'draft_expired');return
        }
        draft={id:d.id,friend:{id:friend.id,name:typeof d.friend.name==='string'?d.friend.name.slice(0,100):friend.name,avatarUrl:friend.avatarUrl},text:d.text,uri}
        say('请核对收件人和正文后再确认发送。')
        render();cancel.focus({preventScroll:true})
      },'draft_expired')
    }
    send.addEventListener('click',()=>{
      if(send.disabled||!draft)return
      const approved=draft;clearDraft(true)
      const token=key(approved.friend.id,approved.uri)
      attempted.add(token)
      if(attempted.size>24)attempted.delete(attempted.values().next().value)
      void operation('正在发送一条网易云私信…',async()=>{
        const result=await w.RikaNetEaseInvite.sendMessage(approved.id)
        if(result?.ok===false&&result.reason!=='send_unknown')attempted.delete(token)
        return result
      },()=>say('已通过网易云私信发送。对方需在网易云打开邀请。'),'send_unknown')
    })
    repaint();showChanged()
  })
})(window)
