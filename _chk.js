const fs = require('node:fs')
const vm = require('node:vm')
const { execFileSync } = require('node:child_process')

for (const file of ['cloud.html','mini.html','desktop-lyric.html','installer-shell/ui.html']) {
  const src = fs.readFileSync(file, 'utf8')
  for (const m of src.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(m[1])) continue
    if (/type\s*=\s*["']module["']/.test(m[1])) {
      execFileSync(process.execPath, ['--input-type=module', '--check'], { input: m[2] })
    } else new vm.Script(m[2], { filename: file, lineOffset: src.slice(0,m.index).split('\n').length-1 })
  }
  const ids = new Set([...src.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]))
  const refs = [...src.matchAll(/\$\('([\w-]+)'\)/g)].map(m => m[1])
  const missing = [...new Set(refs.filter(id => !ids.has(id)))]
  console.log(file, ids.size, 'IDs', 'missing', missing)
  if (missing.length) process.exitCode = 1
}
for (const file of ['electron/main.js','electron/origin.js','electron/preload.js','bin/rika-player.js','server.js','steam-presence.js']) {
  execFileSync(process.execPath, ['--check', file])
}
