;((w)=>{
  'use strict'
  w.addEventListener('DOMContentLoaded',()=>{
    const el=id=>document.getElementById(id)
    const dlg=el('rikaSoftwareInviteDialog')
    if(!dlg)return
    const accept=el('rikaSoftwareInviteAccept'),note=el('rikaSoftwareInviteNote'),ignore=el('rikaSoftwareInviteIgnore')
    const close=el('rikaSoftwareInviteClose'),official=el('rikaInviteOfficialLink')
    let pending=null,active=null,working=false,completed=false
    function pump(){
      if(active||!pending||document.querySelector('dialog[open]'))return
      if(pending.until<Date.now()){pending=null;return}
      active=pending;pending=null;completed=working=false
      const isNetease=active.kind==='netease',label=active.sender||'RIKA 软件邀请'
      el('rikaSoftwareInviteTitle').textContent=isNetease?'网易云一起听邀请':'一起听邀请'
      el('rikaSoftwareInviteText').textContent=isNetease?'邀请你加入网易云音乐的房间':'邀请你加入跨平台一起听'
      el('rikaSoftwareInviteSender').textContent=label
      el('rikaSoftwareInviteAvatar').textContent=label.match(/[\p{L}\p{N}]/u)?.[0]||'R'
      const allowed=isNetease ? typeof w.rikaRooms?.decideNetEaseOfficialInvite==='function' : !!w.RikaTogether?.canJoin?.()
      accept.hidden=false;accept.disabled=!allowed;ignore.textContent='忽略'
      ignore.disabled=close.disabled=false
      if(official){official.hidden=true;official.removeAttribute('data-invite-url')}
      note.textContent=isNetease?'接受会加入网易云账号的房间。请用网易云客户端听歌，RIKA 不同步此房间。':
        allowed?'接受后才连接房间。请只接受认识的人发来的邀请。':'你正在连接或已在房间中。可先退出，再重新打开邀请。'
      dlg.showModal()
    }
    function offer(raw,sender=''){
      const links=w.RikaRoomInviteLink
      const ticket=links?.parse(raw)||links?.canonical(raw)
      if(!ticket)return false
      pending={kind:'rika',ticket,sender:typeof sender==='string'?sender.slice(0,64):'',until:Date.now()+5*60*1000}
      pump()
      return true
    }
    function offerOfficial(invite){
      if(typeof invite?.id!=='string'||invite.id.length>120||typeof invite.sender!=='string'||
          !Number.isSafeInteger(invite.expires)||invite.expires<=Date.now()||invite.expires>Date.now()+6*60*1000)return false
      pending={kind:'netease',id:invite.id,sender:invite.sender.slice(0,64),until:invite.expires}
      pump()
      return true
    }
    async function fromSystem(){
      try{
        const next=await w.rikaRooms?.takeSoftwareInvite?.()
        if(next)offer(next)
      }catch{}
    }
    async function acceptOfficial(){
      const item=active
      working=true;accept.disabled=ignore.disabled=close.disabled=true
      note.textContent='正在确认网易云房间…'
      let result
      try{result=await w.rikaRooms.decideNetEaseOfficialInvite(item.id,true)}catch{}
      if(active!==item)return
      working=false;completed=true;ignore.disabled=close.disabled=false
      accept.hidden=true;ignore.textContent='关闭'
      const errors={
        active_room:'你的网易云账号已在另一个房间，未更改。请先在网易云退出原房间。',
        accept_rejected:'网易云未接受此邀请。请在网易云检查是否仍有效。',
        accept_unavailable:'暂时无法核对网易云的房间状态，未尝试加入。',
        accept_unknown:'无法确认网易云是否已加入，请先在网易云核对，不要重复接受。',
        contacts_stale:'登录账号已变化，未尝试加入。',
        needs_login:'请先登录网易云音乐。',
        invite_expired:'邀请已失效，请让对方重发。',
        busy:'网易云正在处理另一项操作。请关闭后重新检查。',
      }
      note.textContent=result?.ok?'已在网易云账号中加入。播放请在网易云客户端继续。':
        errors[result?.reason]||errors.accept_unknown
      const url=result?.ok&&w.RikaNetEaseInvite?.parseInvite(result.url)?.url
      if(official&&url){official.dataset.inviteUrl=url;official.hidden=false}
      ignore.focus({preventScroll:true})
    }
    document.addEventListener('close',()=>queueMicrotask(pump),true)
    dlg.addEventListener('cancel',event=>{if(working)event.preventDefault()})
    dlg.addEventListener('close',()=>{
      if(!completed&&active?.kind==='netease')Promise.resolve(w.rikaRooms?.decideNetEaseOfficialInvite?.(active.id,false)).catch(()=>{})
      active=null;working=completed=false;queueMicrotask(pump)
    })
    close.addEventListener('click',()=>{if(!working)dlg.close()})
    ignore.addEventListener('click',()=>{if(!working)dlg.close()})
    official?.addEventListener('click',async()=>{
      if(!official.dataset.inviteUrl)return
      const opened=await w.RikaNetEaseInvite?.openInvite(official.dataset.inviteUrl)
      if(!opened?.ok&&dlg.open)note.textContent='未能打开网易云，请直接切到网易云客户端。'
    })
    accept.addEventListener('click',()=>{
      if(!active||accept.disabled||working)return
      if(active.kind==='netease'){void acceptOfficial();return}
      if(!w.RikaTogether?.canJoin?.()){
        accept.disabled=true;note.textContent='已有房间正在使用，请退出后重新打开邀请。';return
      }
      const ticket=active.ticket
      active=null
      dlg.close()
      w.RikaTogetherPopup?.open('rika')
      w.RikaTogether?.requestJoin?.(ticket)
    })
    w.RikaSoftwareInvite={offer,offerOfficial}
    w.rikaRooms?.onSoftwareInvite?.(fromSystem)
    void fromSystem()
  })
})(window)
