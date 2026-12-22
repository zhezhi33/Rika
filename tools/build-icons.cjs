'use strict'
// Use the approved raster logo as the only art source. An ICO's directory dimensions
// must agree with each PNG frame or Windows can fall back to a generic icon.
const { app, nativeImage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
const outputs = ['build/icon.ico', 'electron/rika-tray.ico']
const check = process.argv.includes('--check')

app.whenReady().then(() => {
  const art = nativeImage.createFromPath(path.join(root, 'build', 'icon.png'))
  if (art.isEmpty()) throw Error('RIKA icon artwork could not be decoded')
  const size = art.getSize()
  if (size.width !== size.height || size.width < 256) throw Error('Expected square icon source of at least 256 px')
  const frames = sizes.map(n => {
    const png = art.resize({width:n,height:n,quality:'best'}).toPNG()
    if (png.readUInt32BE(16) !== n || png.readUInt32BE(20) !== n) throw Error('PNG resize mismatch: ' + n)
    return png
  })
  const dir = Buffer.alloc(6 + frames.length * 16)
  dir.writeUInt16LE(1, 2)
  dir.writeUInt16LE(frames.length, 4)
  let offset = dir.length
  frames.forEach((png, i) => {
    const row = 6 + i * 16
    dir[row] = dir[row + 1] = sizes[i] === 256 ? 0 : sizes[i]
    dir.writeUInt16LE(1, row + 4)
    dir.writeUInt16LE(32, row + 6)
    dir.writeUInt32LE(png.length, row + 8)
    dir.writeUInt32LE(offset, row + 12)
    offset += png.length
  })
  const ico = Buffer.concat([dir, ...frames])
  for (const output of outputs) {
    const target = path.join(root, output)
    if (check) {
      if (!fs.readFileSync(target).equals(ico)) throw Error(output + ' is not generated from the approved RIKA art')
    } else if (!fs.existsSync(target) || !fs.readFileSync(target).equals(ico)) {
      fs.writeFileSync(target, ico)
    }
    const decoded = nativeImage.createFromPath(target)
    if (decoded.isEmpty()) throw Error('Windows icon could not be loaded: ' + output)
  }
  console.log((check ? 'Verified' : 'Built') + ' matching RIKA icons: ' + sizes.join(', ') + 'px')
  app.exit(0)
}).catch(error => {
  console.error(error.message)
  app.exit(1)
})
