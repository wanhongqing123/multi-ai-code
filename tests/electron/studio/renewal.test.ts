import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StudioLogin, type Identity } from '../../../electron/studio/auth'
import { StudioPreferences } from '../../../electron/studio/preferences'
import { StudioRenewal } from '../../../electron/studio/renewal'
import { Studio, initial } from '../../../electron/studio/studio'

const record = { owner: 'a', grant: 'grant', self: 'host', human: 'phone', token: 'msr1_' + 'x'.repeat(43) }
const binding = { app_id: 'maistudio', device_id: 'B', owner_id: 'a', grant_id: 'grant' }
const identity = (): Identity => ({
  owner: 'a',
  device: 'B',
  renewal: record,
  im: {
    transport: 'maiim',
    self: 'host',
    human: 'phone',
    grant_id: 'grant',
    grants: {},
    peers: {},
    token: 'short',
    expires: Date.now() + 3600000
  }
})

afterEach(() => vi.useRealTimers())

it('renews only the bound account and grant without leaking renewal data to UI or requests', async () => {
  const update = vi.fn()
  const issue = () => ({ ...binding, im: identity().im, keep_login: true })
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json(issue()))
  const auth = new StudioLogin('https://test.invalid', 'B', 'host', update, vi.fn(), request)
  expect(await auth.manage('renew', record)).toMatchObject({ owner: 'a', renewal: record })
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('https://test.invalid/v1/auth/studio/renew')
  expect(JSON.parse(String(init.body))).toEqual(binding)
  expect(init).toMatchObject({
    redirect: 'error',
    credentials: 'omit',
    headers: { Authorization: 'Bearer ' + record.token }
  })
  for (const change of [{ owner_id: 'b' }, { im: { ...identity().im, grant_id: 'new' } }]) {
    request.mockResolvedValueOnce(Response.json({ ...issue(), ...change }))
    expect(await auth.manage('renew', record)).toBeUndefined()
  }
  request.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await auth.manage('renew', record)).toBeUndefined()
  request.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(auth.manage('renew', record)).rejects.toThrow()
  expect(update).not.toHaveBeenCalled()
})

function fixture() {
  vi.useFakeTimers()
  const store = { remember: vi.fn(), login: () => record }
  const manage = vi.fn(async (): Promise<Identity | undefined> => identity())
  const ready = vi.fn()
  const lock = vi.fn()
  const suspend = vi.fn()
  return { keeper: new StudioRenewal({ manage }, store, ready, lock, suspend), manage, ready, lock, store, suspend }
}

