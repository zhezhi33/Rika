'use strict'

// Blocking Tab at DOM keydown is too late: Chromium already changes :focus-visible.
// Attach to RIKA windows only. Leave modified OS shortcuts and other keys alone.
function blockTabTraversal(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.key === 'Tab' && !input.control && !input.alt && !input.meta) {
      event.preventDefault()
    }
  })
}

module.exports = { blockTabTraversal }
