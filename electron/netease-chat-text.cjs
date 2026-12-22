'use strict'

const MAX_TEXT_LENGTH = 300
function normalizeNetEaseChatText(value) {
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) return ''
  const text = value.replace(/\r\n?/g, '\n').trim()
  // Keep case, Unicode/emoji (including ZWJ) and intentional newlines.
  // Reject C0/C1 spoof controls and explicit bidi overrides without silently
  // changing the text the sender reviewed. The provider treats this as text.
  if (!text || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\ud800-\udfff]/u.test(text)) return ''
  return text
}
module.exports = { MAX_TEXT_LENGTH, normalizeNetEaseChatText }
