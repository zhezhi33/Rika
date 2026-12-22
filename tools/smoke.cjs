'use strict'
// 隔离用户目录、无外网、静音。--packaged 从 win-unpacked 的 ASAR 加载全部界面。
const { app, BrowserWindow, ipcMain, session } = require('electron')
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'rika-smoke-'))
const root = process.argv.includes('--packaged') ? path.resolve(process.env.RIKA_TEST_ASAR || 'dist/win-unpacked/resources/app.asar') : path.resolve(__dirname, '..')
const base = 'http://127.0.0.1:18231'
app.setPath('userData', profile)
if (process.argv.includes('--home-daily')) {
  app.commandLine.appendSwitch('use-angle','swiftshader')
  app.commandLine.appendSwitch('enable-unsafe-swiftshader')
} else app.disableHardwareAcceleration()
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required')
app.on('window-all-closed', () => {})
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
let win, ready = 0, close = 0, back = 0, loginDelay = 0
const errors = [], queries = []
const localDownloads = path.join(profile,'RIKA Music')
const downloadRecords = [], openedRecords = []
const fixtureData = Buffer.alloc(48044)
fixtureData.write('RIFF',0); fixtureData.write('WAVEfmt ',8); fixtureData.write('data',36)
for (const [pos,value] of [[4,48036],[16,16],[24,8000],[28,16000],[40,48000]]) fixtureData.writeUInt32LE(value,pos)
for (const [pos,value] of [[20,1],[22,1],[32,2],[34,16]]) fixtureData.writeUInt16LE(value,pos)
let mediaServer
async function startDownloadFixture() {
  const { transfer, existing } = require(path.join(root,'electron/downloads.js'))
  let failOnce = true
  mediaServer=require('node:http').createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost')
    const media=url.searchParams.get('u')
    if (url.pathname!=='/media'||!['https://m1.music.126.net/16.wav','https://m1.music.126.net/17.wav'].includes(media)) {
      res.writeHead(403);res.end();return
    }
    downloadRecords.push(media)
    if (media.endsWith('/17.wav')&&failOnce) { failOnce=false;res.writeHead(502);res.end();return }
    res.writeHead(200,{'content-type':'audio/wav','content-length':fixtureData.length})
    res.write(fixtureData.subarray(0,16000))
    setTimeout(()=>res.end(fixtureData.subarray(16000)),400)
  })
  await new Promise((resolve,reject)=>mediaServer.listen(0,'127.0.0.1',resolve).once('error',reject))
  ipcMain.handle('rika-download:start',async(event,track)=>{
    assert.equal(event.sender,win.webContents)
    try {
      const result=await transfer({dir:localDownloads,port:mediaServer.address().port,track,
        onProgress:p=>event.sender.send('rika-download:progress',{id:track.id,...p})})
      return {ok:true,...result}
    } catch(err) { return {ok:false,error:err.message} }
  })
  ipcMain.handle('rika-download:file',async(event,act,key,name)=>{
    assert.equal(event.sender,win.webContents)
    try {
      const file=await existing(localDownloads,key,name)
      if (act==='reveal') openedRecords.push([key,name])
      if (act==='read') return {ok:true,type:file.type,bytes:fs.readFileSync(file.target)}
      return {ok:true,size:file.size}
    } catch { return {ok:false} }
  })
}

