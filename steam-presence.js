'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const SteamUser = require('steam-user')
const { LoginSession, EAuthTokenPlatformType } = require('steam-session')
const QRCode = require('qrcode')

const DATA_DIR = process.env.RIKA_DATA_DIR || (__dirname.includes('app.asar') ? path.join(os.homedir(), '.rika-player') : __dirname)
try { fs.mkdirSync(DATA_DIR, { recursive: true }) } catch (e) {}
const DATA_FILE = path.join(DATA_DIR, 'steam-presence.json')

const DEFAULT_CFG = {
  enabled: true,
  showArtist: true,
  showProgress: true,
  showOnPause: true,
  usePrefix: false,
  prefix: '',
  priority: 'artist', // 'artist' | 'progress'
}

const STEAM_MAX_BYTES = 63

function utf8Bytes(str) {
  return Buffer.byteLength(String(str || ''), 'utf8')
}

function truncateUtf8(str, maxBytes, ellipsis = true) {
  const s = String(str || '')
  if (maxBytes <= 0) return ''
  if (utf8Bytes(s) <= maxBytes) return s
  const ell = ellipsis && maxBytes >= 3 ? '…' : ''
  const limit = maxBytes - utf8Bytes(ell)
  let out = ''
  let used = 0
  for (const ch of s) {
    const b = utf8Bytes(ch)
    if (used + b > limit) break
    out += ch
    used += b
  }
  return out.trimEnd() + ell
}

function fmtSec(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0))
  const m = Math.floor(n / 60)
  const s = n % 60
  return m + ':' + (s < 10 ? '0' + s : String(s))
}

class SteamPresenceManager {
  constructor() {
    this.client = new SteamUser({ autoRelogin: true })
    this.session = null
    this.loggedIn = false
    this.connecting = false
    this.accountName = ''
    this.steamId = ''
    this.qrState = 'idle' // idle | pending | scanned | authenticated | expired | error
    this.qrImg = ''
    this.qrError = ''
    this.lastText = ''
    this.lastTrack = null
    this.syncTimer = null
    this.cfg = Object.assign({}, DEFAULT_CFG)
    this.refreshToken = ''

    this._loadDisk()
    this._bindClientEvents()
    if (this.refreshToken && this.cfg.enabled) {
      this._loginWithToken(this.refreshToken)
    }
  }

  _loadDisk() {
    try {
      if (!fs.existsSync(DATA_FILE)) return
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
      if (raw && typeof raw === 'object') {
        if (typeof raw.refreshToken === 'string') this.refreshToken = raw.refreshToken
        if (typeof raw.accountName === 'string') this.accountName = raw.accountName
        if (raw.cfg && typeof raw.cfg === 'object') {
          if (typeof raw.cfg.enabled === 'boolean') this.cfg.enabled = raw.cfg.enabled
          if (typeof raw.cfg.showArtist === 'boolean') this.cfg.showArtist = raw.cfg.showArtist
          if (typeof raw.cfg.showProgress === 'boolean') this.cfg.showProgress = raw.cfg.showProgress
          if (typeof raw.cfg.showOnPause === 'boolean') this.cfg.showOnPause = raw.cfg.showOnPause
          else if (typeof raw.cfg.clearOnPause === 'boolean') this.cfg.showOnPause = !raw.cfg.clearOnPause
          if (typeof raw.cfg.usePrefix === 'boolean') this.cfg.usePrefix = raw.cfg.usePrefix
          if (typeof raw.cfg.prefix === 'string') this.cfg.prefix = raw.cfg.prefix
          if (raw.cfg.priority === 'artist' || raw.cfg.priority === 'progress') this.cfg.priority = raw.cfg.priority
        }
      }
    } catch (err) {
      // ignore corrupted file
    }
  }

  _saveDisk() {
    try {
      fs.writeFileSync(
        DATA_FILE,
        JSON.stringify({
          refreshToken: this.refreshToken,
          accountName: this.accountName,
          cfg: this.cfg,
        }, null, 2),
        'utf8'
      )
    } catch (err) {
      console.error('[steam] 保存配置失败:', err.message)
    }
  }

  _bindClientEvents() {
    this.client.on('loggedOn', () => {
      this.loggedIn = true
      this.connecting = false
      this.steamId = this.client.steamID ? this.client.steamID.getSteamID64() : ''
      this.client.setPersona(SteamUser.EPersonaState.Online)
      if (this.lastTrack) this._pushNow()
    })

    this.client.on('accountInfo', (name) => {
      if (name) {
        this.accountName = name
        this._saveDisk()
      }
    })

    this.client.on('disconnected', () => {
      this.loggedIn = false
      this.connecting = false
    })

    this.client.on('error', (err) => {
      this.loggedIn = false
      this.connecting = false
      this.qrError = err && err.message ? err.message : 'Steam 连接失败'
      console.error('[steam] 客户端错误:', this.qrError)
    })
  }

