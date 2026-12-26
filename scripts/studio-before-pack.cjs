// Production artifacts must come from the pinned Studio build, never the
// neighbouring 2.x customized CLI or an unoptimized local development build.
const { createHash } = require('node:crypto')
const { createReadStream, readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { Arch } = require('builder-util')

module.exports = async function beforePack({ electronPlatformName, arch }) {
  if (process.platform !== electronPlatformName)
    throw Error('Build the native Codex runtime on the target platform')
  // The Node-API library is outside ASAR. Refuse a cross-architecture or
  // incomplete build before writing an installer that cannot load MaiIM.
  const target = electronPlatformName + '-' + Arch[arch]
  const sdk = join(__dirname, '../.cache/maistudio/maiim-sdk', target)
  if (Arch[arch] !== process.arch) throw Error('Build MaiIM on the target architecture')
  require('./build-maiim.cjs').verifyPackagedInput(sdk, target)
  const dir = join(__dirname, '../bin/aicli/studio', electronPlatformName + '-' + Arch[arch])
  const meta = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  if (
    meta.profile !== 'release' ||
    meta.version !== '0.179.0' ||
    meta.revision !== 'def35dcf1e9d26e96d542cbe87d9db15d088cb6b'
  )
    throw Error('Rebuild the Studio release kernel')
  const required = ['codex', 'codex-code-mode-host']
  if (electronPlatformName === 'win32') required.push('codex-command-runner', 'codex-windows-sandbox-setup')
  const files = required.map((name) => (electronPlatformName === 'win32' ? name + '.exe' : name))
  const expected = [...files, 'manifest.json', 'LICENSE'].sort()
  if (JSON.stringify(readdirSync(dir).sort()) !== JSON.stringify(expected))
    throw Error('Invalid Studio runtime inventory')
  for (const file of files) {
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(join(dir, file))) digest.update(chunk)
    if (meta.sha256[file] !== digest.digest('hex')) throw Error('Unexpected file content: ' + file)
  }
}
