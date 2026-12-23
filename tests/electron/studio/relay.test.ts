import { expect, it, vi } from 'vitest'
import { connectIm } from '../../../electron/studio/relay'
import type { Identity } from '../../../electron/studio/auth'

// Match the public surface of the already bundled Lite Chat SDK. This tests
// the transport binding and deliberately cannot contact a live account.
const { mock, events } = vi.hoisted(() => {
  const events = new Map<string, (payload?: unknown) => void>()
  const mock = {
    on: (key: string, fn: () => void) => events.set(key, fn),
    destroy: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
    createCustomMessage: vi.fn((m) => m),
    sendMessage: vi.fn(async () => {})
  }
  return { mock, events }
})
vi.mock('@tencentcloud/lite-chat', () => ({
  default: {
    create: () => mock,
    EVENT: {
      SDK_READY: 'ready',
      SDK_NOT_READY: 'offline',
      KICKED_OUT: 'logout',
      MESSAGE_RECEIVED: 'message'
    },
    TYPES: { MSG_CUSTOM: 'TIMCustomElem', CONV_C2C: 'C2C' }
  }
}))
it('accepts only incoming C2C custom data for the logged-in IM account and drops late callbacks', async () => {
  const im = {
    sdkAppId: 1,
    self: 'im-b',
    human: 'im-a',
    peers: {},
    sig: 'fixture',
    expires: Date.now() + 60000
  }
  const identity: Identity = { owner: 'account', device: 'device', im }
  const recv = vi.fn(),
    change = vi.fn()
  const transport = await connectIm(identity, recv, change)
  expect(mock.login).toHaveBeenCalledWith({ userID: im.self, userSig: im.sig })
  await expect(transport.send(im.human, 'job')).rejects.toThrow()
  events.get('ready')!()
  await transport.send(im.human, 'job')
  expect(mock.createCustomMessage).toHaveBeenCalledWith({
    to: 'im-a',
    conversationType: 'C2C',
    payload: { data: 'job', description: '', extension: '' }
  })
  const m = {
    flow: 'in',
    from: 'im-a',
    to: 'im-b',
    type: 'TIMCustomElem',
    conversationType: 'C2C',
    payload: { data: 'data' }
  }
  const valid = { data: [m] }
  events.get('message')!({
    data: [
      { ...m, flow: 'out' },
      { ...m, to: 'im-c' },
      { ...m, conversationType: 'GROUP' },
      { ...m, type: 'TIMTextElem' },
      null
    ]
  })
  expect(recv).not.toHaveBeenCalled()
  events.get('message')!(valid)
  expect(recv).toHaveBeenCalledWith('im-a', 'data')
  events.get('logout')!()
  await expect(transport.send(im.human, 'late')).rejects.toThrow()
  transport.close()
  events.get('message')!(valid)
  expect(recv).toHaveBeenCalledTimes(1)
})