  _loginWithToken(token) {
    if (!token || this.loggedIn || this.connecting) return
    this.connecting = true
    this.qrError = ''
    try {
      this.client.logOn({ refreshToken: token })
    } catch (err) {
      this.connecting = false
      this.qrError = err.message
    }
  }

  async startQrLogin() {
    if (this.session) {
      try { this.session.cancelLoginAttempt() } catch (e) {}
      this.session = null
    }
    this.qrState = 'pending'
    this.qrImg = ''
    this.qrError = ''

    const session = new LoginSession(EAuthTokenPlatformType.SteamClient)
    this.session = session

    session.on('remoteInteraction', () => {
      if (this.session === session) this.qrState = 'scanned'
    })

    session.on('authenticated', () => {
      if (this.session !== session) return
      this.qrState = 'authenticated'
      this.qrImg = ''
      this.refreshToken = session.refreshToken || ''
      if (session.accountName) this.accountName = session.accountName
      this._saveDisk()
      this._loginWithToken(this.refreshToken)
    })

    session.on('timeout', () => {
      if (this.session === session) {
        this.qrState = 'expired'
        this.qrImg = ''
      }
    })

    session.on('error', (err) => {
      if (this.session === session) {
        this.qrState = 'error'
        this.qrError = err && err.message ? err.message : '扫码登录失败'
      }
    })

    const result = await session.startWithQR()
    const url = result && result.qrChallengeUrl
    if (!url) throw new Error('未能获取 Steam 二维码')
    this.qrImg = await QRCode.toDataURL(url, { width: 220, margin: 2 })
    return { qrImg: this.qrImg, state: this.qrState }
  }