async function open(url, width=1120, height=640) {
  if (win) win.destroy()
  win = new BrowserWindow({
    show:false, frame:false, useContentSize:true, width, height,
    webPreferences:{ preload:path.join(root,'electron/preload.js'), sandbox:false,
      nodeIntegration:false, contextIsolation:true, backgroundThrottling:false }
  })
  win.webContents.setAudioMuted(true)
  win.webContents.on('console-message', (_,level,txt,line) => {
    if (level >= 3 && /Uncaught|ReferenceError|SyntaxError|TypeError/.test(txt)) errors.push(url+':'+line+' '+txt)
  })
  await win.loadURL(base + url)
  await win.webContents.executeJavaScript('('+helpers.toString()+')()')
}
async function check(label, fn, ...args) {
  const value = await win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true)
  assert.deepEqual(errors,[])
  console.log('PASS',label,JSON.stringify(value ?? ''))
}
function helpers() {
  const q = s => document.querySelector(s)
  const delay = ms => new Promise(r=>setTimeout(r,ms))
  function ok(value,label) { if (!value) throw Error(label) }
  async function until(fn,ms=5000) {
    const end = performance.now()+ms
    while (!fn()) { if (performance.now()>end) throw Error('timeout '+fn+' '+JSON.stringify([r?.state.index,r?.state.mode,r?.state.playing,r?.waInfo(),r?.audioNext.index])); await delay(35) }
  }
  function wav(name,seconds=3) {
    const samples = 8000 * seconds
    const buffer = new ArrayBuffer(samples*2+44), data = new DataView(buffer)
    const text = (pos,s) => [...s].forEach((c,i)=>data.setUint8(pos+i,c.charCodeAt(0)))
    text(0,'RIFF'); text(8,'WAVEfmt '); text(36,'data')
    for (const [i,v] of [[4,samples*2+36],[16,16],[24,8000],[28,16000],[40,samples*2]]) data.setUint32(i,v,true)
    for (const [i,v] of [[20,1],[22,1],[32,2],[34,16]]) data.setUint16(i,v,true)
    return new File([buffer],name+'.wav',{type:'audio/wav'})
  }
  function add(files) {
    const dt = new DataTransfer()
    files.forEach(f=>dt.items.add(f))
    const input = q('input[accept^="audio/"]')
    input.files = dt.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const song = (name,id,dur=10) => ({key:'netease-'+id,source:'netease',name,id,artist:'测试歌手',dur})
  const dbl = selector => q(selector).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))
  const click = selector => q(selector).click()
  Object.assign(window,{r:window.__rika,q,delay,until,ok,wav,add,song,dbl,click})
  window.confirm = ()=>false
}
async function artistAndLyrics() {
  await open('/?v=local',1280,800)
  await check('artist tabs: partial failure, retry, stale results, QQ envelopes',async()=>{
    const real=window.fetch
    let attempts=0, albumAttempts=0, release
    const track={id:18,name:'热门单曲',ar:[{name:'示例'}]}
    window.fetch=async (url,...args)=>{
      const path=String(url)
      if(path.startsWith('/nc/artist/top/song')) return Response.json({songs:[track]})
      if(path.startsWith('/nc/artist/songs')) {
        if(!attempts++) throw Error('offline')
        return Response.json({songs:[track,{...track,id:19}],total:2})
      }
      if(path.startsWith('/nc/artist/album')) {
        albumAttempts++
        if(albumAttempts===1) {await delay(110);return Response.json({code:503})}
        if(albumAttempts===2) return Response.json({hotAlbums:[{id:22,name:'测试专辑'}]})
        return new Promise(resolve=>{release=()=>resolve(Response.json({hotAlbums:[]}))})
      }
      if(path.startsWith('/qq/getSingerHotsong')) return Response.json({response:{singer:{data:{songlist:[{songInfo:{mid:'abc',name:'QQ 曲目'}}],total_song:1}}}})
      if(path.startsWith('/qq/getSingerAlbum')) return Response.json({response:{singer:{data:{list:[{albumMID:'xyz',albumName:'QQ 专辑'}]}}}})
      return real(url,...args)
    }
    const card={source:'netease',id:'15',name:'示例'}
    await r.openSinger(card)
    ok(r.singer.songs.length===1&&!q('#singerSongRetry').hidden,'partial list')
    click('#singerSongRetry')
    await until(()=>!r.singer.loading)
    ok(r.singer.songs.length===2&&r.singer.done,'retry without duplicates')
    click('[data-singer-tab="album"]')
    ok(!q('#singerAlbumLoading').hidden&&!q('#singerAlbums').textContent,'no empty during load')
    await until(()=>!r.singer.albumLoading)
    ok(!q('#singerAlbumRetry').hidden&&q('#singerAlbums').textContent.includes('失败'),'album error')
    click('#singerAlbumRetry')
    await until(()=>q('#singerAlbums').textContent.includes('测试专辑'))
    await r.openSinger(card)
    click('[data-singer-tab="album"]')
    await until(()=>release)
    await r.openSinger({source:'qq',id:'23',name:'另一位'})
    click('[data-singer-tab="album"]')
    await until(()=>q('#singerAlbums').textContent.includes('QQ 专辑'))
    release();await delay(80)
    ok(r.singer.albums[0].id==='xyz'&&r.singer.songs[0].mid==='abc','stale artist response')
    window.fetch=real
  })
  await check('lyric page retry, video resume and desktop timing',async()=>{
    const real=window.fetch
    const t=song('歌词测试',9312,12)
    let mode='empty'
    window.fetch=async (url,...args)=>{
      if(String(url).startsWith('/nc/lyric')) return Response.json(mode==='empty'?{}:mode==='line'
        ? {lrc:{lyric:'[00:00.00]测试整行\n[00:04.00]第二句'}}
        : {yrc:{lyric:'[0,4000](0,1000,0)甲(3000,1000,0)乙'}})
      return real(url,...args)
    }
    r.urlCacheSet(r.urlKeyOf(t),{url:URL.createObjectURL(wav(t.name,12)),note:''})
    await r.playAt([t],0)
    click('#nowCover')
    await until(()=>r.lyrics.open && r.lyrics.failed && q('#lfAmll .Q2PpKa_cover'))
    ok(!q('#lfLyricStatus').hidden&&!q('#lfLyricRetry').hidden,'missing lyric retry')
    mode='line'
    click('#lfLyricRetry')
    await until(()=>r.lyrics.lines.length===2&&q('#lfLyricStatus').hidden)
    await delay(350)
    const video=document.createElement('video')
    let plays=0, paused=false
    Object.defineProperty(video,'paused',{get:()=>paused})
    video.className='amll-motion-cover'
    video.play=async()=>{plays++;paused=false}
    video.pause=()=>{paused=true}
    q('#lfAmll .Q2PpKa_cover').append(video)
    r.closeLyrics()
    ok(paused,'pause hidden cover')
    click('#nowCover')
    await until(()=>plays>0&&!paused)
    const ch=new BroadcastChannel('rika-desktop-lyric')
    let frame
    ch.onmessage=e=>{if(e.data.type==='state')frame=e.data}
    window.__rikaPositionSec=()=>1
    click('#lyricBtnMain')
    await until(()=>frame?.text==='测试整行')
    ok(frame.pct==='100%'&&!frame.words,'LRC stays fully lit '+frame.pct)
    mode='word'
    click('#lyricRetryBtn')
    await until(()=>frame?.text==='甲乙')
    ok(frame.pct==='50.00%','YRC timestamp '+frame.pct)
    click('[data-dl-set-bool="wordByWord"]')
    await until(()=>frame.pct==='100%')
    click('#lyricBtnMain');ch.close();r.closeLyrics();click('#queueClear')
    window.fetch=real
  })
}

