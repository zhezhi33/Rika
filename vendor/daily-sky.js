'use strict';
/* Read-only weather UI; passwords, platform accounts and raw IP addresses never enter this module. */
(() => {
  const m=window.RikaDailySkyModel
  if(!m)return
  const $=id=>document.getElementById(id)
  const savedKey='rika.daily-sky-v1', cacheKey='rika.daily-sky-cache-v1'
  const min=60_000, ageFresh=20*min, ageOld=180*min
  const motor=matchMedia('(prefers-reduced-motion: reduce)')
  function load(key){try{return JSON.parse(localStorage.getItem(key)||'null')}catch{return null}}
  function save(key,v){try{if(v===null)localStorage.removeItem(key);else localStorage.setItem(key,JSON.stringify(v))}catch{}}
  const stored=load(savedKey)
  const savedPlace=m.place(stored?.place,stored?.place?.source)
  let prefs={mode:stored?.mode==='weather'?'weather':'sun',allowed:stored?.allowed===true,place:stored?.allowed===true?savedPlace:null}
  const keyAt=p=>p?p.lat+','+p.lon:''
  const warm=load(cacheKey)
  let latest=prefs.allowed&&warm?.key===keyAt(prefs.place)&&Number.isFinite(warm?.data?.received)&&
    warm.data.received<=Date.now()&&Date.now()-warm.data.received<ageOld&&Array.isArray(warm.data.rows)?warm.data:null
  let activeForecast=null, uiJob=null, nextTry=0, failed=0, revision=0, label='', chart=null
  const states=new WeakMap()
  const WEATHER='https://api.open-meteo.com/v1/forecast'
  const QUALITY='https://air-quality-api.open-meteo.com/v1/air-quality'
  const GEO='https://geocoding-api.open-meteo.com/v1/search'
  const IP='https://get.geojs.io/v1/ip/geo.json'
  // Only these fixed HTTPS endpoints. Calls never include cookies or the app's URL.
  async function ask(base,params,signal){
    const u=new URL(base)
    for (const [k,v] of Object.entries(params))u.searchParams.set(k,v)
    const response=await fetch(u,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',
      signal:AbortSignal.any([signal,AbortSignal.timeout(8500)])})
    if (!response.ok){const e=Error('weather service '+response.status);e.retryAfter=response.headers.get('Retry-After');throw e}
    return response.json()
  }
  function clearData({persist=true}={}){
    activeForecast?.abort();activeForecast=null
    latest=null;nextTry=0;failed=0;revision++
    if(persist)save(cacheKey,null)
  }
  function cancelLookup(){
    uiJob?.abort();uiJob=null
    if($('dailySkySearch'))$('dailySkySearch').disabled=false
    if($('dailySkyIpAccept'))$('dailySkyIpAccept').disabled=false
  }
  function visibleHome(){
    const hero=document.querySelector('#dailyRow .home-daily-hero')
    return hero&&hero.getClientRects().length&&document.documentElement.dataset.rikaPresentation!=='hidden'?hero:null
  }
  function persist(){save(savedKey,prefs)}
  function stamp(msg=''){
    label=msg
    if($('dailySkyStatus'))$('dailySkyStatus').textContent=label
  }
  function sync(){
    if($('dailySkyMode'))$('dailySkyMode').value=prefs.mode
    if($('dailySkyOptions'))$('dailySkyOptions').hidden=prefs.mode!=='weather'
    if($('dailySkyAllow'))$('dailySkyAllow').setAttribute('aria-checked',String(prefs.allowed))
    if($('dailySkyLocation'))$('dailySkyLocation').hidden=!prefs.allowed
    if($('dailySkyLocationLabel')){
      const p=prefs.place
      const suffix=p?.source==='ip'?' · IP 估算，VPN 可能影响':p?.source==='zone'?' · 系统时区的代表城市':''
      $('dailySkyLocationLabel').textContent=p?'天气位置：'+p.label+suffix:'尚未选择天气位置'
      $('dailySkyForget').hidden=!p
    }
    if(!prefs.allowed&&$('dailySkyIpConsent'))$('dailySkyIpConsent').hidden=true
  }
  function redraw(){
    revision++
    const h=visibleHome()
    if(h)update(h,new Date())
  }
  function pick(p){
    if(!p||!prefs.allowed)return
    if(keyAt(p)!==keyAt(prefs.place))clearData()
    prefs={...prefs,place:p};persist();sync()
    $('dailySkyCityResults')?.replaceChildren()
    if($('dailySkyIpConsent'))$('dailySkyIpConsent').hidden=true
    stamp('已选择 '+p.label)
    redraw()
  }
  function readyWeather(now){
    const p=prefs.place
    if(prefs.mode!=='weather'||!prefs.allowed||!p||activeForecast||navigator.onLine===false)return
    const real=Date.now()
    if(real<nextTry)return
    if(latest&&real-latest.received<ageFresh&&m.slot(latest,now))return
    const ac=activeForecast=new AbortController(), key=keyAt(p)
    const coord={latitude:p.lat,longitude:p.lon}
    const fields=m.weatherKeys.join(',')
    const same=()=>activeForecast===ac&&prefs.mode==='weather'&&prefs.allowed&&key===keyAt(prefs.place)
    void (async()=>{
      try{
        const [f,air]=await Promise.all([
          ask(WEATHER,{...coord,current:fields,hourly:fields,forecast_days:'2',timeformat:'unixtime',timezone:'auto'},ac.signal),
          ask(QUALITY,{...coord,current:'pm2_5',forecast_days:'1',timeformat:'unixtime',timezone:'auto'},ac.signal).catch(()=>null),
        ])
        if(!same())return
        const data=m.forecast(f,air,Date.now())
        if(!data)throw Error('malformed forecast')
        failed=0;nextTry=Date.now()+ageFresh;latest=data
        save(cacheKey,{key,data})
      } catch(error){
        if(!same())return
        failed=Math.min(5,failed+1)
        const retry=m.number(error.retryAfter)
        const until=Date.parse(error.retryAfter||'')
        const wait=retry!==null?retry*1000:Number.isFinite(until)?until-Date.now():0
        nextTry=Date.now()+Math.max(Math.min(360*min,wait),Math.min(32*min,min*2**failed))
      } finally {
        if(activeForecast===ac){activeForecast=null;redraw()}
      }
    })()
  }
  function node(tag,cls,text){
    const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e
  }
  const sprite={
    cloud:'M5 15a3.7 3.7 0 0 1 1-7.2A5.8 5.8 0 0 1 17 7a4.1 4.1 0 0 1 1 8z',
    clear:'M12 6V3m0 18v-3m6.36-12.36 2.12-2.12M3.52 20.48l2.12-2.12M18 12h3M3 12h3m12.36 6.36 2.12 2.12M3.52 3.52l2.12 2.12 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
    'clear-night':'M18.8 16.7A8.4 8.4 0 0 1 8 5.2a8.4 8.4 0 1 0 10.8 11.5z',
    fog:'M3 13h16m-14 4h14M3 21h16M6 10a4.8 4.8 0 0 1 9.2-1.5 2 2 0 0 1 2 1.5',
    rain:'M5 14A3.5 3.5 0 0 1 5 7a5.8 5.8 0 0 1 11.3-.6 3.8 3.8 0 1 1 1 7.6ZM6.5 18l-1 2m6-2-1 2m6-2-1 2',
    storm:'M5 14A3.5 3.5 0 0 1 5 7a5.8 5.8 0 0 1 11.3-.6 3.8 3.8 0 1 1 1 7.6H14m-2 0-2.3 4H13l-2 3.5',
    snow:'M5 14A3.5 3.5 0 0 1 5 7a5.8 5.8 0 0 1 11.3-.6 3.8 3.8 0 1 1 1 7.6ZM7 18v3m-1.3-2.2 2.6 1.5m-2.6 0 2.6-1.5M15 18v3m-1.3-2.2 2.6 1.5m-2.6 0 2.6-1.5',
    hail:'M5 14A3.5 3.5 0 0 1 5 7a5.8 5.8 0 0 1 11.3-.6 3.8 3.8 0 1 1 1 7.6ZM8 19a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0zm8 0a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0z',
  }
  const svgNS='http://www.w3.org/2000/svg'
  const svg=(tag,attrs)=>{const el=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el}
  function icon(type) {
    const graphic=svg('svg',{viewBox:'0 0 24 24','aria-hidden':'true',class:'home-sky-icon'})
    const key=({haze:'fog','snow-heavy':'snow',mix:'snow'})[type]||type
    graphic.append(svg('path',{d:sprite[key]||sprite.cloud,fill:'none',stroke:'currentColor','stroke-width':'1.45','stroke-linecap':'round','stroke-linejoin':'round'}))
    return graphic
  }
  function solarViewport(plot){
    // Fit the full curve once per day/zone, keeping the horizon in view for polar days.
    // A single SVG mapping keeps equal vertical margins without bending either side.
    let low=plot.horizon,high=plot.horizon
    for(let i=0;i<=576;i++){
      const y=plot.at(i*100/576)
      low=Math.min(low,y);high=Math.max(high,y)
    }
    const height=Math.max(high-low,2)/.66
    return {top:(low+high-height)/2,height}
  }
  function drawSolar(layer,now){
    const at=m.zonePlace(now),key=m.keyOf(now)+'|'+at.zone
    if(chart?.key!==key){
      const plot=m.sunChart(now,at)
      chart={key,plot,viewport:solarViewport(plot)}
    }
    const plot=node('div','home-sky-plot')
    const {top,height}=chart.viewport
    const g=svg('svg',{viewBox:[0,top,100,height].join(' '),preserveAspectRatio:'none','aria-hidden':'true'})
    const {ticks,horizon,events,path}=chart.plot
    for(const x of ticks)g.append(svg('line',{x1:x,y1:top+height*.01,x2:x,y2:top+height,class:'home-sky-grid'}))
    for(const offset of [.12,.25,.38,.51]){
      const y=top+height*offset
      g.append(svg('line',{x1:'0',y1:y,x2:'100',y2:y,class:'home-sky-grid home-sky-grid--horizontal'}))
    }
    g.append(svg('line',{x1:'0',y1:horizon,x2:'100',y2:horizon,class:'home-sky-horizon'}))
    g.append(svg('path',{d:path,class:'home-sky-curve'}))
    plot.append(g,node('span','home-sky-dot'))
    const axis=node('div','home-sky-axis')
    for(const [i,t] of ['0时','6时','12时','18时','24时'].entries()){
      const label=node('span','',t)
      label.style.setProperty('--sky-tick',ticks[i]+'%')
      axis.append(label)
    }
    axis.setAttribute('aria-hidden','true')
    const time=(v)=>v===null?'—':String(Math.floor(v/60)).padStart(2,'0')+':'+String(v%60).padStart(2,'0')
    const about=(at.approx?'按系统时区示意':at.label+'时区代表点估算')+' · 日出 '+time(events.rise)+' / 日落 '+time(events.set)
    layer.setAttribute('role','img');layer.setAttribute('aria-label',about);layer.title=about
    layer.dataset.skyType='sun'
    layer.append(plot,axis)
    setDot(layer,now)
    return key
  }
  function setDot(layer,now){
    const dot=layer.querySelector('.home-sky-dot')
    if(!dot||!chart)return
    const point=m.currentSun(now,chart.plot)
    dot.style.setProperty('--sky-x',point.x.toFixed(4)+'%')
    const {top,height}=chart.viewport
    dot.style.setProperty('--sky-y',((point.y-top)*100/height).toFixed(4)+'%')
    dot.toggleAttribute('data-day',point.day)
  }
  function drawWeather(layer,now){
    const h=prefs.allowed&&latest&&Date.now()-latest.received<ageOld?m.slot(latest,now):null
    let type='unknown', status, wetStorm=false
    const p=prefs.place
    if(h&&p){
      const [style,name]=m.weatherClass(h,latest.air);type=style;wetStorm=type==='storm'&&name==='雷阵雨'
      const cached=Date.now()-latest.received>ageFresh||navigator.onLine===false||failed
      const source=p.source==='zone'?'时区估算':p.source==='ip'?'IP 估算':'手选城市'
      const meta=node('div','home-sky-weather-info')
      meta.append(icon(type),node('span','home-sky-temperature',Math.round(h.temp)+'°'),node('span','home-sky-condition',name))
      const sub=node('div','home-sky-weather-sub',p.label+(cached?' · 缓存':''))
      sub.title=p.label+' · '+source+' · '+name+(cached?' · 缓存预报':'')
      meta.setAttribute('aria-label',p.label+'，'+Math.round(h.temp)+'度，'+name+(cached?'，缓存预报':''))
      const by=node('a','home-sky-by',type==='haze'?'Open-Meteo · CAMS':'Open-Meteo')
      by.href='https://open-meteo.com/';by.target='_blank';by.rel='noopener noreferrer';by.title='天气预报数据：Open-Meteo · CC BY 4.0'
      layer.append(meta,sub,by)
    } else {
      status=!prefs.allowed?'天气未启用联网':!p?'请在设置里选择天气位置':navigator.onLine===false?'离线 · 暂无天气':failed?'天气暂不可用':'正在获取天气…'
      const note=node('span','home-sky-status',status)
      layer.append(note)
    }
    layer.dataset.skyType=type
    layer.dataset.rikaWet=wetStorm?'yes':'no'
    layer.dataset.rikaRain=String(Math.min(1,Math.max(0,(h?.rain||0)+(h?.showers||0))))
    if(type==='storm'||type==='hail'){
      const flash=svg('svg',{viewBox:'0 0 30 36',class:'home-sky-lightning','aria-hidden':'true'})
      flash.append(svg('path',{d:'M17 3 6 21h9l-2 13 12-19h-9l1-12z',fill:'currentColor'}));layer.prepend(flash)
    }
    const drops=m.rainDropCount(h)
    const count=({rain:drops,storm:wetStorm?drops:0,snow:8,'snow-heavy':14,hail:8,mix:12})[type]||0
    if(count){
      const decor=node('div','home-sky-precip')
      decor.setAttribute('aria-hidden','true')
      for(let i=0;i<count;i++){
        const rainDrop=type==='rain'||wetStorm||type==='mix'&&i%2===0
        const particle=node('i',rainDrop?'home-sky-rain-drop':type==='mix'?'home-sky-flake':'')
        const phase={
          '--at':(7+((i*37+3)%88))+'%',
          '--delay':(-.143*((i*17)%19))+'s',
          '--speed':(.66+(i%5)*.175)+'s',
        }
        for(const [k,v] of Object.entries(phase))particle.style.setProperty(k,v)
        if(rainDrop)particle.style.setProperty('--drop-length',(11+i%5*2)+'px')
        decor.append(particle)
        if(rainDrop&&i%3===0){
          // Match the pace and phase of every third actual drop at the lower frame.
          const splash=node('b','home-sky-rain-contact')
          for(const [k,v] of Object.entries(phase))splash.style.setProperty(k,v)
          decor.append(splash)
        }
      }
      layer.prepend(decor)
    }
  }
  function update(hero,now=new Date()){
    const root=hero?.querySelector('.home-daily-sky')
    if(!root)return
    const day=m.keyOf(now), mm=now.getHours()*60+now.getMinutes(), prev=states.get(hero)
    if(prev&&prev.day===day&&prev.mm===mm&&prev.rev===revision)return
    const layer=root.querySelector('.home-sky-current')
    const dateNode=hero.querySelector('.home-daily-date')
    const rolled=prev&&prev.day!==day
    const swap=!prev||prev.rev!==revision||rolled||!layer
    if(dateNode&&dateNode.textContent!==m.labelOf(now))dateNode.textContent=m.labelOf(now)
    if(swap||prefs.mode==='weather'){
      // A weather reading only changes per chosen period, network result, or day boundary.
      // Minute ticks move the solar marker but do not create duplicate animated weather nodes.
      const h=prefs.mode==='weather'&&prefs.allowed&&latest&&Date.now()-latest.received<ageOld?m.slot(latest,now):null
      const presentation=h?.t||0
      const stale=!!(latest&&Date.now()-latest.received>ageFresh)
      const must=swap||presentation!==prev?.presentation||prev?.offline!==(navigator.onLine===false)||prev?.stale!==stale
      if(must){
        const next=node('div','home-sky-current')
        if(prefs.mode==='sun')drawSolar(next,now);else drawWeather(next,now)
        if(rolled&&layer&&!motor.matches){
          layer.classList.replace('home-sky-current','home-sky-previous')
          layer.setAttribute('aria-hidden','true')
          next.classList.add('home-sky-enter')
          root.querySelectorAll('.home-sky-previous').forEach(el=>{if(el!==layer)el.remove()})
          root.append(next)
          setTimeout(()=>{layer.remove();next.classList.remove('home-sky-enter')},760)
          if(dateNode?.animate)dateNode.animate([{opacity:.44},{opacity:1}],{duration:550,easing:'ease-out'})
        }else root.replaceChildren(next)
        root.dataset.mode=prefs.mode
        root.dataset.day=day
        window.RikaWeatherScene?.sync(hero,next)
      }
      states.set(hero,{day,mm,rev:revision,presentation,stale,offline:navigator.onLine===false})
    } else {
      setDot(layer,now)
      states.set(hero,{...prev,mm})
    }
    if(prefs.mode==='weather')readyWeather(now)
  }

  async function chooseBySearch(){
    if(!prefs.allowed||prefs.mode!=='weather')return
    const text=m.clean($('dailySkyCity')?.value,60)
    if(text.length<2){stamp('请输入至少两个字符的城市名。');return}
    cancelLookup()
    const ac=uiJob=new AbortController(),list=$('dailySkyCityResults')
    $('dailySkySearch').disabled=true
    list.replaceChildren()
    stamp('正在查找城市…')
    try{
      const out=await ask(GEO,{name:text,count:'7',language:'zh',format:'json'},ac.signal)
      if(uiJob!==ac||!prefs.allowed||prefs.mode!=='weather')return
      for(const x of (Array.isArray(out?.results)?out.results.slice(0,7):[])){
        const place=m.place(x,'city')
        if(!place)continue
        const suffix=[m.clean(x.admin1),m.clean(x.country)].filter(y=>y&&y!==place.label).join(' · ')
        const b=node('button','btn-ghost',place.label+(suffix?' · '+suffix:''))
        b.type='button';b.addEventListener('click',()=>pick(place));list.append(b)
      }
      stamp(list.children.length?'选择一个城市。':'没有找到城市，可试试英文名。')
    }catch{if(uiJob===ac)stamp('城市查询暂不可用。')}
    finally{if(uiJob===ac){uiJob=null;$('dailySkySearch').disabled=false}}
  }
  async function locateOnce(){
    if(!prefs.allowed||prefs.mode!=='weather'||$('dailySkyIpConsent').hidden)return
    cancelLookup()
    const ac=uiJob=new AbortController()
    $('dailySkyIpAccept').disabled=true
    stamp('正在估算 IP 所在城市…')
    try{
      const out=await ask(IP,{},ac.signal), p=m.place(out,'ip')
      if(uiJob!==ac||!prefs.allowed||prefs.mode!=='weather')return
      if(!p){stamp('没有找到 IP 所在城市，请手动选择。');return}
      // The raw IP from the provider response is deliberately never read or stored.
      pick(p)
    }catch{if(uiJob===ac)stamp('IP 定位暂不可用，请手动选择城市。')}
    finally{if(uiJob===ac){uiJob=null;$('dailySkyIpAccept').disabled=false;$('dailySkyIpConsent').hidden=true}}
  }
  function init(){
    if(!$('dailySkyMode'))return
    $('dailySkyMode').addEventListener('change',e=>{
      if(!['sun','weather'].includes(e.target.value))return
      prefs.mode=e.target.value
      if(prefs.mode==='sun'){activeForecast?.abort();activeForecast=null;cancelLookup();$('dailySkyIpConsent').hidden=true}
      persist();sync();redraw()
    })
    $('dailySkyAllow').addEventListener('click',()=>{
      prefs.allowed=!prefs.allowed
      if(!prefs.allowed){prefs.place=null;clearData();cancelLookup();$('dailySkyCityResults').replaceChildren();stamp('天气联网已关闭。')}
      persist();sync();redraw()
    })
    $('dailySkySearch').addEventListener('click',chooseBySearch)
    $('dailySkyCity').addEventListener('keydown',e=>{
      if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();chooseBySearch()}
    })
    $('dailySkyZone').addEventListener('click',()=>{
      const using=m.zonePlace(new Date())
      if(using.approx){stamp('系统时区没有可用的代表城市，请手选。');return}
      pick(m.place(using,'zone'))
    })
    $('dailySkyIp').addEventListener('click',()=>{$('dailySkyIpConsent').hidden=false;$('dailySkyIpAccept').focus()})
    $('dailySkyIpCancel').addEventListener('click',()=>{cancelLookup();$('dailySkyIpConsent').hidden=true;$('dailySkyIp').focus()})
    $('dailySkyIpAccept').addEventListener('click',locateOnce)
    $('dailySkyForget').addEventListener('click',()=>{
      prefs.place=null;persist();clearData();cancelLookup();sync();stamp('已清除天气位置和本地缓存。');redraw()
    })
    window.addEventListener('online',redraw);window.addEventListener('offline',redraw)
    window.addEventListener('rika-presentation-change',()=>{if(visibleHome())redraw()})
    sync()
  }
  init()
  window.RikaDailySky=Object.freeze({update})
})()

