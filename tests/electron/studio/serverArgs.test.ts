import { expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serverArgs } from '../../../electron/studio/codex'

// No real proxy or user configuration is needed to test startup precedence.
it('uses the native macOS proxy route without replacing explicit network settings', () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-args-'))
  const base = ['app-server', '--listen', 'stdio://']
  try {
    expect(serverArgs('darwin', {}, home)).toEqual([...base, '--enable', 'respect_system_proxy'])
    expect(serverArgs('win32', {}, home)).toEqual(base)
    for (const key of ['HTTPS_PROXY', 'http_proxy', 'ALL_PROXY']) {
      expect(serverArgs('darwin', { [key]: 'http://localhost:8080' }, home)).toEqual(base)
    }
    writeFileSync(join(home, 'config.toml'), '[features]\nrespect_system_proxy = false\n')
    expect(serverArgs('darwin', {}, home)).toEqual(base)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