async function homeDailyGlass() {
  await open('/',1280,800)
  await win.webContents.executeJavaScript("q('#rikaSplashBackdrop')?.click()")
  await check('home daily official GlassCard and aligned folder',async()=>{
    await until(()=>q('.home-daily-hero .rika-home-glass-card canvas'))
    const mount=q('.home-daily-hero > .rika-home-glass-card')
    const folder=q('.glass-folder')
    ok(!q('.gf-dot')&&q('.gf-title').getBoundingClientRect().left===q('.gf-sub').getBoundingClientRect().left,'left-aligned title/subtitle')
    ok(mount.getAttribute('aria-hidden')==='true'&&getComputedStyle(mount).pointerEvents==='none','decorative card')
    ok(folder.getBoundingClientRect().width===204,'preserve folder scale')
    await delay(450)
    return { official:true, rendered:mount.hasAttribute('data-glass-ready'), width:mount.getBoundingClientRect().width }
  })
  const pixelPoint = await win.webContents.executeJavaScript('('+async function(){
    function fmt(v){return [v.getFullYear(),String(v.getMonth()+1).padStart(2,'0'),String(v.getDate()).padStart(2,'0')].join('-')}
    const now=new Date()
    const today=fmt(now)
    const mkAgo=n=>{const d=new Date(now);d.setDate(d.getDate()-n);return fmt(d)}
    window.dailyFixture={today,old:mkAgo(3),newer:mkAgo(1),fail:mkAgo(2)}
    r.state.daily={songs:[{...song('今日推荐',545),key:'nc-545'}]}
    r.state.detail={kind:'daily',source:'netease',key:'daily',id:'daily',name:'每日歌曲推荐',dailyDate:today,songs:r.state.daily.songs}
    r.state.view='detail'
    r.render()
    click('#dailyDateBtn')
    await delay(290)
    const pop=q('#dailyDatePop')
    const css=getComputedStyle(pop)
    ok(css.backdropFilter.includes('blur(17px)')&&css.backgroundColor.includes('0.52'),'translucent CSS '+css.backgroundColor+' '+css.backdropFilter)
    const panelRect=pop.getBoundingClientRect(), hostRect=pop.offsetParent.getBoundingClientRect()
    const bg=document.createElement('div')
    bg.id='homeDailySmokeBackground'
    Object.assign(bg.style,{position:'absolute',left:(panelRect.left-hostRect.left)+'px',top:(panelRect.top-hostRect.top)+'px',
      width:panelRect.width+'px',height:panelRect.height+'px',background:'rgb(100,100,100)',zIndex:'59'})
    pop.offsetParent.appendChild(bg)
    return [panelRect.left+14,panelRect.top+100,innerWidth,innerHeight,devicePixelRatio]
  }.toString()+')()')
  async function sample() {
    await wait(280)
    const [cx,cy]=pixelPoint
    const x=Math.floor(cx),y=Math.floor(cy)
    // Hidden Electron windows can return the previous compositor frame on the first capture.
    await win.webContents.capturePage({x,y,width:4,height:4})
    await wait(90)
    const img=await win.webContents.capturePage({x,y,width:4,height:4})
    const bytes=img.toBitmap()
    return [bytes[2],bytes[1],bytes[0]]
  }
  const stack = await win.webContents.executeJavaScript('document.elementsFromPoint('+pixelPoint[0]+','+pixelPoint[1]+').map(el=>el.id).filter(Boolean)')
  assert(stack.indexOf('dailyDatePop')>=0 && stack.indexOf('homeDailySmokeBackground')>stack.indexOf('dailyDatePop'),'color fixture not underneath calendar sample: '+stack)
  await sample()
  await win.webContents.executeJavaScript("q('#homeDailySmokeBackground').style.background='rgb(240,36,36)'")
  const red=await sample()
  await win.webContents.executeJavaScript("q('#homeDailySmokeBackground').style.background='rgb(35,85,245)'")
  const blue=await sample()
  assert(red[0]<210 && red[0] > blue[0]+35 && blue[2]>red[2]+35 && blue[2]<210,
    'date picker did not tint and transmit moving backdrop: '+JSON.stringify({red,blue,pixelPoint}))
  console.log('PASS live calendar compositing',JSON.stringify({red,blue}))
  await check('daily dates: latest success, stale failure, centered type, reduced motion',async()=>{
    q('#homeDailySmokeBackground').remove()
    const real=window.fetch
    const resolvers={}
    const {today,old,newer,fail}=dailyFixture
    const track=(name,id)=>({id,name,ar:[{name:'测试'}]})
    window.fetch=(url,...args)=> {
      const parsed=new URL(String(url),location.href)
      if (parsed.pathname==='/nc/history/recommend/songs/detail') {
        return new Promise(resolve=>{resolvers[parsed.searchParams.get('date')]=resolve})
      }
      return real(url,...args)
    }
    try {
      const date=ds=>{
        if(q('#dailyDatePop').hidden)click('#dailyDateBtn')
        let cell=q('.pl-cal-grid [data-cal-date="'+ds+'"]')
        if(!cell){
          const first=q('.pl-cal-grid [data-cal-date]').dataset.calDate
          click('[data-cal-nav="'+(ds<first ? '-1' : '1')+'"]')
          cell=q('.pl-cal-grid [data-cal-date="'+ds+'"]')
        }
        ok(cell&&!cell.disabled,'calendar cell '+ds)
        cell.click()
      }
      date(old);await until(()=>resolvers[old])
      date(newer);await until(()=>resolvers[newer])
      resolvers[newer](Response.json({code:200,data:{songs:[track('新日期',888)]}}))
      await until(()=>q('#detailTracks').textContent.includes('新日期'))
      ok(q('#detailTracks').getAnimations().length>0,'date transition')
      resolvers[old](Response.json({code:500,msg:'stale'}));await delay(130)
      ok(q('#detailLoading').hidden&&q('#detailTracks').textContent.includes('新日期'),'stale failure replaced active results')
      const art=q('#plArt').getBoundingClientRect(),group=q('.pl-art-cal-content').getBoundingClientRect()
      ok(Math.abs(art.top+art.height/2-(group.top+group.height/2))<3,'date tile content midpoint')
      date(fail);await until(()=>resolvers[fail])
      resolvers[fail](Response.json({code:500}));await until(()=>q('#detailLoading').textContent.includes('加载失败'))
      ok(!q('#detailLoading').hidden&&!q('#detailTracks').textContent.includes('新日期'),'failure must not show previous tracks')
      const mm=window.matchMedia
      window.matchMedia=q=>q.includes('prefers-reduced-motion')?{matches:true}:mm.call(window,q)
      try{date(today);await until(()=>q('#detailTracks').textContent.includes('今日推荐'))
        ok(q('#detailTracks').getAnimations().length===0,'reduced-motion fallback')
      }finally{window.matchMedia=mm}
    }finally{window.fetch=real}
  })
}

