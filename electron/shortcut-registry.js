'use strict'

const ACTIONS = new Set(['playPause', 'prev', 'next', 'volUp', 'volDown', 'mini', 'like', 'lyric'])
const MEDIA = Object.freeze({ MediaPlayPause: 'playPause', MediaPreviousTrack: 'prev', MediaNextTrack: 'next' })

// A Windows shortcut already registered by RIKA does not need to be released when another
// setting changes. Keep it until it is explicitly removed, and retry only missing claims.
function createShortcutRegistry(api, normalize, trigger) {
  const active = new Map()
  return function sync(payload) {
    const failed = [], failedMap = {}, registered = {}
    const media = { registered: [], failed: [] }
    if (!payload || typeof payload !== 'object') return { ok: false, failed, failedMap, registered, media }

    const wanted = new Map()
    const request = (action, accel, type) => {
      if (!accel) return
      const key = accel.toLowerCase()
      const claim = wanted.get(key)
      if (!claim) wanted.set(key, { action, accel, types: new Set([type]) })
      else if (claim.action === action) claim.types.add(type)
      else if (type === 'media') media.failed.push(accel)
      else { failed.push(action); failedMap[action] = accel }
    }
    if (payload.enabled && payload.bindings && typeof payload.bindings === 'object') {
      for (const [action, raw] of Object.entries(payload.bindings)) {
        if (ACTIONS.has(action) && typeof raw === 'string' && raw.length <= 64) request(action, normalize(raw), 'custom')
      }
    }
    if (payload.mediaKeys) {
      for (const [accel, action] of Object.entries(MEDIA)) request(action, accel, 'media')
    }

    for (const [key, old] of active) {
      if (wanted.has(key)) continue
      try { api.unregister(old.accel) } catch {}
      active.delete(key)
    }
    for (const [key, claim] of wanted) {
      let ok = active.has(key)
      if (ok) active.get(key).action = claim.action
      else {
        try {
          ok = api.register(claim.accel, () => {
            const entry = active.get(key)
            if (entry) trigger(entry.action)
          })
          if (ok) active.set(key, { action: claim.action, accel: claim.accel })
        } catch {}
      }
      if (claim.types.has('custom')) {
        if (ok) registered[claim.action] = claim.accel
        else { failed.push(claim.action); failedMap[claim.action] = claim.accel }
      }
      if (claim.types.has('media')) media[ok ? 'registered' : 'failed'].push(claim.accel)
    }
    return { ok: failed.length === 0 && media.failed.length === 0, failed, failedMap, registered, media }
  }
}

module.exports = { createShortcutRegistry }

