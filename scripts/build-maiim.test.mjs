// Synthetic binary distributions exercise the packaging boundary without
// requiring a second platform toolchain or a live account.
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, afterEach } from 'vitest'
import { loadSdk, verifyPackagedInput } from './build-maiim.cjs'

const dirs = []
const hash = (value) => createHash('sha256').update(value).digest('hex')
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function distribution(platform, arch) {
  const dir = mkdtempSync(join(tmpdir(), 'MaiIM fixture '))
  dirs.push(dir)
  for (const sub of ['include', 'lib']) mkdirSync(join(dir, sub))
  const header = 'include/MaiIM.h'
  const library = platform === 'win32' ? 'lib/MaiIM.lib' : 'lib/libMaiIM.a'
  const target = platform + '-' + arch
  const sha256 = {}
  for (const file of [header, library, 'LICENSE.MaiChat', 'LICENSE.nlohmann-json']) {
    writeFileSync(join(dir, file), file)
    sha256[file] = hash(file)
  }
  const meta = {
    name: 'MaiIM', version: '7.1.19', abi: 1, target, platform, arch, header, library, sha256,
    session_transports: ['quic', 'tls', 'wss'],
    session_system_links: platform === 'darwin' ? ['CoreFoundation', 'SystemConfiguration'] :
      ['ws2_32', 'crypt32', 'advapi32', 'user32', 'bcrypt', 'iphlpapi', 'normaliz', 'winmm']
  }
  const write = (changes) =>
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...meta, ...changes }))
  write({})
  return { dir, meta, write }
}

it.each([
  ['darwin', 'arm64'],
  ['win32', 'x64']
])('verifies the %s distribution before linking', (platform, arch) => {
  const { dir, meta, write } = distribution(platform, arch)
  expect(loadSdk(dir, platform, arch).meta).toEqual(meta)
  for (const changes of [{ version: '1.0.0' }, { abi: 2 }, { arch: 'other' }, { library: '../other.a' }]) {
    write(changes)
    expect(() => loadSdk(dir, platform, arch)).toThrow('Incompatible')
  }
  // Legacy archives share the same version and ABI. Never accept linker
  // flags or library paths supplied by an untrusted distribution.
  for (const changes of [
    { session_transports: undefined }, { session_transports: ['wss'] },
    { session_system_links: [] }, { session_system_links: [...meta.session_system_links, '-L/tmp'] }
  ]) {
    write(changes)
    expect(() => loadSdk(dir, platform, arch)).toThrow('Incompatible')
  }
  write({})
  writeFileSync(join(dir, meta.library), 'wrong')
  expect(() => loadSdk(dir, platform, arch)).toThrow('Invalid MaiIM SDK file')
})

it('rejects a mismatched binary or license before packaging', () => {
  const { dir, meta } = distribution('darwin', 'arm64')
  const manifest = JSON.stringify(meta)
  writeFileSync(join(dir, 'sdk-manifest.json'), manifest)
  writeFileSync(join(dir, 'maiim.node'), 'bridge')
  writeFileSync(
    join(dir, 'bridge.json'),
    JSON.stringify({ target: meta.target, binary: hash('bridge'), sdk: hash(manifest) })
  )
  verifyPackagedInput(dir, meta.target)
  expect(() => verifyPackagedInput(dir, 'win32-x64')).toThrow()
  for (const file of ['maiim.node', 'LICENSE.MaiChat']) {
    writeFileSync(join(dir, file), 'changed')
    expect(() => verifyPackagedInput(dir, meta.target)).toThrow()
    writeFileSync(join(dir, file), 'bridge')
  }
})