  _cleanTitle(raw) {
    const orig = String(raw || '').trim()
    if (!orig) return ''
    // 去掉常见的冗余括号后缀：feat/ft/prod/remix/live/ver/remaster/伴奏/纯音乐/方括号标签等
    let s = orig
      .replace(/\s*[\(\（]\s*(?:feat\.?|ft\.?|with|prod\.?|remix|live|acoustic|instrumental|remaster(?:ed)?|explicit|clean|radio\s*edit|deluxe|bonus|ver\.?|version|edit|mix|cover|tv\s*size|full|short|伴奏|纯音乐|现场|完整版|电视版|动画.*|游戏.*|影视.*|电影.*|插曲|片尾曲|片头曲|主题曲)[^\)\）]*[\)\）]/gi, '')
      .replace(/\s*[\[\【][^\]\】]{1,36}[\]\】]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
    if (!s) s = orig
    if (s.length > 32) s = s.slice(0, 31).trim() + '…'
    return s
  }

  _cleanArtist(raw) {
    const orig = String(raw || '').trim()
    if (!orig) return ''
    const parts = orig.split(/\s*[\/、,&]\s*/).filter(Boolean)
    let s = parts.slice(0, 2).join(' / ')
    if (s.length > 20 && parts.length > 1) s = parts[0]
    if (s.length > 22) s = s.slice(0, 21).trim() + '…'
    return s
  }

  _buildProgress(pos, dur, compact) {
    const d = Math.max(0, Number(dur) || 0)
    if (d <= 0) return ''
    const p = Math.max(0, Math.min(d, Number(pos) || 0))
    const timeText = fmtSec(p) + '/' + fmtSec(d)
    if (compact) return timeText
    const filled = Math.max(0, Math.min(10, Math.round((p / d) * 10)))
    return '[' + '#'.repeat(filled) + '-'.repeat(10 - filled) + '] ' + timeText
  }

  formatTrack(track) {
    if (!track || !track.name) return ''
    const cfg = this.cfg
    const prefix = (cfg.usePrefix && cfg.prefix && cfg.prefix.trim()) ? (cfg.prefix.trim() + ' ') : ''
    const title = this._cleanTitle(track.name)
    const artist = cfg.showArtist ? this._cleanArtist(track.artist) : ''
    const pauseTag = (!track.playing && cfg.showOnPause) ? ' [暂停]' : ''
    const progFull = cfg.showProgress ? this._buildProgress(track.pos, track.dur, false) : ''
    const progShort = cfg.showProgress ? this._buildProgress(track.pos, track.dur, true) : ''

    const join = (t, a, pr) => {
      let s = prefix + t
      if (a) s += ' - ' + a
      if (pr) s += ' ' + pr
      if (pauseTag) s += pauseTag
      return s.trim()
    }

    // 1. 完整版本
    let out = join(title, artist, progFull)
    if (utf8Bytes(out) <= STEAM_MAX_BYTES) return out

    // 2. 按优先级精简
    if (cfg.priority === 'progress') {
      // 优先保留进度：先缩歌手 → 去掉歌手 → 截断歌名
      const firstArtist = artist ? artist.split(/\s*\/\s*/)[0] : ''
      if (firstArtist && firstArtist !== artist) {
        out = join(title, firstArtist, progFull)
        if (utf8Bytes(out) <= STEAM_MAX_BYTES) return out
      }
      out = join(title, '', progFull)
      if (utf8Bytes(out) <= STEAM_MAX_BYTES) return out
      const fixedBytes = utf8Bytes(prefix) + utf8Bytes(progFull ? ' ' + progFull : '') + utf8Bytes(pauseTag)
      if (STEAM_MAX_BYTES - fixedBytes >= 6) {
        return join(truncateUtf8(title, STEAM_MAX_BYTES - fixedBytes), '', progFull)
      }
      out = join(title, '', progShort)
      if (utf8Bytes(out) <= STEAM_MAX_BYTES) return out
      const fixedShort = utf8Bytes(prefix) + utf8Bytes(progShort ? ' ' + progShort : '') + utf8Bytes(pauseTag)
      if (STEAM_MAX_BYTES - fixedShort >= 6) {
        return join(truncateUtf8(title, STEAM_MAX_BYTES - fixedShort), '', progShort)
      }
    } else {
      // 优先保留歌手信息：先简化进度条为纯时间 → 去掉进度 → 截断歌名/歌手
      if (progShort) {
        out = join(title, artist, progShort)
        if (utf8Bytes(out) <= STEAM_MAX_BYTES) return out
      }
      out = join(title, artist, '')
      if (utf8Bytes(out) <= STEAM_MAX_BYTES) return out
      const avail = STEAM_MAX_BYTES - utf8Bytes(prefix) - utf8Bytes(pauseTag)
      if (artist && avail >= 12) {
        const artistBudget = Math.min(utf8Bytes(artist), Math.max(8, Math.floor((avail - 3) * 0.42)))
        const aTrunc = truncateUtf8(artist, artistBudget)
        const tBudget = avail - 3 - utf8Bytes(aTrunc)
        return join(truncateUtf8(title, tBudget), aTrunc, '')
      }
    }

    return truncateUtf8(out, STEAM_MAX_BYTES)
  }

  _pushNow() {
    if (!this.loggedIn) return
    const t = this.lastTrack
    let nextText = ''
    if (this.cfg.enabled && t && t.name) {
      if (t.playing || this.cfg.showOnPause) {
        nextText = this.formatTrack(t)
      }
    }
    if (nextText === this.lastText) return
    this.lastText = nextText
    try {
      this.client.gamesPlayed(nextText ? [nextText] : [])
    } catch (err) {
      console.error('[steam] 更新正在玩状态失败:', err.message)
    }
  }

  syncTrack(track) {
    this.lastTrack = track && track.name
      ? {
          name: String(track.name || ''),
          artist: String(track.artist || ''),
          album: String(track.album || ''),
          playing: !!track.playing,
          pos: Number(track.pos) || 0,
          dur: Number(track.dur) || 0,
        }
      : null
    clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => this._pushNow(), 180)
  }

  updateConfig(patch) {
    if (!patch || typeof patch !== 'object') return this.getStatus()
    if (typeof patch.enabled === 'boolean') this.cfg.enabled = patch.enabled
    if (typeof patch.showArtist === 'boolean') this.cfg.showArtist = patch.showArtist
    if (typeof patch.showProgress === 'boolean') this.cfg.showProgress = patch.showProgress
    if (typeof patch.showOnPause === 'boolean') this.cfg.showOnPause = patch.showOnPause
    if (typeof patch.usePrefix === 'boolean') this.cfg.usePrefix = patch.usePrefix
    if (typeof patch.prefix === 'string') this.cfg.prefix = patch.prefix
    if (patch.priority === 'artist' || patch.priority === 'progress') this.cfg.priority = patch.priority
    this._saveDisk()
    if (this.cfg.enabled && this.refreshToken && !this.loggedIn && !this.connecting) {
      this._loginWithToken(this.refreshToken)
    } else {
      this._pushNow()
    }
    return this.getStatus()
  }

  logout() {
    if (this.session) {
      try { this.session.cancelLoginAttempt() } catch (e) {}
      this.session = null
    }
    if (this.loggedIn) {
      try { this.client.gamesPlayed([]) } catch (e) {}
      try { this.client.logOff() } catch (e) {}
    }
    this.loggedIn = false
    this.connecting = false
    this.refreshToken = ''
    this.accountName = ''
    this.steamId = ''
    this.lastText = ''
    this.qrState = 'idle'
    this.qrImg = ''
    this.qrError = ''
    this._saveDisk()
    return this.getStatus()
  }

  getStatus() {
    return {
      loggedIn: this.loggedIn,
      connecting: this.connecting,
      hasToken: !!this.refreshToken,
      accountName: this.accountName,
      steamId: this.steamId,
      qrState: this.qrState,
      qrImg: this.qrImg,
      qrError: this.qrError,
      currentText: this.lastText,
      cfg: Object.assign({}, this.cfg),
    }
  }
}

module.exports = new SteamPresenceManager()
