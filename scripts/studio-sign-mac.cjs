// Sign only staged MaiStudio bundles. Recompute the packaged binary digests
// between signing nested code and sealing the app. Never mutate build inputs.
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync, readdirSync, writeFileSync, realpathSync } = require('node:fs')
const { join, basename, resolve, relative, sep } = require('node:path')
const codesign = '/usr/bin/codesign'
const electronPlist = join(__dirname, '../build/maistudio-entitlements.plist')
const codeModePlist = join(__dirname, '../build/maistudio-code-mode-entitlements.plist')
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
function run(tool, args) {
  const r = spawnSync(tool, args, { encoding: 'utf8', timeout: 120000 })
  if (r.error) throw r.error
  if (r.status !== 0) throw Error(r.stderr.trim() || tool + ' failed')
  return r.stdout + r.stderr
}

function signingIdentity(id, keychain) {
  const args = ['find-identity', '-v', '-p', 'codesigning']
  if (keychain) args.push(keychain)
  const identities = [
    ...run('/usr/bin/security', args).matchAll(
      /\) ([0-9A-F]{40}) "(Developer ID Application: .* \(([A-Z0-9]{10})\))"/g
    )
  ]
  const eligible = identities.filter((m) => !id || m[1] === id || m[2] === id)
  if (eligible.length !== 1) throw Error('Select one valid Developer ID Application identity')
  const [, hash, name, team] = eligible[0]
  return { hash, name, team }
}

// Inspect all regular files, including executable code without a suffix.
// Symlinks inside versioned frameworks are aliases, not extra signing targets.
function inventory(app) {
  const binaries = [],
    bundles = []
  function visit(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isSymbolicLink()) {
        const target = relative(app, realpathSync(path))
        if (target === '..' || target.startsWith('..' + sep)) throw Error('External app symlink: ' + path)
      } else if (e.isDirectory()) {
        visit(path)
        if (/\.(app|framework|xpc)$/.test(e.name)) bundles.push(path)
      } else if (e.isFile() && run('/usr/bin/file', ['-b', path]).includes('Mach-O')) {
        binaries.push(path)
      }
    }
  }
  visit(join(app, 'Contents'))
  return { binaries, bundles }
}

function assertSignature(path, team, runtime = true) {
  run(codesign, ['--verify', '--strict', path])
  const info = run(codesign, ['--display', '--verbose=4', path])
  const actual = info.match(/^TeamIdentifier=(\w+)$/m)?.[1]
  if (
    !actual ||
    (team && team !== actual) ||
    !/^Authority=Developer ID Application:/m.test(info) ||
    !/^Timestamp=/m.test(info) ||
    (runtime && !/flags=.*\bruntime\b/.test(info))
  )
    throw Error('Incomplete Developer ID signature: ' + path)
  return actual
}

function manifests(app) {
  const resources = join(app, 'Contents/Resources')
  const codex = join(resources, 'codex')
  const manifest = join(codex, 'manifest.json')
  const data = JSON.parse(readFileSync(manifest, 'utf8'))
  const tools = ['codex', 'codex-code-mode-host']
  if (data.profile !== 'release' || tools.some((t) => data.sha256[t] !== hash(join(codex, t))))
    throw Error('Invalid unsigned Codex input')
  const sdk = join(resources, 'maiim')
  const stamp = join(sdk, 'bridge.json')
  const bridge = existsSync(stamp) ? JSON.parse(readFileSync(stamp, 'utf8')) : null
  if (
    existsSync(sdk) &&
    (!bridge ||
      hash(join(sdk, 'maiim.node')) !== bridge.binary ||
      hash(join(sdk, 'sdk-manifest.json')) !== bridge.sdk)
  )
    throw Error('Invalid MaiIM bridge input')
  return () => {
    for (const t of tools) data.sha256[t] = hash(join(codex, t))
    writeFileSync(manifest, JSON.stringify(data, null, 2) + '\n')
    if (bridge) {
      bridge.binary = hash(join(sdk, 'maiim.node'))
      writeFileSync(stamp, JSON.stringify(bridge))
    }
  }
}

// The standalone V8 host does not inherit Electron's entitlements. Give
// only that specific helper JIT access, without the app's microphone grant.
function nativeEntitlements(app, path) {
  if (path === join(app, 'Contents/Resources/codex/codex-code-mode-host')) return codeModePlist
}

function signItem(path, signer, keychain, plist) {
  const args = ['--force', '--sign', signer.hash, '--timestamp']
  args.push('--options', 'runtime')
  if (keychain) args.push('--keychain', keychain)
  if (plist) args.push('--entitlements', plist)
  console.log('Signing', basename(path))
  run(codesign, [...args, path])
}

// electron-builder mac.sign hook. The outer bundle signature covers all
// resource metadata, so no code or manifest can change after the last call.
function sign({ app, identity, keychain }) {
  app = realpathSync(app)
  if (
    basename(app) !== 'MaiStudio.app' ||
    run('/usr/bin/plutil', [
      '-extract',
      'CFBundleIdentifier',
      'raw',
      join(app, 'Contents/Info.plist')
    ]).trim() !== 'com.maistudio.desktop'
  )
    throw Error('Expected a staged MaiStudio bundle')
  const signer = signingIdentity(identity, keychain)
  const refresh = manifests(app)
  const { binaries, bundles } = inventory(app)
  for (const path of binaries) {
    if (path.includes('.app/Contents/MacOS/')) continue
    const framework = path.match(/\/([^/]+)\.framework\/Versions\/[^/]+\/([^/]+)$/)
    if (framework && framework[1] === framework[2]) continue
    signItem(path, signer, keychain, nativeEntitlements(app, path))
  }
  for (const bundle of bundles)
    signItem(bundle, signer, keychain, bundle.endsWith('.app') ? electronPlist : undefined)
  refresh()
  signItem(app, signer, keychain, electronPlist)
  run(codesign, ['--verify', '--deep', '--strict', app])
  for (const path of binaries) assertSignature(path, signer.team)
  manifests(app)
  // Verify the final sealed app before packaging the DMG. Signature
  // validity alone cannot tell us if the helper can initialize its runtime.
  const cli = join(app, 'Contents/Resources/codex/codex')
  console.log(run(process.execPath, [join(__dirname, 'verify-studio-code-mode.cjs'), cli]).trim())
  console.log('Verified Developer ID, runtime and secure timestamps:', binaries.length, 'Mach-O files')
}

// DMG signing is done by electron-builder before generating the blockmap.
// At completion only verify. Re-signing here would invalidate updater hashes.
function artifactBuildCompleted({ file }) {
  if (file?.endsWith('.dmg')) assertSignature(file, undefined, false)
}
module.exports = { nativeEntitlements, sign, artifactBuildCompleted, manifests, inventory, assertSignature }
