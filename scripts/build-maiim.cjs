// Consume the binary SDK produced by MaiChat. MaiStudio only compiles the
// Node-API bridge. No MaiChat checkout or SDK implementation is needed when
// MAIIM_SDK_DIR points at a standalone distribution.
const { join, resolve } = require('node:path')
const { homedir } = require('node:os')
const { createHash } = require('node:crypto')
const { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const root = join(__dirname, '..')
const target = process.platform + '-' + process.arch
const licenses = ['LICENSE.MaiChat', 'LICENSE.nlohmann-json']
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// The original workstation-only SDK also reports ABI 1. Require the
// session feature manifest and restrict every linker input to system names.
const systemLinks = {
  'darwin-arm64': ['CoreFoundation', 'SystemConfiguration'],
  'win32-x64': ['ws2_32', 'crypt32', 'advapi32', 'user32', 'bcrypt', 'iphlpapi', 'normaliz', 'winmm']
}
function sessionCapable(meta) {
  const expected = systemLinks[meta.target]
  const links = meta.session_system_links
  return Array.isArray(expected) && Array.isArray(links) && links.length === expected.length &&
    expected.every(name => links.includes(name)) && Array.isArray(meta.session_transports) &&
    ['quic', 'tls', 'wss'].every(mode => meta.session_transports.includes(mode))
}
function loadSdk(dir, platform, arch) {
  const manifest = join(dir, 'manifest.json')
  if (!existsSync(manifest))
    throw Error('Missing MaiIM SDK at ' + dir + '. Set MAIIM_RELEASE_TAG or MAIIM_SDK_DIR.')
  const raw = readFileSync(manifest)
  const meta = JSON.parse(raw)
  // Only resolve known package paths, never arbitrary paths from a manifest.
  // Older ABI 1 archives lack native session symbols. Reject them before linking.
  const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(meta.version)
  const library = platform === 'win32' ? 'lib/MaiIM.lib' : 'lib/libMaiIM.a'
  if (
    !sessionCapable(meta) ||
    meta.name !== 'MaiIM' ||
    meta.abi !== 1 ||
    meta.target !== platform + '-' + arch ||
    meta.platform !== platform ||
    meta.arch !== arch ||
    meta.header !== 'include/MaiIM.h' ||
    meta.library !== library ||
    !version ||
    Number(version[1]) < 1 ||
    (Number(version[1]) === 1 && Number(version[2]) < 1)
  )
    throw Error('Incompatible MaiIM SDK. Expected QUIC/TLS/WSS sessions and ABI 1 for ' + platform + '-' + arch)
  const files = {}
  for (const name of [meta.header, library, ...licenses]) {
    const data = readFileSync(join(dir, name))
    if (!data.length || sha256(data) !== meta.sha256?.[name]) throw Error('Invalid MaiIM SDK file: ' + name)
    files[name] = data
  }
  return { raw, meta, files }
}

// A pinned tag takes precedence over a neighbouring development checkout.
function sdkDirectory() {
  if (process.env.MAIIM_SDK_DIR) return resolve(process.env.MAIIM_SDK_DIR)
  const tag = process.env.MAIIM_RELEASE_TAG
  if (tag) {
    const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
    const path = execFileSync(
      python,
      ['-X', 'utf8', join(__dirname, 'fetch-maiim.py'), '--tag', tag, '--target', target],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
    )
    return path.trim()
  }
  const repo = resolve(process.env.MAICHAT_REPO || join(root, '../MaiChat'))
  return join(repo, '.cache/maiim-sdk', target)
}

function build() {
  const sdk = sdkDirectory()
  const { raw, meta, files } = loadSdk(sdk, process.platform, process.arch)
  if (meta.release_tag) console.log('MaiChat Release', meta.release_tag, meta.commit)
  const bridge = readFileSync(join(root, 'native/maiim/bridge.cc'))
  const out = join(root, '.cache/maistudio/maiim-sdk', target)
  const work = join(out, 'bridge')
  const binary = join(out, 'maiim.node')
  const stamp = join(out, 'bridge.json')
  const version = require('electron/package.json').version
  const input = createHash('sha256')
    .update(version)
    .update(raw)
    .update(bridge)
    .update(readFileSync(__filename))
    .digest('hex')
  let cached
  if (existsSync(stamp)) cached = JSON.parse(readFileSync(stamp, 'utf8'))
  mkdirSync(work, { recursive: true })
  if (cached?.input !== input || !existsSync(binary) || cached.binary !== sha256(readFileSync(binary))) {
    // Stage only verified bytes, so paths with spaces and changes to the
    // upstream package during compilation cannot change the selected SDK.
    const lib = process.platform === 'win32' ? 'MaiIM.lib' : 'libMaiIM.a'
    writeFileSync(join(work, 'bridge.cc'), bridge)
    writeFileSync(join(work, 'MaiIM.h'), files[meta.header])
    writeFileSync(join(work, lib), files[meta.library])
    const binding = {
      target_name: 'maiim',
      sources: ['bridge.cc'],
      libraries: ['<(module_root_dir)/' + lib, ...meta.session_system_links.map(name =>
        process.platform === 'win32' ? name + '.lib' : '-framework ' + name)],
      defines: ['NAPI_VERSION=8'],
      cflags_cc: ['-std=c++17'],
      xcode_settings: { MACOSX_DEPLOYMENT_TARGET: '11.0', CLANG_CXX_LANGUAGE_STANDARD: 'c++17' },
      msvs_settings: { VCCLCompilerTool: { RuntimeLibrary: 2, AdditionalOptions: ['/std:c++17', '/utf-8'] } }
    }
    writeFileSync(join(work, 'binding.gyp'), JSON.stringify({ targets: [binding] }))
    execFileSync(
      process.execPath,
      [
        require.resolve('node-gyp/bin/node-gyp.js'),
        'rebuild',
        '--target=' + version,
        '--arch=' + process.arch,
        '--dist-url=https://electronjs.org/headers',
        '--devdir=' + join(homedir(), '.electron-gyp')
      ],
      { cwd: work, stdio: 'inherit' }
    )
    copyFileSync(join(work, 'build/Release/maiim.node'), binary)
    writeFileSync(
      stamp,
      JSON.stringify({ target, input, binary: sha256(readFileSync(binary)), sdk: sha256(raw) })
    )
  }
  writeFileSync(join(out, 'sdk-manifest.json'), raw)
  for (const name of licenses) writeFileSync(join(out, name), files[name])
  console.log('Linked MaiIM SDK', meta.version, meta.target, meta.sha256[meta.library])
}

function verifyPackagedInput(dir, expected) {
  const stamp = JSON.parse(readFileSync(join(dir, 'bridge.json'), 'utf8'))
  const raw = readFileSync(join(dir, 'sdk-manifest.json'))
  const meta = JSON.parse(raw)
  if (
    !sessionCapable(meta) ||
    stamp.target !== expected ||
    meta.target !== expected ||
    stamp.sdk !== sha256(raw) ||
    stamp.binary !== sha256(readFileSync(join(dir, 'maiim.node'))) ||
    licenses.some((name) => sha256(readFileSync(join(dir, name))) !== meta.sha256[name])
  )
    throw Error('Rebuild MaiIM for ' + expected)
}
module.exports = { loadSdk, verifyPackagedInput }
if (require.main === module) build()
