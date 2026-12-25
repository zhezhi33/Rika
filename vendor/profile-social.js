(() => {
  'use strict'
  const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
  const clean = (value, max = 160) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,max) : ''
  const idOf = value => typeof value === 'string' || Number.isSafeInteger(value)
    ? (/^[1-9][0-9]{0,19}$/.test(String(value)) ? String(value) : '') : ''
  const stat = value => value === null || value === undefined || value === '' ? null
    : Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null
  const confirmed = value => typeof value === 'boolean' ? value : null
  const ok = res => res?.code === 200 || res?.code === '200'
  const mark = (source, size = 18) => '<svg width="'+size+'" height="'+size+'" viewBox="' +
    (source === 'qq' ? '0 0 698 698' : '0 0 480 480') + '" aria-hidden="true"><use href="' +
    (source === 'qq' ? '#i-qq' : '#i-netease') + '"/></svg>'
  function avatar(raw, source) {
    if (typeof raw !== 'string' || raw.length > 1024) return ''
    try {
      const u = new URL(raw.startsWith('//') ? 'https:' + raw : raw)
      if (u.origin === location.origin && !u.username && !u.password && /\.(png|jpe?g|webp|avif|svg)$/i.test(u.pathname)) return u.href
      const allowed = source === 'qq' ? /(^|\.)(qlogo\.cn|gtimg\.cn|qq\.com)$/ : /(^|\.)music\.126\.net$/
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.port || !allowed.test(u.hostname)) return ''
      u.protocol = 'https:'
      return u.href
    } catch { return '' }
  }
  function picture(raw, source, className, size) {
    const url = avatar(raw, source)
    return '<span class="' + className + ' rika-profile-picture" aria-hidden="true">' + mark(source,size) +
      (url ? '<img src="' + escape(url) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '') + '</span>'
  }
  const person = raw => {
    const id = idOf(raw?.userId ?? raw?.id)
    if (!id) return null
    return {id,name:clean(raw.nickname ?? raw.name,80) || '网易云用户',
      avatarUrl:avatar(raw.avatarUrl ?? raw.avatar,'netease'),sign:clean(raw.signature),
      follows:stat(raw.follows),fans:stat(raw.followeds),followed:confirmed(raw.followed),mutual:raw.mutual === true}
  }

  function create(options) {
    const {body,dialog,source,owner,isVisible,api,profileLabel,cards,openCard,navigate,login,settings,share,toast,refreshGlass,canMessage} = options
    const title = dialog.querySelector('[data-profile-people-title]'), list = dialog.querySelector('[data-profile-people-list]')
    const actions = dialog.querySelector('[data-profile-people-actions]')
    const rankDialog = options.rankDialog, rankTitle = rankDialog.querySelector('[data-profile-rank-title]')
    const rankRows = rankDialog.querySelector('[data-profile-rank-rows]')
    const pageSize = 50
    let ownerKey = '', route = null, tab = 'own', task = null, current = null, openList = null, openRank = null
    const details = new Map(), evidence = new Map(), mutations = new Map()
    function clearTask() { task?.abort(); task = null }
    function closePeople() {
      openList?.controller?.abort()
      openList = null
      if (dialog.open) dialog.close()
      list.replaceChildren()
      actions.replaceChildren()
    }
    function closeRank() {
      openRank?.controller?.abort()
      openRank = null
      if (rankDialog.open) rankDialog.close()
      rankRows.replaceChildren()
    }
    function reset() {
      clearTask(); closePeople(); closeRank(); route = null; current = null; tab = 'own'
      evidence.clear(); details.clear(); mutations.clear()
    }
    function syncOwner() {
      const next = source() + ':' + String(owner()?.userId || '')
      if (next !== ownerKey) { reset(); ownerKey = next }
      return next
    }
    function leave() { clearTask(); if (openList || dialog.open) closePeople(); if (openRank || rankDialog.open) closeRank() }
    function snapshot() { return {owner:ownerKey,peer:route,tab} }
    function restore(snap) {
      syncOwner(); leave()
      route = snap?.owner === ownerKey && idOf(snap.peer?.id) ? snap.peer : null
      tab = snap?.owner === ownerKey && snap.tab === 'saved' ? 'saved' : 'own'
    }
    function own() { restore(null) }
    function valid(key, id) {
      return key === ownerKey && key === source() + ':' + String(owner()?.userId || '') && isVisible() &&
        id === (route?.id || idOf(owner()?.userId))
    }
    function updateEvidence(target, front = {}) {
      const id = target?.id, myId = idOf(owner()?.userId)
      if (!id || id === myId) return
      const previous = evidence.get(id) || {}
      const record = {...previous}
      if (target.followed !== null) record.followed = target.followed
      if (target.mutual) { record.followed = true; record.followsMe = true }
      if (typeof front.followed === 'boolean') record.followed = front.followed
      if (typeof front.followsMe === 'boolean') record.followsMe = front.followsMe
      evidence.set(id,record)
      if (evidence.size > 700) evidence.delete(evidence.keys().next().value)
    }
    const relation = someone => evidence.get(someone.id) || {}
    const relationText = someone => {
      if (someone.id === idOf(owner()?.userId)) return '你'
      const edge = relation(someone)
      return edge.followed === true ? (edge.followsMe === true ? '互相关注' : '已关注')
        : edge.followed === false ? '未关注' : '关注状态未确认'
    }
    function sigHTML(sign) { return sign ? '<p class="rika-profile-sign">' + escape(sign) + '</p>' : '' }
    function countButton(kind, label, number) {
      return '<button type="button" class="user-stat-link" data-profile-stat="' + kind + '"' +
        (kind === 'follows' || kind === 'followeds' ? ' aria-haspopup="dialog"' : '') + '>' + label +
        (number != null ? ' <b>' + escape(number) + '</b>' : '') + '</button>'
    }
    function paint(row) {
      if (!row) return
      const ownPage = row.own, who = row.person, sourceName = row.source, label = profileLabel(sourceName)
      const sections = cards(row)
      const selected = tab === 'own' ? sections.own : sections.saved
      const edge = relation(who)
      const rankCard = tab === 'own' && sourceName === 'netease' && who.id
        ? '<button class="card rika-profile-rank-card" type="button" aria-haspopup="dialog" data-profile-rank>' +
          '<div class="card-art"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 12h3v8H4zm6-5h3v13h-3zm6-4h3v17h-3z"/></svg></div>' +
          '<span class="card-name">' + escape(who.name) + '的听歌排行</span><span class="card-meta">最近一周 · 所有时间</span></button>' : ''
      const social = sourceName === 'netease' && who.id ? countButton('followeds','粉丝',who.fans) + countButton('follows','关注',who.follows) : ''
      const busy = mutations.has(who.id)
      const peerActions = sourceName === 'netease' && !ownPage
        ? '<div class="rika-profile-peer-actions">' +
          (edge.followed === false
            ? '<button type="button" class="btn-primary" data-profile-follow ' + (busy?'disabled':'') + '>' + (busy?'关注中…':'关注') + '</button>'
            : '<span class="rika-profile-relation">' + relationText(who) + '</span>') +
          (canMessage() ? '<button type="button" class="btn-ghost" data-profile-message>私信</button>' : '') + '</div>' : ''
      const retry = !ownPage && (row.error || row.playlistsError)
      body.innerHTML =
        (!ownPage ? '<button type="button" class="btn-ghost rika-profile-home-link" data-profile-own>‹ 我的主页</button>' : '') +
        '<header class="user-hero rika-profile-hero">' + picture(who.avatarUrl,sourceName,'user-avatar',36) +
        '<div class="rika-profile-copy"><div class="rika-profile-name"><h2>' + escape(who.name) + '</h2>' +
        (row.level != null ? '<span class="src-tag">Lv.' + escape(row.level) + '</span>' : '') +
        '<span class="src-tag ' + (sourceName === 'qq' ? 'is-qq' : 'is-nc') + '">' + escape(label) + '</span></div>' +
        '<div class="rika-profile-stats">' + (who.id ? '<span>UID ' + escape(who.id) + '</span>' : '') +
        (ownPage && row.listen ? countButton('listen','累计听歌',row.listen.toLocaleString() + ' 首') : '') +
        social + countButton('playlists','全部歌单',row.loading ? null : sections.own.length + sections.saved.length) + '</div>' +
        sigHTML(who.sign) +
        '<div class="rika-profile-tools">' +
          (ownPage ? '<button class="btn-primary" type="button" data-profile-page="stats">查看听歌统计</button>' +
            '<button class="btn-ghost" type="button" data-profile-page="liked">红心音乐</button>' : '') +
          '<button class="btn-ghost" type="button" data-profile-share>复制主页链接</button>' +
          (ownPage ? '<button class="btn-ghost" type="button" data-profile-settings>切换 / 管理账号</button>' : '') + '</div></div>' +
        peerActions + '</header>' +
        (retry ? '<div class="rika-profile-notice" role="status">' + (row.error ? '部分个人资料暂不可用。' : '无法读取部分歌单。') +
          ' <button class="btn-ghost" type="button" data-profile-retry>重试</button></div>' : '') +
        '<section id="userPlaylistsSec"><div class="set-tabs rika-profile-tabs" role="tablist" aria-label="个人主页歌单">' +
        ['own','saved'].map(kind=>'<button type="button" class="set-tab" role="tab" data-profile-tab="' + kind +
          '" aria-controls="rikaProfilePlaylistGrid" aria-selected="' + (tab === kind) + '">' +
          (kind === 'own' ? '创建的歌单' : '收藏的歌单') + '</button>').join('') + '</div>' +
        '<div id="rikaProfilePlaylistGrid" role="tabpanel">' +
        (selected.length || rankCard ? '<div class="cards">' + rankCard + selected.map(options.cardHtml).join('') + '</div>' :
          '<p class="rika-profile-notice">' + (row.loading ? '正在读取歌单…' :
            row.playlistsError ? '歌单暂不可用。' : '暂无' + (tab === 'own' ? '创建' : '收藏') + '的歌单') + '</p>') +
        (row.partial ? '<p class="rika-profile-notice">这里只显示已读取的歌单。</p>' : '') + '</div></section>'
      refreshGlass()
    }
    function load(row) {
      const id = row.person.id, key = ownerKey
      if (!id || row.source !== 'netease' || task || row.loaded) return
      const request = task = new AbortController()
      const currentRequest = () => task === request && !request.signal.aborted && valid(key,id)
      const update = () => { if (currentRequest() && current === row) paint(row) }
      const detail = options.cachedDetail?.(id,row.own) || api.detail(id,request.signal)
      async function getDetail() {
        try {
          const result = await detail
          if (!currentRequest()) return
          const who = ok(result) && person(result.profile)
          if (!who || who.id !== id) throw Error('profile')
          row.person = {...row.person,...who}
          row.level = stat(result.level)
          row.listen = stat(result.listenSongs)
          row.error = false
          updateEvidence(who)
        } catch { if (currentRequest()) row.error = true }
        update()
      }
      async function getPlaylists() {
        if (row.own) return
        const all = new Map()
        try {
          for (let page=0; page<8; page++) {
            const reply = await api.playlists(id,page*pageSize,pageSize,request.signal)
            if (!currentRequest()) return
            if (!ok(reply) || !Array.isArray(reply.playlist)) throw Error('playlists')
            let fresh = 0
            for (const raw of reply.playlist.slice(0,pageSize)) {
              const pid = idOf(raw.id)
              if (!pid || all.has(pid) || raw.privacy === 10 || raw.privacy === '10') continue
              const maker = idOf(raw.creator?.userId ?? raw.userId)
              all.set(pid,{...raw,id:pid,subscribed:maker ? maker !== id : raw.subscribed === true})
              fresh++
            }
            if (reply.more !== true && (reply.more === false || reply.playlist.length < pageSize)) break
            if (!reply.playlist.length || !fresh || page === 7) { row.partial = true; break }
          }
          row.playlistsError = false
        } catch { if (currentRequest()) row.playlistsError = true }
        if (currentRequest()) { row.playlists = [...all.values()]; row.loading = false; update() }
      }
      Promise.allSettled([getDetail(),getPlaylists()]).then(()=>{
        if (task !== request) return
        task = null
        if (!valid(key,id)) return
        row.loaded = !(row.error && row.own)
        row.loading = false
        if (current === row) paint(row)
      })
    }
    function render() {
      syncOwner()
      if (!isVisible()) { leave(); return }
      const sourceName = source(), profile = owner()
      if (!profile) {
        body.innerHTML = '<div class="empty"><p class="empty-title">尚未登录 ' + escape(profileLabel(sourceName)) +
          '</p><p class="empty-sub">登录后可查看个人资料、全部歌单与听歌统计。</p>' +
          '<button class="btn-primary" type="button" data-profile-login>立即登录</button></div>'
        return
      }
      const ownPerson = sourceName === 'netease' ? person(profile) :
        {id:clean(String(profile.userId || ''),80),name:clean(profile.nickname,80) || '已登录用户',
          avatarUrl:avatar(profile.avatarUrl,sourceName),sign:clean(profile.signature)}
      const seed = route || ownPerson || {id:'',name:clean(profile.nickname,80) || '已登录用户'}
      const cacheKey = ownerKey + ':' + seed.id
      current = details.get(cacheKey)
      if (!current) {
        current = {source:sourceName,person:seed,own:!route,level:null,listen:null,playlists:[],loading:!!route}
        details.set(cacheKey,current)
        if (details.size > 12) details.delete(details.keys().next().value)
      }
      paint(current)
      load(current)
    }
    function enter(who) {
      if (!who || source() !== 'netease' || !owner()) return
      const id = who.id === idOf(owner().userId) ? '' : who.id
      if ((route?.id || '') === id) { closePeople(); return }
      navigate('user',() => {
        closePeople(); clearTask(); route = id ? who : null; tab = 'own'
      })
    }
    function openMessage(who) {
      if (!canMessage() || !isVisible() || source() !== 'netease' || !owner() ||
          !idOf(who?.id) || who.id === idOf(owner().userId)) return
      closePeople()
      window.dispatchEvent(new CustomEvent('rika-inbox-open-peer',{detail:{source:'netease',id:who.id,name:who.name}}))
    }
    async function follow(who) {
      if (!valid(ownerKey,who.id) || !route || relation(who).followed !== false || mutations.has(who.id)) return
      const key = ownerKey, marker = {}
      mutations.set(who.id,marker); paint(current)
      try {
        const reply = await api.follow(who.id)
        if (key !== ownerKey || mutations.get(who.id) !== marker) return
        if (!ok(reply)) throw Error('follow')
        updateEvidence(who,{followed:true})
        toast('已关注 ' + who.name)
      } catch {
        if (key === ownerKey && mutations.get(who.id) === marker) {
          const old = relation(who)
          evidence.set(who.id,{...old,followed:null})
          toast('未能确认关注结果，请稍后刷新主页')
        }
      } finally {
        if (mutations.get(who.id) === marker) {
          mutations.delete(who.id)
          if (valid(key,who.id)) paint(current)
        }
      }
    }

    function paintPeople(job) {
      if (openList !== job || !dialog.open) return
      const scrolled = list.scrollTop
      list.innerHTML = [...job.rows.values()].map(who => {
        const myRow = who.id === idOf(owner()?.userId)
        const message = !myRow && job.own && job.kind === 'follows' && canMessage()
        const label = myRow ? '你' : job.own && job.kind === 'followeds'
          ? (relation(who).followed === true ? '已关注' : relation(who).followed === false ? '未关注' : '关注状态未确认')
          : relationText(who)
        return '<li class="rika-profile-person"><button type="button" class="rika-profile-person-link" data-profile-person="' + who.id + '">' +
          picture(who.avatarUrl,'netease','rika-profile-person-avatar',21) + '<span><strong>' + escape(who.name) +
          '</strong><small>' + escape(who.sign || 'UID ' + who.id) + '</small></span></button>' +
          (message ? '<button class="btn-ghost" type="button" data-profile-dm="' + who.id + '">私信</button>'
            : '<span class="rika-profile-relation">' + label + '</span>') + '</li>'
      }).join('') || '<li class="rika-profile-notice">' + (job.waiting ? '正在读取…' :
        job.failed ? '无法读取此列表，可能受隐私设置限制。' : '暂无用户') + '</li>'
      list.scrollTop = scrolled
      actions.innerHTML = job.waiting ? '<span role="status">正在读取…</span>' : job.failed
        ? '<button type="button" class="btn-ghost" data-profile-more>重试</button>'
        : job.more ? '<button type="button" class="btn-ghost" data-profile-more>加载更多</button>'
        : job.partial ? '<span>已显示可读取的用户</span>' : ''
    }
    function openPeople(kind) {
      if (!current || source() !== 'netease' || !current.person.id || !owner()) return
      closePeople()
      const job = openList = {key:ownerKey,id:current.person.id,own:current.own,kind,
        rows:new Map(),offset:0,more:true,waiting:false}
      title.textContent = current.person.name + '的' + (kind === 'follows' ? '关注' : '粉丝')
      dialog.showModal()
      void readPeople(job)
    }
    async function readPeople(job) {
      if (job.waiting || (!job.more && !job.failed)) return
      job.waiting = true; job.failed = false
      const request = job.controller = new AbortController()
      paintPeople(job)
      try {
        const reply = await api.people(job.kind,job.id,job.offset,pageSize,request.signal)
        if (openList !== job || request.signal.aborted || !valid(job.key,job.id)) return
        const raw = job.kind === 'follows' ? reply?.follow : reply?.followeds
        if (!ok(reply) || !Array.isArray(raw)) throw Error('people')
        let fresh = 0
        for (const item of raw.slice(0,pageSize)) {
          const who = person(item)
          if (!who || job.rows.has(who.id)) continue
          job.rows.set(who.id,who)
          updateEvidence(who,job.own ? (job.kind === 'follows' ? {followed:true} : {followsMe:true}) : {})
          fresh++
        }
        job.offset += pageSize
        const reportsMore = typeof reply.more === 'boolean' ? reply.more : raw.length >= pageSize
        job.more = reportsMore && fresh > 0 && job.offset < 500
        job.partial = reportsMore && !job.more
      } catch {
        if (openList === job && !request.signal.aborted) job.failed = true
      } finally {
        if (openList === job) { job.waiting = false; paintPeople(job) }
      }
    }
    function paintRank(job, rows, note) {
      if (openRank !== job || !rankDialog.open) return
      rankDialog.querySelectorAll('[data-profile-period]').forEach(button =>
        button.setAttribute('aria-selected',String(Number(button.dataset.profilePeriod) === job.period)))
      rankRows.innerHTML = rows?.length ? rows.map((tr,index)=>'<li class="rika-profile-rank-row"><span>' + (index+1) +
        '</span><span><strong>' + escape(tr.name) + '</strong><small>' + escape(tr.artist || '网易云音乐') + '</small></span>' +
        (tr.plays != null ? '<span>' + tr.plays + ' 次</span>' : '') + '</li>').join('')
        : '<li class="rika-profile-notice">' + note + '</li>'
      rankRows.scrollTop = 0
    }
    async function rankPeriod(job, period) {
      job.controller?.abort()
      job.period = period
      if (job.cache.has(period)) { paintRank(job,job.cache.get(period),'暂无听歌记录'); return }
      const request = job.controller = new AbortController()
      const active = () => openRank === job && job.controller === request && !request.signal.aborted && valid(job.key,job.id)
      paintRank(job,null,'正在读取听歌排行…')
      try {
        const reply = await api.record(job.id,period,request.signal)
        if (!active()) return
        const items = period === 1 ? reply?.weekData : reply?.allData
        if (!ok(reply) || !Array.isArray(items)) {
          paintRank(job,null,reply?.code === 401 || reply?.code === 403 ? '该用户的听歌排行未公开。' : '暂时无法获取听歌排行，可能未公开。')
          return
        }
        const lines = items.slice(0,100).filter(r=>r?.song?.name).map(r=>({
          name:clean(r.song.name,120),artist:(Array.isArray(r.song.ar) ? r.song.ar : Array.isArray(r.song.artists) ? r.song.artists : [])
            .slice(0,5).map(a=>clean(a?.name,70)).filter(Boolean).join(' / '),plays:stat(r.playCount)
        }))
        job.cache.set(period,lines)
        paintRank(job,lines,'暂无听歌记录')
      } catch {
        if (active()) paintRank(job,null,'暂时无法获取听歌排行，请稍后重试。')
      }
    }
    function showRank() {
      if (!current?.person?.id || source() !== 'netease' || !owner()) return
      closeRank()
      const job=openRank={key:ownerKey,id:current.person.id,cache:new Map()}
      rankTitle.textContent=current.person.name + '的听歌排行'
      rankDialog.showModal()
      void rankPeriod(job,1)
    }
    rankDialog.addEventListener('close',()=>{ if (!rankDialog.open) closeRank() })
    rankDialog.addEventListener('click',e=>{
      if (!openRank) return
      if (e.target.closest('[data-profile-rank-close]')) return closeRank()
      const button=e.target.closest('[data-profile-period]')
      if (button) { void rankPeriod(openRank,Number(button.dataset.profilePeriod)); return }
      const bounds=rankDialog.getBoundingClientRect()
      if (e.target === rankDialog && (e.clientX < bounds.left || e.clientX > bounds.right ||
          e.clientY < bounds.top || e.clientY > bounds.bottom)) closeRank()
    })
    rankDialog.addEventListener('keydown',e=>{
      if (!e.target.closest('[data-profile-period]') || !['ArrowRight','ArrowLeft','Home','End'].includes(e.key)) return
      e.preventDefault()
      const target=rankDialog.querySelector('[data-profile-period="'+(e.key === 'Home' ? 1 : e.key === 'End' ? 0 :
        Number(e.target.dataset.profilePeriod) === 1 ? 0 : 1)+'"]')
      target?.focus(); target?.click()
    })
    dialog.addEventListener('close', () => { if (!dialog.open) closePeople() })
    dialog.addEventListener('click', e => {
      const job = openList
      if (!job) return
      if (e.target.closest('[data-profile-close]')) { closePeople(); return }
      const bounds = dialog.getBoundingClientRect()
      if (e.target === dialog && (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom)) {
        closePeople(); return
      }
      if (e.target.closest('[data-profile-more]')) { void readPeople(job); return }
      const selected = e.target.closest('[data-profile-person]'), direct = e.target.closest('[data-profile-dm]')
      if (selected) enter(job.rows.get(selected.dataset.profilePerson))
      else if (direct) openMessage(job.rows.get(direct.dataset.profileDm))
    })
    body.addEventListener('click', e => {
      const el = e.target
      if (el.closest('[data-profile-login]')) return login()
      if (!current || !isVisible()) return
      if (el.closest('[data-profile-own]')) return enter({id:idOf(owner()?.userId)})
      if (el.closest('[data-profile-settings]')) return settings()
      if (el.closest('[data-profile-message]')) return openMessage(current.person)
      if (el.closest('[data-profile-follow]')) { void follow(current.person); return }
      if (el.closest('[data-profile-rank]')) return showRank()
      if (el.closest('[data-profile-retry]')) { current.loaded = false; load(current); return }
      if (el.closest('[data-profile-share]')) return share(current.person, current.source)
      const to = el.closest('[data-profile-page]')?.dataset.profilePage
      if (to) { navigate(to); return }
      const stat = el.closest('[data-profile-stat]')?.dataset.profileStat
      if (stat === 'follows' || stat === 'followeds') { openPeople(stat); return }
      if (stat === 'listen') { navigate('stats'); return }
      if (stat === 'playlists') {
        body.querySelector('#userPlaylistsSec')?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'})
        return
      }
      const chosen = el.closest('[data-profile-tab]')?.dataset.profileTab
      if (chosen) {
        if (tab !== chosen) { tab = chosen; paint(current); body.querySelector('[data-profile-tab="'+chosen+'"]')?.focus({preventScroll:true}) }
        return
      }
      const card = el.closest('.card[data-key]')
      if (card) {
        const items = cards(current)
        const picked = (tab === 'own' ? items.own : items.saved).find(p=>p.key===card.dataset.key)
        if (picked) openCard(picked)
      }
    })
    body.addEventListener('keydown',e=>{
      const selected=e.target.closest('[data-profile-tab]')
      if (!selected || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
      e.preventDefault()
      body.querySelector('[data-profile-tab="'+(e.key === 'Home' ? 'own' : e.key === 'End' ? 'saved' :
        selected.dataset.profileTab === 'own' ? 'saved' : 'own')+'"]')?.click()
    })
    return Object.freeze({render,leave,own,restore,snapshot,syncOwner})
  }
  window.RikaProfileSocial = Object.freeze({create,mark,picture})
})()

