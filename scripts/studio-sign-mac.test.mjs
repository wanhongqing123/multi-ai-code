// These fixtures exercise the pre-seal digest transition without a private
// key or network. The signed DMG still needs a real macOS verification.
import { afterEach, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manifests, artifactBuildCompleted } from './studio-sign-mac.cjs'

const dirs = []
const digest = (value) => createHash('sha256').update(value).digest('hex')
function fixture(sdk) {
  const app = mkdtempSync(join(tmpdir(), 'maistudio-sign-'))
  dirs.push(app)
  const path = (key) => join(app, 'Contents/Resources', key)
  const write = (key, data) => writeFileSync(path(key), data)
  const read = (key) => JSON.parse(readFileSync(path(key)))
  mkdirSync(path('codex'), { recursive: true })
  const sha256 = {}
  for (const tool of ['codex', 'codex-code-mode-host']) {
    write('codex/' + tool, tool)
    sha256[tool] = digest(tool)
  }
  write('codex/manifest.json', JSON.stringify({ profile: 'release', revision: 'pinned', sha256 }))
  if (sdk) {
    mkdirSync(path('maiim'))
    write('maiim/sdk-manifest.json', '{}')
    write('maiim/maiim.node', 'bridge')
    write(
      'maiim/bridge.json',
      JSON.stringify({ sdk: digest('{}'), binary: digest('bridge'), input: 'pinned' })
    )
  }
  return { app, write, read }
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
it.each([false, true])('updates only the hashes of signed code with MaiIM=%s', (sdk) => {
  const { app, write, read } = fixture(sdk)
  const refresh = manifests(app)
  write('codex/codex', 'signed')
  if (sdk) write('maiim/maiim.node', 'signed-bridge')
  refresh()
  expect(read('codex/manifest.json')).toEqual({
    profile: 'release',
    revision: 'pinned',
    sha256: { codex: digest('signed'), 'codex-code-mode-host': digest('codex-code-mode-host') }
  })
  if (sdk)
    expect(read('maiim/bridge.json')).toEqual({
      input: 'pinned',
      sdk: digest('{}'),
      binary: digest('signed-bridge')
    })
  expect(() => manifests(app)).not.toThrow()
})
it.each(['codex/codex', 'codex/codex-code-mode-host', 'maiim/maiim.node', 'maiim/sdk-manifest.json'])(
  'rejects modified input %s before signing',
  (file) => {
    const { app, write } = fixture(true)
    write(file, 'changed')
    expect(() => manifests(app)).toThrow('Invalid')
  }
)
it('does not sign or verify unrelated installer targets', () => {
  for (const file of ['setup.exe', 'app.zip', 'app.dmg.blockmap']) artifactBuildCompleted({ file })
})
