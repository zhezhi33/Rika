;(function () {
  'use strict'
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const forced = matchMedia('(forced-colors: active)')
  const clamp = (x,min,max) => Math.max(min, Math.min(max,x))

  function bind(clock) {
    const face=document.createElement('span'), beam=document.createElement('span')
    face.className='home-daily-clock-face'
    beam.className='rika-clock-light'
    beam.setAttribute('aria-hidden','true')
    const slots=Array.from({length:8},(_,i)=>{
      const a=document.createElement('span'), b=document.createElement('span')
      a.className=b.className=i===2||i===5?'home-daily-clock-colon':'home-daily-clock-slot'
      const glyph=document.createElement('span')
      glyph.className='home-daily-clock-glyph'
      a.append(glyph)
      face.append(a)
      beam.append(b)
      return {glyph, sheen:b}
    })
    face.append(beam)
    clock.replaceChildren(face)
    const events=new AbortController(), opts={signal:events.signal}
    let active=false, pointer=0, x=0, alpha=0, id=0, last=0, enter=false
    const available=()=>clock.isConnected&&!document.hidden&&!reduced.matches&&!forced.matches&&
      document.documentElement.dataset.rikaPresentation!=='hidden'&&window.RikaPresentation?.isForeground?.()!==false
    function paint(){
      beam.style.setProperty('--rika-clock-beam-x',x.toFixed(2)+'px')
      beam.style.setProperty('--rika-clock-beam-alpha',alpha.toFixed(3))
    }
    function clear(){
      if(id)cancelAnimationFrame(id)
      id=last=0;active=enter=false;x=alpha=0
      beam.removeAttribute('style')
    }
    function request(){if(!id)id=requestAnimationFrame(tick)}
    function tick(time){
      id=0
      if(!available()){clear();return}
      const elapsed=last?Math.min(48,time-last):1000/60
      last=time
      let moving=false
      if(active){
        const box=face.getBoundingClientRect()
        if(!box.width||!box.height){clear();return}
        const goal=clamp(pointer-box.left,0,box.width)
        if(enter){x=goal;enter=false}
        else x+=(goal-x)*(1-Math.exp(-elapsed/43))
        moving=Math.abs(goal-x)>.10
        if(!moving)x=goal
      }
      const goalAlpha=active?1:0
      alpha+=(goalAlpha-alpha)*(1-Math.exp(-elapsed/(active?49:65)))
      const fading=Math.abs(goalAlpha-alpha)>.005
      if(!fading)alpha=goalAlpha
      paint()
      if(moving||fading)request()
      else{last=0;if(!active)clear()}
    }
    function point(e){
      if(!available()||!(e.pointerType==='mouse'||e.pointerType==='pen'))return
      if(!active&&alpha<.12)enter=true
      pointer=e.clientX
      active=true
      request()
    }
    function leave(){if(!active)return;active=false;enter=false;request()}
    face.addEventListener('pointerenter',point,opts)
    face.addEventListener('pointermove',point,opts)
    face.addEventListener('pointerleave',leave,opts)
    face.addEventListener('pointercancel',clear,opts)
    document.addEventListener('visibilitychange',clear,opts)
    window.addEventListener('rika-presentation-change',clear,opts)
    window.addEventListener('blur',clear,opts)
    const repositionWave=()=>{if(active)request()}
    window.addEventListener('resize',repositionWave,opts)
    window.addEventListener('rika-sidebar-settled',repositionWave,opts)
    reduced.addEventListener('change',clear,opts)
    forced.addEventListener('change',clear,opts)
    const watcher=new MutationObserver(()=>{if(!available())clear()})
    watcher.observe(document.documentElement,{attributes:true,attributeFilter:['data-rika-presentation']})
    return {
      clock,
      update(text){slots.forEach(({glyph,sheen},i)=>{
        if(glyph.textContent!==text[i]){glyph.textContent=text[i];sheen.dataset.letter=text[i]}
      })},
      dispose(){clear();events.abort();watcher.disconnect()},
    }
  }
  let current
  window.RikaDailyClockWave=Object.freeze({
    update(clock,text){
      if(!clock||!/^\d\d:\d\d:\d\d$/.test(text))return
      if(current?.clock!==clock){current?.dispose();current=bind(clock)}
      current.update(text)
    },
  })
})()
