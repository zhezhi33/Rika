;(function(w){
'use strict'
w.addEventListener('DOMContentLoaded',()=>{
  const el=id=>document.getElementById(id)
  const dlg=el('rikaRoomDialog'), button=el('playerTogetherBtn')
  if(!dlg||!button)return
  const tabs=['togetherTabNetease','togetherTabRika'].map(el), panes=['togetherPanelNetease','togetherPanelRika'].map(el)
  let anchor=false, index=1
  function position(){
    if(!anchor||!dlg.open)return
    const r=button.getBoundingClientRect(),h=dlg.offsetHeight
    const left=Math.max(10,Math.min(w.innerWidth-dlg.offsetWidth-10,r.right-dlg.offsetWidth))
    const y=r.top-h-8, below=r.bottom+8
    const top=y>=10?y:below+h<=w.innerHeight-10?below:Math.max(10,w.innerHeight-h-10)
    dlg.style.left=Math.round(left)+'px';dlg.style.top=Math.round(top)+'px'
  }
  function select(i,focus=false){
    index=i
    tabs.forEach((x,j)=>{x.tabIndex=j===i?0:-1;x.setAttribute('aria-selected',String(j===i));panes[j].hidden=j!==i})
    if(focus)tabs[i].focus({preventScroll:true})
    position()
  }
  tabs.forEach((b,i)=>{
    b.addEventListener('click',()=>select(i))
    b.addEventListener('keydown',e=>{
      const next=['ArrowLeft','ArrowRight'].includes(e.key)?1-index:e.key==='Home'?0:e.key==='End'?1:-1
      if(next!==-1){e.preventDefault();e.stopPropagation();select(next,true)}
    })
  })
  function centered(){
    anchor=false;button.setAttribute('aria-expanded','false');dlg.removeAttribute('data-together-anchor');delete dlg.dataset.inboxShare
    dlg.style.removeProperty('top');dlg.style.removeProperty('left');select(1)
  }
  function open(which='netease',focus=true){
    const page=which==='rika'?1:0
    if(!dlg.open){
      anchor=true;button.setAttribute('aria-expanded','true');dlg.setAttribute('data-together-anchor','')
      select(page);dlg.showModal()
    }
    select(page,focus)
  }
  function prefillInvitation(kind,raw){
    const isRika=kind==='rika', field=el(isRika?'roomInvitation':'neteaseTogetherInvite')
    const value=isRika?w.RikaRoomInviteLink?.canonical(raw):kind==='netease'?w.RikaNetEaseInvite?.parseInvite(raw)?.url:''
    if(!value||!field||isRika&&!w.RikaTogether?.canJoin?.())return false
    dlg.dataset.inboxShare=kind
    open(kind,false)
    field.value=value
    if(!isRika)field.dispatchEvent(new Event('input',{bubbles:true}))
    field.focus({preventScroll:true})
    return true
  }
  w.RikaTogetherPopup={open,prefillInvitation}
  button.addEventListener('click',()=>{if(!dlg.open)open()})
  dlg.addEventListener('close',centered)
  dlg.addEventListener('click',e=>{if(anchor&&e.target===dlg)dlg.close()})
  w.addEventListener('resize',position)
  if(typeof w.ResizeObserver==='function')new w.ResizeObserver(position).observe(dlg)
})
})(window)