it('renews ahead of expiry and retries a transient failure without interrupting a turn', async () => {
  const { keeper, manage, ready, lock, store } = fixture()
  keeper.signedIn(identity())
  manage.mockRejectedValueOnce(Error('offline'))
  await vi.advanceTimersByTimeAsync(3300000)
  expect(manage).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(300000)
  expect(ready).toHaveBeenCalledTimes(2)
  expect(lock).not.toHaveBeenCalled()
  manage.mockResolvedValueOnce(undefined)
  await vi.advanceTimersByTimeAsync(3300000)
  expect(store.remember).toHaveBeenLastCalledWith()
  expect(lock).toHaveBeenCalledWith('signedOut')
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers across an offline restart and ignores a late grant after logout', async () => {
  const { keeper, manage, ready, lock, store } = fixture()
  manage.mockRejectedValueOnce(Error('offline'))
  expect(keeper.restore()).toBe(true)
  expect(lock).toHaveBeenCalledWith('recovering')
  await vi.advanceTimersByTimeAsync(2000)
  expect(ready).toHaveBeenCalledTimes(1)
  let finish!: (next: Identity) => void
  manage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await vi.advanceTimersByTimeAsync(3300000)
  keeper.logout()
  finish(identity())
  await vi.advanceTimersByTimeAsync(0)
  expect(manage).toHaveBeenLastCalledWith('logout', record)
  expect(store.remember).toHaveBeenLastCalledWith()
  expect(ready).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

// The fake codec checks record scoping. Actual OS encryption is exercised by
// the packaged desktop restart test, not simulated by importing Electron here.
it('restores the local session choice before dispatch and isolates account, project and installation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-prefs-'))
  const codec = {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text),
    decryptString: (bytes: Buffer) => bytes.toString(),
    getSelectedStorageBackend: () => 'gnome_libsecret' as const
  }
  const prefs = new StudioPreferences(root, 'host', codec)
  const data = initial()
  const open = () =>
    new Studio(
      identity(),
      data,
      () => {},
      () => {},
      undefined,
      undefined,
      prefs
    )
  const first = open()
  const id = first.create('/project', 'demo')
  const t = first.thread(id)
  try {
    await first.handle({ type: 'approvalMode', id, mode: 'full' })
    first.close()
    const second = open()
    second.attach({
      async call() {
        return {}
      },
      close() {}
    })
    expect(second.approvalFor(id).mode).toBe('full')
    expect(second.approvalFor(second.create('/project', 'other')).mode).toBe('ask')
    expect(prefs.restore('other', [t]).size).toBe(0)
    expect(prefs.restore('a', [{ ...t, cwd: '/other' }]).size).toBe(0)
    expect(new StudioPreferences(root, 'other', codec).restore('a', [t]).size).toBe(0)
    await second.handle({ type: 'approvalMode', id, mode: 'review' })
    expect(prefs.restore('a', [t]).get(id)).toBe('review')
    await second.handle({ type: 'approvalMode', id, mode: 'ask' })
    expect(prefs.restore('a', [t]).size).toBe(0)
    second.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('suspends only IM across offline expiry and restores the original grant in place', async () => {
  const { keeper, manage, ready, lock, suspend } = fixture()
  manage.mockRejectedValue(Error('offline'))
  keeper.signedIn(identity())
  await vi.advanceTimersByTimeAsync(3600000)
  expect(lock).not.toHaveBeenCalled()
  expect(suspend).toHaveBeenCalledOnce()
  expect(ready).toHaveBeenCalledTimes(1)
  manage.mockImplementation(async () => identity())
  await vi.advanceTimersByTimeAsync(60000)
  expect(manage).toHaveBeenLastCalledWith('renew', record)
  expect(ready).toHaveBeenCalledTimes(2)
  expect(lock).not.toHaveBeenCalled()
  keeper.stop()
})

it('retries a failed outage probe if the channel expires during it, then honors revocation', async () => {
  const { keeper, manage, lock, suspend } = fixture()
  keeper.signedIn(identity())
  keeper.connection(true)
  let reject!: (error: Error) => void
  manage.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  keeper.connection(false)
  await vi.advanceTimersByTimeAsync(10000)
  keeper.expired()
  expect(suspend).toHaveBeenCalledOnce()
  expect(manage).toHaveBeenCalledOnce()
  reject(Error('offline'))
  await vi.advanceTimersByTimeAsync(0)
  expect(lock).not.toHaveBeenCalled()
  manage.mockResolvedValueOnce(undefined)
  await vi.advanceTimersByTimeAsync(2000)
  expect(manage).toHaveBeenCalledTimes(2)
  expect(lock).toHaveBeenCalledWith('signedOut')
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps a legacy scan distinct from QR expiry and never tries a grant from another service', async () => {
  const { keeper, manage, lock } = fixture()
  const legacy = identity()
  delete legacy.renewal
  keeper.signedIn(legacy)
  await vi.advanceTimersByTimeAsync(3600000)
  expect(manage).not.toHaveBeenCalled()
  expect(lock).toHaveBeenCalledWith('sessionExpired')
})

it('ignores the old channel expiry while the server rotates a short credential', async () => {
  const { keeper, manage, lock, ready } = fixture()
  keeper.signedIn(identity())
  let finish!: (next: Identity) => void
  manage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await vi.advanceTimersByTimeAsync(3300000)
  keeper.expired()
  finish(identity())
  await vi.advanceTimersByTimeAsync(0)
  expect(ready).toHaveBeenCalledTimes(2)
  expect(manage).toHaveBeenCalledTimes(1)
  expect(lock).not.toHaveBeenCalled()
  keeper.stop()
})

// A transport failure can also mean a network change. Only a response to
// the bound renewal request can distinguish that from an offline revocation.
it('verifies a sustained outage once and ignores a transient disconnect', async () => {
  const { keeper, manage, lock, store } = fixture()
  keeper.signedIn(identity())
  keeper.connection(false)
  await vi.advanceTimersByTimeAsync(12000)
  expect(manage).not.toHaveBeenCalled()
  keeper.connection(true)
  keeper.connection(false)
  await vi.advanceTimersByTimeAsync(9000)
  keeper.connection(true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(manage).not.toHaveBeenCalled()
  manage.mockRejectedValueOnce(Error('no network'))
  keeper.connection(false)
  keeper.connection(false)
  await vi.advanceTimersByTimeAsync(60000)
  expect(manage).toHaveBeenCalledTimes(1)
  expect(lock).not.toHaveBeenCalled()
  expect(store.remember).toHaveBeenCalledTimes(1)
  keeper.connection(true)
  keeper.connection(false)
  manage.mockResolvedValueOnce(undefined)
  await vi.advanceTimersByTimeAsync(10000)
  expect(manage).toHaveBeenCalledTimes(2)
  expect(lock).toHaveBeenCalledWith('signedOut')
  expect(vi.getTimerCount()).toBe(0)
})

it('shares a pending check with scheduled renewal and retries the due refresh after failure', async () => {
  const { keeper, manage, ready, lock } = fixture()
  keeper.signedIn(identity())
  keeper.connection(true)
  await vi.advanceTimersByTimeAsync(3289000)
  let fail!: (e: Error) => void
  manage.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  keeper.connection(false)
  await vi.advanceTimersByTimeAsync(12000)
  expect(manage).toHaveBeenCalledTimes(1)
  fail(Error('offline'))
  await vi.advanceTimersByTimeAsync(2001)
  expect(manage).toHaveBeenCalledTimes(2)
  expect(ready).toHaveBeenCalledTimes(2)
  expect(lock).not.toHaveBeenCalled()
  keeper.stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not verify an old disconnect after logout or a grant replacement', async () => {
  const { keeper, manage } = fixture()
  keeper.signedIn(identity())
  keeper.connection(true)
  keeper.connection(false)
  keeper.signedIn(identity())
  await vi.advanceTimersByTimeAsync(10001)
  expect(manage).not.toHaveBeenCalled()
  keeper.connection(true)
  keeper.connection(false)
  keeper.logout()
  await vi.advanceTimersByTimeAsync(10001)
  expect(manage).toHaveBeenCalledOnce()
  expect(manage).toHaveBeenCalledWith('logout', record)
})