async function playerSurfaces() {
  await open('/?v=local',1280,800)
  await win.webContents.executeJavaScript("q('#rikaSplashBackdrop')?.click()")
  await check('queue uses the same backdrop from first frame, in both layouts',async()=>{
    const snapshots = []
    for (const view of ['classic','new']) {
      const btn=q('[data-layout-set="'+view+'"]')
      if(btn)btn.click()
      const drawer=q('#queuePanel')
      click('#queueBtn')
      const skin=()=>{const s=getComputedStyle(drawer); return [s.backgroundColor,s.backdropFilter,drawer.hasAttribute('data-glass-host')]}
      const first=skin()
      ok(drawer.classList.contains('is-open') && first[1].includes('blur(21px)') && !first[2], 'queue first '+view+' '+first)
      await delay(350)
      ok(JSON.stringify(skin())===JSON.stringify(first),'queue background changed during opening '+view+' '+skin())
      snapshots.push(first)
      click('#queueClose')
      await until(()=>drawer.hidden)
    }
    return snapshots
  })
  await check('AMLL queue and lyrics share one accessible selected treatment',async()=>{
    const t={...song('状态测试',711,10),key:'nc-711'}
    r.urlCacheSet(r.urlKeyOf(t),{url:URL.createObjectURL(wav(t.name,10)),note:''})
    await r.playAt([t],0)
    click('#nowCover')
    await until(()=>q('[data-rika-amll-view="queue"]') && q('[data-rika-amll-view="lyrics"]'))
    const qu=q('[data-rika-amll-view="queue"]')
    const ly=q('[data-rika-amll-view="lyrics"]')
    ok(ly.getAttribute('aria-pressed')==='true' && qu.getAttribute('aria-pressed')==='false','lyrics selected by default')
    const selected=getComputedStyle(ly).backgroundColor
    qu.click()
    await until(()=>qu.getAttribute('aria-pressed')==='true')
    ok(ly.getAttribute('aria-pressed')==='false' && q('#amllQueuePane').getAttribute('aria-hidden')==='false','queue shown alone')
    ok(getComputedStyle(qu).backgroundColor===selected,'shared treatment')
    ly.click()
    await until(()=>ly.getAttribute('aria-pressed')==='true' && qu.getAttribute('aria-pressed')==='false')
    ok(q('#amllQueuePane').getAttribute('aria-hidden')==='true', 'lyrics switch closes queue')
    r.closeLyrics();click('#queueClear')
    return selected
  })
  const source=fs.readFileSync(path.join(root,'electron/main.js'),'utf8')
  const nativeStart=source.indexOf("  pending.on('system-context-menu'")
  const nativeEnd=source.indexOf('  miniReady = false',nativeStart)
  assert(nativeStart>=0 && nativeEnd>nativeStart)
  const bind=new Function('pending','screen','process',source.slice(nativeStart,nativeEnd))
  const {screen}=require('electron')
  for (const layout of ['a','b']) {
    await open('/mini.html?layout='+layout,650,700)
    bind(win,screen,process)
    await check('mini '+layout+' client-area right-click opens settings',async layout=>{
      const card=q(layout==='a'?'#cardA':'#cardB')
      ok(card.getBoundingClientRect().width>0,'layout '+layout)
      const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:175,clientY:48})
      const ev=card.dispatchEvent(e)
      ok(!ev && !q('#menu').hidden && q('#menu').textContent.includes('横向长条'),'app context menu')
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
      ok(q('#menu').hidden,'escape')
    },layout)
    let prevented=false
    const bounds=win.getContentBounds()
    const pos={x:bounds.x+222,y:bounds.y+25}
    const point=process.platform==='win32' ? screen.dipToScreenPoint(pos) : pos
    win.emit('system-context-menu',{preventDefault(){prevented=true}},point)
    assert(prevented)
    await check('mini '+layout+' native-menu event opens same DOM settings',async()=>{
      await until(()=>!q('#menu').hidden)
      ok(Math.abs(parseFloat(q('#menu').style.left)-222)<=1 && Math.abs(parseFloat(q('#menu').style.top)-25)<=1,'DPI-aware position '+q('#menu').style.cssText)
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    })
    if (layout==='b') {
      win.webContents.send('mini:state',{title:'这是一条比较长的曲目名称用来验证小窗截断',artist:'RIKA',id:'2',source:'local',dur:120,pos:30,playing:true})
      await check('mini B preserves all controls in left-info/right-transport strip',async()=>{
        await until(()=>q('#titleB').textContent.includes('截断'))
        const a=q('#artB').getBoundingClientRect(),m=q('#titleB').getBoundingClientRect(),b=q('#playB').getBoundingClientRect(),c=q('#closeB').getBoundingClientRect(),card=q('#cardB').getBoundingClientRect()
        ok(a.right<m.left && m.right<b.left && b.right<c.left && c.right<=card.right,'geometry')
        ok(q('#seekB').value==='250' && !q('#seekB').disabled,'seek retained')
        click('#setB')
        ok(!q('#menu').hidden && q('#setB').getAttribute('aria-expanded')==='true','more settings')
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
        click('#metaB')
        await until(()=>getComputedStyle(q('#cardL')).display!=='none')
      })
      let preventedL=false
      win.emit('system-context-menu',{preventDefault(){preventedL=true}},point)
      assert(preventedL)
      await check('mini lyrics mode native right-click also shows the app menu',async()=>{
        await until(()=>!q('#menu').hidden)
        ok(q('#lyricsOpt').getAttribute('aria-checked')==='true','lyrics mode remains selected in same menu')
      })
    }
  }
}

