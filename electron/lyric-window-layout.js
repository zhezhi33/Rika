'use strict'

// Native Electron coordinates are DIP. Keep the whole frameless lyric sheet on the
// monitor's usable area on restore and when a longer line asks for more height.
function fitLyricBounds(request, area) {
  const limit = (value, fallback, lo, hi) => {
    const n = Number.isFinite(value) ? Math.round(value) : fallback
    return Math.min(hi, Math.max(lo, n))
  }
  const width = limit(request.width, 680, 420, area.width)
  const height = limit(request.height, 136, 96, area.height)
  return {
    x: limit(request.x, area.x, area.x, area.x + area.width - width),
    y: limit(request.y, area.y, area.y, area.y + area.height - height),
    width,
    height,
  }
}

module.exports = { fitLyricBounds }
