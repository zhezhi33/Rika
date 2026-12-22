'use strict'
const { parseInvite } = require('../vendor/netease-room-invite.js')
const OPEN = 'rika-rooms:open-netease-invite'

function registerNetEaseRoomHandoff({ ipcMain, authorize, openExternal }) {
  let opening = false
  ipcMain.handle(OPEN, async (event, raw) => {
    // Authorize before parsing. An IPC message with this shape is not itself user consent.
    if (!authorize(event) || opening) return {ok:false,reason:'open_failed'}
    const invite = parseInvite(raw)
    if (!invite) return {ok:false,reason:'invalid_invite'}
    opening = true
    try {
      await openExternal(invite.url)
      return {ok:true}
    } catch {
      return {ok:false,reason:'open_failed'}
    } finally {
      opening = false
    }
  })
}
module.exports = { registerNetEaseRoomHandoff, OPEN }
