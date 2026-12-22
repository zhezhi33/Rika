// NetEase share links are deliberately independent of the RIKA rooms protocol.
;(function (root) {
  'use strict'
  const SHARE = 'https://st.music.163.com'
  const ID = /^[1-9][0-9]{0,19}$/
  const ROOM = /^[A-Za-z0-9][A-Za-z0-9_-]{6,126}[A-Za-z0-9]$/
  const KEYS = ['roomId','inviterId','songId']

  function parseInvite(input) {
    if (typeof input !== 'string' || input.length > 640) return null
    const raw = input.trim()
    // Check the literal authority and raw path before URL normalization. Do not follow
    // short links or forward unknown parameters, fragments, cookies, or credentials.
    if (!/^https:\/\/st\.music\.163\.com\/listen-together\/share(?:\/(?:index\.html)?)?\?[A-Za-z0-9_=&-]+$/i.test(raw)) return null
    const supplied = new URL(raw)
    const path = supplied.pathname.toLowerCase()
    const keyList = [...supplied.searchParams.keys()]
    if (keyList.length !== KEYS.length || KEYS.some(k => supplied.searchParams.getAll(k).length !== 1)) return null
    const [roomId,inviterId,songId] = KEYS.map(k => supplied.searchParams.get(k))
    if (!ROOM.test(roomId) || !ID.test(inviterId) || !ID.test(songId)) return null
    const target = new URL(path.endsWith('/index.html') ? '/listen-together/share/index.html' : '/listen-together/share/', SHARE)
    for (const [key,value] of [['roomId',roomId],['inviterId',inviterId],['songId',songId]]) {
      target.searchParams.set(key,value)
    }
    return {url:target.href,roomId,inviterId,songId}
  }

  async function openInvite(input, openExternal) {
    const invite = parseInvite(input)
    if (!invite) return {ok:false,reason:'invalid_invite'}
    try {
      const native = root?.rikaRooms
      if (typeof openExternal === 'function' || typeof native?.openNetEaseInvite === 'function') {
        const result = typeof openExternal === 'function'
          ? await openExternal(invite.url)
          : await native.openNetEaseInvite(invite.url)
        if (result?.ok === true) return result.simulated === true ? {ok:true,simulated:true} : {ok:true}
        return {ok:false,reason:result?.reason === 'invalid_invite' ? 'invalid_invite' : 'open_failed'}
      }
      // Web distribution fallback, only invoked from the explicit button event.
      if (!root?.document) return {ok:false,reason:'open_failed'}
      const a = root.document.createElement('a')
      a.href = invite.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.referrerPolicy = 'no-referrer'
      a.click()
      return {ok:true}
    } catch {
      return {ok:false,reason:'open_failed'}
    }
  }
  function makeInvite(roomId, inviterId, songId) {
    if (typeof roomId !== 'string' || !ROOM.test(roomId) ||
        typeof inviterId !== 'string' || !ID.test(inviterId) ||
        typeof songId !== 'string' || !ID.test(songId)) return ''
    return SHARE + '/listen-together/share/?roomId=' + roomId + '&inviterId=' + inviterId + '&songId=' + songId
  }
  async function desktopCall(method,...args) {
    try {
      const native = root?.rikaRooms
      if (typeof native?.[method] === 'function') return await native[method](...args)
    } catch {}
    return {ok:false,reason:'unavailable'}
  }
  // Only avatar URLs already accepted and normalized by the authenticated provider adapter.
  const safeAvatarUrl = value => typeof value==='string' && value.length<=512 &&
    /^https:\/\/(?:[a-z0-9-]+\.)+music\.126\.net\/[A-Za-z0-9_+=/-]{7,450}\.(?:jpg|jpeg|png|webp|avif)\?param=80y80$/i.test(value) &&
    !value.slice('https://'.length).includes('//') ? value : ''
  const qqAvatarHosts=new Set([
    'q1.qlogo.cn','q2.qlogo.cn','q3.qlogo.cn','q4.qlogo.cn','q.qlogo.cn','thirdqq.qlogo.cn','thirdwx.qlogo.cn',
    'y.qq.com','y.gtimg.cn','y.qqmusic.qq.com','yymusic-privmsg.y.qq.com'
  ])
  function safeQqAvatarUrl(value){
    if(typeof value!=='string'||value.length>512||!value.startsWith('https://'))return ''
    try {
      const u=new URL(value)
      return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.hash&&qqAvatarHosts.has(u.hostname)?u.href:''
    }catch{return ''}
  }
  function contactAvatar(person,{lazy=false,source='netease'}={}){
    const doc=root?.document
    if(!doc)return null
    const portrait=doc.createElement('span')
    portrait.className='netease-contact-avatar';portrait.setAttribute('aria-hidden','true')
    const name=typeof person?.name==='string'?person.name:''
    const initial=()=>{portrait.textContent=name.match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase()||'♪'}
    const url=source==='qq'?safeQqAvatarUrl(person?.avatarUrl):safeAvatarUrl(person?.avatarUrl)
    if(!url){initial();return portrait}
    const img=doc.createElement('img')
    img.alt='';img.loading=lazy?'lazy':'eager';img.decoding='async';img.referrerPolicy='no-referrer'
    img.addEventListener('error',initial,{once:true})
    img.src=url;portrait.append(img)
    return portrait
  }
  const api = Object.freeze({parseInvite,openInvite,makeInvite,safeAvatarUrl,contactAvatar,
    loadContacts: refresh => desktopCall('loadNetEaseContacts',refresh === true),
    invalidateContacts: () => desktopCall('invalidateNetEaseContacts'),
    createInvite: songId => desktopCall('createNetEaseInvite',songId),
    prepareMessage: (friendId,url) => desktopCall('previewNetEaseMessage',friendId,url),
    sendMessage: draftId => desktopCall('sendNetEaseMessage',draftId),
  })
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.RikaNetEaseInvite = api
})(typeof window === 'object' ? window : null)
