import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { GoogleConnection } from '../../../electron/studio/google'
import { localAntigravity } from '../../../electron/studio/localAntigravity'
import type { Studio } from '../../../electron/studio/studio'

vi.mock('../../../electron/studio/localAntigravity', () => ({ localAntigravity: vi.fn() }))

// Simulate a clean profile, independent of what is installed on the test host.
const mac = it.runIf(process.platform === 'darwin')
const discover = vi.mocked(localAntigravity)
const root = mkdtempSync(join(tmpdir(), 'studio-google-'))
const download = vi.fn(async (): Promise<Response> => { throw Error('unexpected download') })
const connection = () => new GoogleConnection({} as Studio, join(root, 'agent'), vi.fn(), download)

afterEach(() => { vi.resetAllMocks() })
afterAll(() => rmSync(root, { recursive: true, force: true }))

mac('recognizes agy without signing in and never converts Connect into a download after removal', async () => {
  discover.mockResolvedValueOnce('/signed/antigravity').mockResolvedValueOnce(undefined)
  const google = connection()
  await google.connect(false)
  expect(google.status).toMatchObject({ installed: true, phase: 'idle', error: undefined })
  await google.connect(true)
  expect(google.status).toMatchObject({ installed: false, phase: 'idle', error: undefined })
  expect(download).not.toHaveBeenCalled()
})

mac('only offers installation on a clean Mac and never downloads at startup', async () => {
  const google = connection()
  await google.connect(false)
  expect(google.status).toMatchObject({ installed: false, phase: 'idle' })
  expect(download).not.toHaveBeenCalled()
  await google.connect(true)
  expect(download).toHaveBeenCalledOnce()
})

mac('ignores discovery completing after profile close', async () => {
  discover.mockResolvedValueOnce('/signed/antigravity')
  const google = connection()
  const pending = google.connect(false)
  expect(google.status.phase).toBe('detecting')
  google.close()
  await pending
  expect(google.status.installed).toBe(false)
  expect(download).not.toHaveBeenCalled()
})

mac('rejects an unrelated executable even if an agy link points at it', async () => {
  const actual = await vi.importActual<typeof import('../../../electron/studio/localAntigravity')>(
    '../../../electron/studio/localAntigravity')
  // This exercises the OS signature check without executing any candidate.
  expect(await actual.localAntigravity(new AbortController().signal, ['/usr/bin/true'])).toBeUndefined()
})