async function searchFocus() {
  await open('/?v=local', 1280, 720)
  const wc=win.webContents
  wc.debugger.attach('1.3')
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'none'},{name:'prefers-reduced-motion',value:'no-preference'}]})
  await check('title search: native ink, stationary baseline, empty-focus glass glint', () => {
    const input=q('#searchInput')
    const glint=()=>getComputedStyle(q('#titleSearchWrap'),'::after')
    const measure=()=>{
      const {x,y,height}=input.getBoundingClientRect(), css=getComputedStyle(input), hint=getComputedStyle(input,'::placeholder')
      return [x+parseFloat(css.borderLeftWidth)+parseFloat(css.paddingLeft),y+height/2,hint.font,hint.color,hint.opacity]
    }
    for(const theme of ['blue','rose','mono','paper','mist']) {
      document.documentElement.dataset.theme=theme
      input.blur()
      const rest=measure()
      ok(glint().animationName==='none' && rest[3]!=='rgba(0, 0, 0, 0)' && rest[4]==='1','native hint at rest')
      input.focus()
      ok(JSON.stringify(measure())===JSON.stringify(rest),'same size, position and ink on focus: '+theme)
      const g=glint()
      ok(g.animationName==='rika-loading-sweep' && g.animationDuration==='2.2s' && g.backgroundImage.includes('radial-gradient'),'glint on glass only')
    }
    input.value='Live album'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    const typed=getComputedStyle(input)
    ok(glint().animationName==='none' && typed.animationName==='none' && typed.opacity==='1','typed text never dims or shimmers')
    input.value=''
    input.dispatchEvent(new Event('input',{bubbles:true}))
    ok(glint().animationName==='rika-loading-sweep','clear restores glint')
    input.blur()
    ok(glint().animationName==='none','blur stops glint')
  })

  if (process.argv.includes('--snap')) {
    const dir=path.resolve('dist','title-search-snapshots')
    fs.mkdirSync(dir,{recursive:true})
    await wc.executeJavaScript("q('#rikaSplashBackdrop')?.click()")
    await wc.capturePage()
    for(const theme of ['blue','paper']) {
      const rect=await wc.executeJavaScript('('+((theme)=>{
        document.documentElement.dataset.theme=theme
        const input=q('#searchInput')
        input.blur()
        input.focus()
        const {x,y,width,height}=input.getBoundingClientRect()
        return {x:Math.round(x)-6,y:Math.round(y)-6,width:Math.round(width)+12,height:Math.round(height)+12}
      }).toString()+')('+JSON.stringify(theme)+')')
      await wc.capturePage()
      await wait(350)
      await wc.capturePage(rect)
      await wait(350)
      await wc.capturePage(rect)
      await wait(180)
      fs.writeFileSync(path.join(dir,theme+'.png'),(await wc.capturePage(rect)).toPNG())
    }
  }
  try {
    for(const feature of [{name:'prefers-reduced-motion',value:'reduce'},{name:'forced-colors',value:'active'}]) {
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[feature]})
      await check('title search: static native hint for '+feature.name, () => {
        const input=q('#searchInput')
        input.focus()
        ok(getComputedStyle(q('#titleSearchWrap'),'::after').animationName==='none' &&
          getComputedStyle(input,'::placeholder').color!=='rgba(0, 0, 0, 0)','native placeholder')
      })
    }
  } finally { wc.debugger.detach() }
}

async function tabTraversal() {
  await open('/?v=discover',1280,720)
  const wc=win.webContents
  require(path.join(root,'electron/player-input.js')).blockTabTraversal(wc)
  wc.debugger.attach('1.3')
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
  await wc.executeJavaScript("localStorage.setItem('rika-splash','off')")
  const point=await wc.executeJavaScript('('+(async()=>{
    const home=q('#discoverBtn')
    const {x,y,width,height}=home.getBoundingClientRect()
    const p={x:Math.round(x+width/2),y:Math.round(y+height/2)}
    await until(()=>home.contains(document.elementFromPoint(p.x,p.y)))
    window.tabKeys=[]
    window.addEventListener('keydown',e=>tabKeys.push(e.key),true)
    return p
  }).toString()+')()')
  const key=(keyCode,modifiers=[])=>{
    for(const type of ['keyDown','keyUp'])wc.sendInputEvent({type,keyCode,modifiers})
  }
  const read=()=>wc.executeJavaScript("({focus:document.activeElement.id,ring:q('#discoverBtn').matches(':focus-visible'),outline:getComputedStyle(q('#discoverBtn')).outlineStyle,hover:q('#discoverBtn').matches(':hover'),keys:tabKeys})")
  wc.sendInputEvent({type:'mouseMove',...point})
  for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,button:'left',clickCount:1,...point})
  await wait(150)
  const before=await read()
  assert(before.focus==='discoverBtn' && !before.ring && before.hover,JSON.stringify(before))
  const handled=[]
  wc.on('before-input-event',(e,input)=>{ if(input.key==='Tab' && input.type==='keyDown') handled.push(e.defaultPrevented) })
  key('Tab')
  await wait(65)
  assert.deepEqual(await read(),before,'Tab must not switch Chromium into focus-visible mode')
  wc.sendInputEvent({type:'keyDown',keyCode:'Shift',modifiers:['shift']})
  key('Tab',['shift'])
  wc.sendInputEvent({type:'keyUp',keyCode:'Shift'})
  await wait(90)
  const shifted=await read()
  // Chromium can match :focus-visible on Shift itself; the painted outline must stay off.
  assert.equal(shifted.outline,'none')
  assert.equal(shifted.focus,before.focus)
  assert.equal(shifted.hover,before.hover)
  assert.deepEqual(shifted.keys,['Shift'])
  assert.deepEqual(handled,[true,true])
  await wc.executeJavaScript("q('#searchInput').focus()")
  key('Tab')
  key('Tab',['shift'])
  key('Left')
  key('Enter')
  key('Escape')
  await wait(60)
  await check('Tab/Shift+Tab leave sidebar hover, focus, ring and input alone; other keys work',()=>{
    ok(document.activeElement===q('#searchInput') && !tabKeys.includes('Tab') && tabKeys.includes('ArrowLeft') && tabKeys.includes('Enter') && tabKeys.includes('Escape'),JSON.stringify(tabKeys))
  })
  for(const modifier of ['control','alt','meta']) key('Tab',[modifier])
  await wait(60)
  assert.deepEqual(handled.slice(4),[false,false,false],'modified system shortcuts are not intercepted')
  wc.debugger.detach()
}

