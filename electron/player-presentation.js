'use strict'

const CHANNEL='player:presentation'

// Background throttling stays disabled for the main audio clock. Chromium
// therefore reports a minimized/hidden main window as visible. Send the true
// native state to the renderer without making it infer that from playback.
function bindPlayerPresentation(win) {
  const contents=win.webContents
  let last=''
  let pending=null
  function publish(force=false) {
    if(win.isDestroyed()||contents.isDestroyed())return
    const state=!win.isVisible()||win.isMinimized()?'hidden':win.isFocused()?'foreground':'inactive'
    if(force||state!==last){last=state;contents.send(CHANNEL,state)}
  }
  function update() {
    if(pending!==null)return
    pending=setImmediate(()=>{
      pending=null
      publish()
    })
  }
  for(const event of ['show','hide','minimize','restore','focus','blur'])win.on(event,update)
  contents.on('did-finish-load',()=>publish(true))
  win.once('closed',()=>{if(pending!==null)clearImmediate(pending)})
}
module.exports={bindPlayerPresentation}
