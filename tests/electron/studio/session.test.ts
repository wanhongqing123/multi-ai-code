import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectProxy, MaiImSession, sessionOptions, type SessionBinding } from '../../../electron/studio/maiimSession'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

// Record only synthetic inputs. A queued write cannot be mistaken for a
// successful server acknowledgement, including when callbacks are reordered.
async function setup() {
  const sent: { op: string; body: unknown; id: string }[] = []
  const sockets: Array<(type: number, data: string) => void> = []
  const close = vi.fn()
  const notify = vi.fn()
  const binding: SessionBinding = {
    sessionOpen(_url, token, _ca, _proxy, callback) {
      expect(token).toBe('im-only')
      sockets.push(callback)
      return {}
    },
    sessionSend(_, data) {
      sent.push(JSON.parse(data))
      return true
    },
    sessionClose: close
  }
  const options = sessionOptions('https://ichat.life/api', async () => 'DIRECT')!
  const session = new MaiImSession(binding, options, 'im-only', notify)
  await session.start()
  const event = (type: number, data: unknown = {}) => sockets.at(-1)!(type, JSON.stringify(data))
  event(1)
  return { session, close, sent, event, notify, sockets }
}

it('isolates production settings from loopback overrides and honors the first configured proxy', async () => {
  vi.stubEnv('MAISTUDIO_SESSION_URL', 'wss://localhost:4333/api/v1/session-sync/ws')
  vi.stubEnv('MAISTUDIO_SESSION_CA_PEM', 'fixture-only')
  vi.stubEnv('MAISTUDIO_SESSION_PROXY', 'http://127.0.0.1:9111')
  const resolve = vi.fn(async () => 'PROXY localhost:8234; DIRECT')
  const config = sessionOptions('https://ichat.life/api', resolve)!
  expect(config.url).toBe('wss://ichat.life/api/v1/session-sync/ws')
  expect(config.ca).toContain('BEGIN CERTIFICATE')
  expect(config.ca).not.toContain('fixture-only')
  expect(await config.proxy()).toBe('http://localhost:8234')
  expect(resolve).toHaveBeenCalledWith(config.url)
  expect(connectProxy('DIRECT')).toBeNull()
  for (const route of ['', 'SOCKS5 localhost:1080; DIRECT', 'PROXY user@localhost:80', 'PROXY host:0'])
    expect(() => connectProxy(route)).toThrow()
  expect(() => sessionOptions('https://ichat.life.invalid/api', resolve)).toThrow()
  vi.stubEnv('MAISTUDIO_SESSION_URL', 'wss://other.test/api/v1/session-sync/ws')
  expect(() => sessionOptions('http://127.0.0.1:9111', resolve)).toThrow()
})

it('correlates concurrent responses by request ID and ignores stale replies', async () => {
  const { session, sent, event, notify } = await setup()
  const frame = { id: 'immutable' }
  const first = session.post('send', { frame })
  const second = session.post('poll', { detail_version: 1 })
  expect(sent[0]).toEqual({ op: 'studio.send', id: expect.any(String), body: { frame } })
  expect(sent[1].op).toBe('studio.poll')
  expect(sent[0].id).not.toBe(sent[1].id)
  event(3, { type: 'response', id: 'unrelated', status: 200 })
  event(3, { type: 'studio.changed', roster: true })
  event(3, { type: 'studio.changed' })
  event(3, { type: 'response', id: sent[1].id, status: 200, body: { messages: [] } })
  event(3, { type: 'response', id: sent[1].id, status: 401 })
  event(3, { type: 'response', id: sent[0].id, status: 409 })
  expect((await first).status).toBe(409)
  expect((await second).body).toEqual({ messages: [] })
  expect(notify.mock.calls.flat()).toEqual(['connected', 'roster', 'changed'])
  session.close()
})

it('releases in-flight sends on disconnect, retains frame identity, and invalidates old generations', async () => {
  const { session, sent, event, close, sockets, notify } = await setup()
  const payload = { frame: { id: 'keep-me' } }
  const one = session.post('send', payload)
  event(2)
  expect(await one).toEqual({ status: 0 })
  event(1)
  const two = session.post('send', payload)
  expect(sent[1].id).not.toBe(sent[0].id)
  expect(sent[1].body).toEqual(sent[0].body)
  event(3, { type: 'response', id: sent[0].id, status: 200 })
  await vi.advanceTimersByTimeAsync(15001)
  expect(await two).toEqual({ status: 0 })
  expect(close).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(2000)
  expect(sockets).toHaveLength(2)
  sockets[0](1, '')
  expect(notify.mock.calls.flat()).toEqual(['connected', 'disconnected', 'connected', 'disconnected'])
  event(1)
  const pending = session.post('ack', { ids: ['a'] })
  session.close()
  session.close()
  expect((await pending).status).toBe(0)
  expect(close).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('does not take the whole session down on a detail timeout', async () => {
  const { session, event, sent, close } = await setup()
  const detail = session.post('detail-reply', {})
  const ack = session.post('ack', { ids: ['kept'] })
  await vi.advanceTimersByTimeAsync(6001)
  expect((await detail).status).toBe(0)
  event(3, { type: 'response', id: sent[1].id, status: 200 })
  expect((await ack).status).toBe(200)
  expect(close).not.toHaveBeenCalled()
  session.close()
})

it('recovers from native queue saturation and cancels delayed reconnect on logout', async () => {
  const { session, event, close, sockets } = await setup()
  const result = session.post('poll', {})
  event(5)
  expect((await result).status).toBe(0)
  expect(close).toHaveBeenCalledOnce()
  session.close()
  await vi.advanceTimersByTimeAsync(3000)
  expect(sockets).toHaveLength(1)
})
