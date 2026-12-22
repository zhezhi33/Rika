const fs = require('node:fs')
const { version } = require('../package.json')
function sync(file, pattern, replacement) {
  const src = fs.readFileSync(file, 'utf8')
  if (!pattern.test(src)) throw Error('缺少版本标记 ' + file)
  const next = src.replace(pattern, replacement)
  if (next !== src) fs.writeFileSync(file, next)
}
sync('cloud.html', /(<span id="aboutVerTag"[^>]*>)v[^<]*/, '$1v' + version)
sync('installer-shell/RikaSetup.csproj', /<Version>[^<]*<\/Version>/, '<Version>' + version + '</Version>')
const lock = require('../package-lock.json')
if (lock.version !== version || lock.packages[''].version !== version) throw Error('package-lock.json 版本不一致，请先同步锁文件')