async function tests() {
  await searchFocus()
  await open('/?v=local')
  await check('library',async()=>{
    localStorage.setItem('rika-splash','off')
    add([wav('私有录音 - 甲',6),wav('私有录音 - 乙',8),wav('三',9)])
    await until(()=>r.local.tracks.length===3 && r.local.tracks.every(t=>t.dur))
    ok(q('#localTracks .t-album').textContent==='WAV' && q('#localHead').children.length===5,'format')
    dbl('#localTracks li')
    await until(()=>r.recent.list.length===1 && window.__rikaPlaying())
    r.mixAdd(r.local.tracks[0])
    ok(r.seekToSec(3),'seek accepted')
    const immediate=window.__rikaPositionSec()
    // A sample-scheduled source can be armed up to one short lead interval before it starts.
    ok(immediate>=2.98 && immediate<3.1,'immediate seek clock '+immediate)
    await until(()=>window.__rikaPositionSec()>3.005)
    const settled=window.__rikaPositionSec()
    ok(settled<3.2,'settled seek clock '+settled)
    r.sessionSave()
    ok(JSON.parse(localStorage.getItem('rika-session')).pos===3,'saved clock')
    const anonymous = [...document.querySelectorAll('button[role=switch]')].filter(b =>
      !b.textContent.trim() && !b.ariaLabel && !b.title && !document.getElementById(b.getAttribute('aria-labelledby'))?.textContent.trim())
    ok(!anonymous.length,'switches '+anonymous.map(b=>b.outerHTML))
    const evt = new KeyboardEvent('keydown',{key:'Tab',cancelable:true,bubbles:true})
    ok(q('#playBtn').dispatchEvent(evt),'Tab cancelled')
  })
  loginDelay=3300
  await open('/?v=local')
  await check('early imports and restore',async()=>{
    ok(q('#seekBar').value==='500','restored slider '+q('#seekBar').value)
    add([wav('四')]); add([wav('五',6)])
    await until(()=>r.local.tracks.length===5)
    ok((await r.localAll()).length===5,'db count')
    r.state.view='mix'; r.render(); dbl('#mixTracks li')
    await until(()=>window.__rikaPlaying() && window.__rikaPositionSec()>=3)
    ok(window.__rikaPositionSec()<3.5,'restored track '+window.__rikaPositionSec())
    click('#queueClear')
    r.state.view='recent'; r.render(); dbl('#recentTracks li')
    await until(()=>window.__rikaPlaying() && window.__rikaPositionSec()>0)
    ok(window.__rikaPositionSec()<0.5,'stale position '+window.__rikaPositionSec())
    click('#queueClear')
  })
  loginDelay=0
  await open('/?v=local')
  await check('restart and quota failure',async()=>{
    await until(()=>r.local.ready)
    ok(r.local.tracks.map(t=>t.name).join()==='甲,乙,三,四,五','order')
    const old = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = () => { throw new DOMException('test','QuotaExceededError') }
    add([wav('六',6)])
    await until(()=>!q('#localRetry').hidden)
    ok(r.local.tracks.length===5 && (await r.localAll()).length===5,'quota')
    IDBObjectStore.prototype.add=old
    click('#localRetry'); await until(()=>r.local.tracks.length===6)
    window.confirm=()=>true
    const clear = IDBObjectStore.prototype.clear
    IDBObjectStore.prototype.clear=()=>{ throw Error('failed clear') }
    click('#localClearBtn'); await delay(120)
    IDBObjectStore.prototype.clear=clear
    ok(r.local.tracks.length===6 && (await r.localAll()).length===6,'failed clear')
    window.confirm=()=>false
    click('[data-layout-set="new"]')
    await r.playAt(r.local.tracks,0)
    await until(()=>window.__rikaPlaying() && window.__rikaPositionSec()>0)
  })
  for (const h of [640,720,800]) {
    win.setContentSize(h===640?1120:1280,h)
    await wait(240)
    await check('rail '+h,()=>{
      const el=q('#ui2AlbumCard'), rect=el.getBoundingClientRect(), p=q('.player').getBoundingClientRect()
      ok(rect.width && rect.bottom<=p.top && el.contains(document.elementFromPoint(rect.x+10,rect.bottom-4)),'album hit '+JSON.stringify([rect.bottom,p.top,q('.ui2-quick').getBoundingClientRect().bottom]))
      return [rect.bottom,p.top]
    })
    if(process.argv.includes('--snap')) fs.writeFileSync(path.resolve('dist/rail-'+h+'.png'),(await win.webContents.capturePage()).toPNG())
  }
  assert.equal(queries.some(url=>url.includes('私有录音')),false)
  await check('queue edits',async()=>{
    const list=r.local.tracks
    click('#queueBtn'); await delay(260)
    click('[data-qdel="0"]')
    await until(()=>r.state.queue[r.state.index]?.key===list[1].key && window.__rikaPlaying())
    ok(r.state.index===0 && q('#nowTitle').textContent==='乙','deletion')
    click('#playBtn'); await delay(320)
    click('[data-qdel="0"]')
    await until(()=>r.state.queue[r.state.index]?.key===list[2].key && window.__rikaDurationSec()===list[2].dur)
    const pausedAt=window.__rikaPositionSec()
    await delay(100)
    ok(!r.state.playing && !window.__rikaPlaying() && Math.abs(window.__rikaPositionSec()-pausedAt)<0.02,'paused deletion')
    click('#queueClear'); click('#queueClose')
    ok(!r.audioNow().getAttribute('src') && !r.wa.src,'clear')
  })
  await check('both pause settings, loop and handoff',async()=>{
    const list=r.local.tracks.slice(3)
    for (const fade of [false,true]) {
      if (q('#pauseFadeSw').getAttribute('aria-checked')!==String(fade)) click('#pauseFadeSw')
      await r.playAt(list,0)
      await until(()=>r.wa.pending)
      click('#playBtn')
      await delay(3300)
      ok(!window.__rikaPlaying() && (!r.wa.src || r.wa.ctx.state==='suspended') && !r.state.playing && !r.wa.pending && r.state.index===0,'pause '+fade)
      click('#playBtn')
      await until(()=>r.wa.pending)
      click('#queueClear')
    }
    await r.playAt(list,0); await until(()=>r.wa.pending)
    click('#modeBtn');click('#modeBtn')
    ok(r.state.mode==='one' && !r.wa.pending,'pending in loop')
    await delay(3400)
    ok(r.state.index===0 && window.__rikaPlaying() && window.__rikaPositionSec()<2,'loop skipped')
    click('#modeBtn'); click('#modeBtn')
    await until(()=>r.wa.src && r.state.index===1,6000)
    await until(()=>r.waPosition()>1.1)
    r.sessionSave()
    ok(JSON.parse(localStorage.getItem('rika-session')).pos>=1 && r.recent.list[0].key===list[1].key,'handoff')
    click('#playBtn'); await delay(5600)
    ok(!r.state.playing && r.state.index===1 && !r.wa.pending,'Web Audio pause')
    click('#queueClear')
  })
  await check('failed source, late completion, sorted rows',async()=>{
    const list=[r.local.tracks[0],song('无地址',101)]
    await r.playAt(list,0);await r.playAt(list,1)
    click('#playBtn');await delay(180)
    ok(!window.__rikaPlaying() && !r.wa.src && r.audioNow().paused && !r.audioNow().getAttribute('src'),'old src')
    const saved=fetch
    window.fetch=async (url,...args)=>{
      if(String(url).includes('/nc/song/url')) {
        await delay(400)
        return Response.json({data:[{url:URL.createObjectURL(wav('延迟'))}]})
      }
      return saved(url,...args)
    }
    const late=r.playAt([song('延迟',102)],0)
    await delay(120);click('#queueClear');await late;window.fetch=saved
    ok(!r.state.queue.length && r.audioNow().paused && !r.wa.src && !r.recent.list.some(t=>t.id===102 || t.id===101),'late request')
    r.state.view='singer'
    Object.assign(r.singer,{card:{source:'netease',id:9,name:'示例'},songs:[song('Zulu',11),song('Alpha',12),song('Beta',13)],total:3,tab:'song'})
    r.render();click('[data-singer-sort="default"]');dbl('#singerTracks li')
    ok(r.state.queue[r.state.index].name==='Alpha','sorted row')
    q('#singerFilter').value='Beta';q('#singerFilter').dispatchEvent(new Event('input',{bubbles:true}))
    q('#singerTracks li').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))
    click('[data-tm="mix"]')
    ok(r.mix.list.some(t=>t.name==='Beta'),'filtered menu')
    click('#queueClear')
  })
  await check('artist response order, missing song and keyboard',async()=>{
    const original = window.fetch
    window.fetch = async (url,...args) => {
      if (decodeURIComponent(String(url)).includes('慢歌手')) await delay(850)
      return original(url,...args)
    }
    const list=[{...song('旧歌',41),artist:'慢歌手'},{...song('新歌',42),artist:'新歌手'}]
    for (const t of list) r.urlCacheSet(r.urlKeyOf(t),{url:URL.createObjectURL(wav(t.name,12)),note:''})
    await r.playAt(list,0); await delay(150); await r.playAt(list,1); await delay(1100)
    ok(q('#ui2SingerName').textContent==='新歌手','wrong artist '+q('#ui2SingerName').textContent)
    window.fetch=original
    await r.playAt([{key:'local-missing',id:'missing',name:'缺失',source:'local',artist:'私有录音'}],0)
    ok(!q('#locateFile').hidden && !window.__rikaPlaying() && !r.wa.src && !r.audioNow().getAttribute('src'),'missing file')
    click('#queueClear')
    r.state.view='local';r.render()
    const item = q('#localTracks li')
    item.focus()
    item.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
    ok(document.activeElement===item.nextElementSibling,'arrow key')
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
    await until(()=>window.__rikaPlaying())
    ok(r.state.index===1,'keyboard row')
    click('#queueClear')
    q('#queueBtn').focus();click('#queueBtn')
    await delay(60)
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    ok(document.activeElement===q('#queueBtn'),'focus restore '+document.activeElement.id)
  })
  await check('download: search, byte progress, failure/retry, legacy isolation and offline playback',async()=>{
    const actual=window.fetch
    try {
      window.fetch=async (url,...args)=>{
        if(String(url).startsWith('/nc/song/url')) {
          const id=new URL(String(url),location.href).searchParams.get('id')
          if(id==='16'||id==='17') return Response.json({data:[{url:'https://m1.music.126.net/'+id+'.wav',type:'wav'}]})
          throw Error('unexpected playback network fallback '+id)
        }
        return actual(url,...args)
      }
      const legacy={...song('旧清单',15),key:'nc-15'}
      r.downloads.list=[legacy]
      localStorage.setItem('rika-downloads',JSON.stringify([legacy]))
      r.state.detail={name:'示例',songs:[{...song('成功',16),key:'nc-16'},{...song('重试测试',17),key:'nc-17'}]}
      click('#plDownBtn')
      const search=q('#batchDlSearch')
      search.value='成功';search.dispatchEvent(new Event('input',{bubbles:true}))
      ok(document.querySelectorAll('[data-bdl-idx]').length===1,'search')
      click('#batchDlAll')
      search.value='';search.dispatchEvent(new Event('input',{bubbles:true}))
      ok(q('[data-bdl-idx="0"]').checked&&!q('[data-bdl-idx="1"]').checked,'selection retained')
      click('#batchDlAll')
      click('#batchDlStart')
      await until(()=>{const meter=q('.dl-task-meter progress');return meter?.value>0&&meter.value<meter.max})
      const meter=q('.dl-task-meter progress')
      ok(meter.value===16000&&meter.max===48044,'byte progress '+meter.value+'/'+meter.max)
      await until(()=>q('[data-retry-list]')&&!q('#dlActiveBadge').textContent)
      const status=q('#dlQueueBox').textContent
      ok(status.includes('完成 1')&&status.includes('失败 1')&&status.includes('HTTP 502'),'counts '+status)
      ok(r.downloadsList().length===1&&r.downloadsList()[0].key==='nc-16','failure excluded')
      click('[data-retry-list]')
      await until(()=>!q('[data-retry-list]')&&r.downloadsList().length===2&&!q('#dlActiveBadge').textContent)
      const stored=JSON.parse(localStorage.getItem('rika-downloads'))
      ok(stored.length===3&&stored.find(x=>x.key==='nc-15')?.downloadFile===undefined&&stored.every(x=>!x.url),'legacy or URL leaked')
      click('[data-dl-tab="legacy"]')
      ok(q('#downloadsTracks').textContent.includes('旧清单')&&!q('#downloadsTracks').textContent.includes('成功'),'legacy isolation')
      click('[data-dl-tab="done"]')
      ok(!q('#downloadsTracks').textContent.includes('旧清单')&&q('#downloadsTracks').children.length===2,'download list')
      q('#downloadsTracks li').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))
      ok(q('[data-tm="download"]').hidden&&!q('[data-tm="revealDownload"]').hidden,'reveal menu')
      click('[data-tm="revealDownload"]')
      window.fetch=async (url,...args)=>{
        if(String(url).startsWith('/nc/song/url')) throw Error('offline')
        return actual(url,...args)
      }
      await r.playAt(r.downloadsList(),0)
      await until(()=>window.__rikaPlaying() && window.__rikaPositionSec()>0)
      ok(r.downloadsList()[0].key===r.state.queue[r.state.index]?.key && window.__rikaDurationSec()===3,'downloaded fixture is playing')
      click('#queueClear')
    } finally { window.fetch=actual }
  })
  assert.deepEqual(downloadRecords.map(u=>u.slice(-6)),['16.wav','17.wav','17.wav'])
  assert.equal(openedRecords[0]?.[0],'nc-17')
  const savedAudio=fs.readdirSync(localDownloads)
  assert.equal(savedAudio.length,2)
  for (const name of savedAudio) assert.deepEqual(fs.readFileSync(path.join(localDownloads,name)),fixtureData)
  await check('updates',async()=>{
    const real=window.fetch
    try {
      for(const tag of ['v2.0.0',q('#aboutVerTag').textContent,'v9.0.0']) {
        window.fetch=async ()=>Response.json({tag_name:tag})
        click('#aboutCheckUpdateBtn');await delay(40)
        ok(q('#aboutNewBadge').hidden===(tag!=='v9.0.0'),'update '+tag)
      }
    } finally { window.fetch=real }
  })
  await artistAndLyrics()
  if (process.argv.includes('--scale')) {
    await open('/?v=local')
    for(const n of [100,1000]) await check('import '+n,async n=>{
      await until(()=>r.local.ready)
      const getAll=IDBObjectStore.prototype.getAll
      let reads=0,paints=0
      IDBObjectStore.prototype.getAll=function(...args){reads++;return getAll.apply(this,args)}
      const ob=new MutationObserver(ms=>paints+=ms.length)
      ob.observe(q('#localTracks'),{childList:true})
      const start=r.local.tracks.length
      add(Array.from({length:n},(_,i)=>wav('批量'+i,1)))
      await until(()=>r.local.tracks.length===start+n && r.local.tracks.every(t=>t.dur),90000)
      ob.disconnect()
      IDBObjectStore.prototype.getAll=getAll
      ok(reads===0 && paints<=2,'full reads or repaints '+reads+' '+paints)
      return {reads,paints}
    },n)
  }
  for (const layout of ['a','b']) {
    await open('/mini.html?layout='+layout, layout==='a'?476:640,layout==='a'?156:84)
    await wait(200)
    assert.equal(ready,layout==='a'?1:2)
    win.webContents.send('mini:state',{title:'迷你同步',artist:'测试',id:'2',source:'local',dur:10,playing:true})
    await wait(150)
    if(process.argv.includes('--snap')) {
      await win.webContents.capturePage()
      await wait(700)
    }
    if(process.argv.includes('--snap')) fs.writeFileSync(path.resolve('dist/mini-'+layout+'.png'),(await win.webContents.capturePage()).toPNG())
    await check('mini '+layout,async layout=>{
      const id=layout.toUpperCase(),rect=q('#play'+id).getBoundingClientRect()
      ok(q('#title'+id).textContent==='迷你同步' && rect.width>0 && rect.bottom<=innerHeight,'mini init')
      click('#play'+id);click('#search'+id)
      ok(q('#search'+id).ariaExpanded==='true','search')
      click('#art'+id);await delay(320)
      ok(q('#cardL').getBoundingClientRect().width>0,'lyrics')
      click('#artL');await delay(320)
      ok(q('#play'+id).getBoundingClientRect().width>0,'restore')
      click('#mainOpt');click('#close'+id)
    },layout)
    await wait(100)
  }
  assert.equal(close,2); assert.equal(back,2)
  await open('/desktop-lyric.html',680,136)
  await check('desktop lyrics',()=>ok(q('#dlWrap') && q('#dlMainBase').textContent,'desktop lyrics'))
}
app.whenReady().then(async()=>{
  const s=session.defaultSession
  s.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(d,cb)=>cb({cancel:!d.url.startsWith(base+'/')}))
  s.protocol.handle('http',async req=>{
    const {pathname,search}=new URL(req.url)
    const rel=pathname==='/'?'cloud.html':decodeURIComponent(pathname.slice(1))
    if (/^(vendor\/|brand\/|cloud\.html|mini\.html|desktop-lyric\.html|app\.css|tokens\.css)/.test(rel) && !rel.includes('..')) {
      const mime={'.js':'application/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'}
      return new Response(fs.readFileSync(path.join(root,rel)),{headers:{'content-type':mime[path.extname(rel)]||'application/octet-stream'}})
    }
    queries.push(decodeURIComponent(pathname+search))
    if (loginDelay && rel.endsWith('login/status')) await wait(loginDelay)
    return Response.json({code:200,data:[],result:[],songs:[],playlists:[]})
  })
  ipcMain.handle('shortcuts:sync',()=>({ok:true,failed:[]}))
  ipcMain.handle('mini:is-pinned',()=>true)
  ipcMain.handle('win:is-maximized',()=>false)
  ipcMain.on('mini:ready',()=>ready++)
  ipcMain.on('mini:close',()=>close++)
  ipcMain.on('mini:to-main',()=>back++)
  await startDownloadFixture()
  if (process.argv.includes('--title-input')) { await searchFocus(); await tabTraversal() }
  else if (process.argv.includes('--player-surfaces')) await playerSurfaces()
  else if (process.argv.includes('--home-daily')) await homeDailyGlass()
  else if (process.argv.includes('--artist-lyrics')) await artistAndLyrics()
  else await tests()
  app.exit(0)
}).catch(err=>{ console.error(errors,err); app.exit(1) })
setTimeout(()=>{console.error('Smoke timeout');app.exit(2)},240000)