'use strict'

const { createHash } = require('node:crypto')
const { promises: fs } = require('node:fs')
const path = require('node:path')

const argument = '--rika-splash-distribution='
const normalize = (entry, win) => win ? path.resolve(entry).toLowerCase() : path.resolve(entry)
const manifestLimit = 4_194_304

// Use the install identity rather than the build number. In-place updates and
// repairs do not turn an existing copy into a new one, even with shared userData.
async function splashDistributionId({ packaged, execPath, appPath, platform = process.platform }) {
  const win = platform === 'win32'
  const location = packaged ? path.dirname(execPath) : appPath
  const dir = normalize(location, win)
  let kind = packaged ? 'portable' : 'development', installation = ''
  if (packaged && win) {
    for (const name of ['rika-install-manifest.json', 'rika-program-files.json']) {
      try {
        const file = path.join(location, name)
        const meta = await fs.stat(file)
        if (!meta.isFile() || meta.size < 2 || meta.size > manifestLimit) continue
        const data = JSON.parse(await fs.readFile(file, 'utf8'))
        if (!data || typeof data.Root !== 'string' || normalize(data.Root, win) !== dir || data.Registered !== true ||
            (name === 'rika-install-manifest.json' && data.Format !== 2)) continue
        kind = 'installed'
        if (typeof data.InstallationId === 'string' && /^[a-f0-9]{32}$/.test(data.InstallationId)) installation = data.InstallationId
        break
      } catch { /* An ordinary portable copy has no managed install manifest. */ }
    }
  }
  return createHash('sha256').update(JSON.stringify([kind, dir, installation])).digest('hex').slice(0, 40)
}
module.exports = { argument, splashDistributionId }
