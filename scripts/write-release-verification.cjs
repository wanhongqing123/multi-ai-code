// Record the exact frozen source, packaged kernel and immutable asset digests.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const asar = require('@electron/asar')
const [output, platform] = process.argv.slice(2)
if (!output || !['win32-x64', 'darwin-arm64'].includes(platform)) {
  throw new Error('Usage: write-release-verification.cjs <release-directory> <platform-arch>')
}
const windows = platform === 'win32-x64'
const app = windows ? path.join(output, 'win-unpacked')
  : path.join(output, 'mac-arm64', 'Multi-AI Code.app', 'Contents')
const resources = path.join(app, windows ? 'resources' : 'Resources')
const archive = path.join(resources, 'app.asar')
const pkg = JSON.parse(asar.extractFile(archive, 'package.json'))
// @electron/asar splits lookup paths with the current platform's path.sep.
const manifest = JSON.parse(asar.extractFile(archive, path.join('bin', 'aicli', 'manifest.json'))).entries.codex
const kernel = path.join(resources, 'app.asar.unpacked', 'bin', 'aicli', 'codex', platform,
  windows ? 'codex.exe' : 'codex')
const version = execFileSync(kernel, ['--version'], { encoding: 'utf8' }).trim()
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const verificationCommit = git('rev-parse', 'HEAD')
const sourceCommit = process.env.EXPECTED_SOURCE_COMMIT || verificationCommit
const codexSourceCommit = git('-C', 'third_party/aicli/codex', 'rev-parse', 'HEAD')
if (sourceCommit !== verificationCommit) {
  // Release QA can be repaired after a product freeze without claiming a new
  // application build. Refuse every difference outside release QA/documentation.
  const changes = git('diff', '--name-only', sourceCommit, verificationCommit).split('\n').filter(Boolean)
  if (changes.some(name => !name.startsWith('.github/workflows/') &&
      !name.startsWith('docs/diagnostics/') &&
      !/^scripts\/(verify-release[^/]*|write-release-verification)\.cjs$/.test(name))) {
    throw new Error('Application sources differ from the frozen product source')
  }
}
if (manifest.sourceCommit !== codexSourceCommit || manifest.version !== version ||
    manifest.platformArch !== platform) throw new Error('Packaged manifest mismatch')
if (process.env.EXPECTED_CODEX_VERSION && version !== `codex-cli ${process.env.EXPECTED_CODEX_VERSION}`) {
  throw new Error('Packaged version mismatch')
}
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const names = fs.readdirSync(output).filter(name =>
  name.startsWith(`MultiAICode-${pkg.version}-`) &&
  /\.(exe|zip|dmg|blockmap)$/.test(name) || name === (windows ? 'latest.yml' : 'latest-mac.yml')).sort()
const assets = names.map(name => ({ name, bytes: fs.statSync(path.join(output, name)).size,
  sha256: digest(path.join(output, name)) }))
const record = { sourceCommit, verificationCommit, codexSourceCommit, hostVersion: pkg.version,
  platform, codexVersion: version, codexSha256: digest(kernel), assets,
  validation: 'Packaged native modules, installer contents and loopback real-kernel tool events; no real IM or paid model call' }
const prefix = `MultiAICode-${pkg.version}-${windows ? 'win32-x64' : 'arm64'}`
fs.writeFileSync(path.join(output, `${prefix}-verification.json`), JSON.stringify(record, null, 2) + '\n')
fs.writeFileSync(path.join(output, `${prefix}-SHA256SUMS.txt`),
  assets.map(asset => `${asset.sha256}  ${asset.name}`).join('\n') + '\n')
console.log(JSON.stringify(record, null, 2))
