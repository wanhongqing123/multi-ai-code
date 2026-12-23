import { expect, it, vi } from 'vitest'
import { connectIm } from '../../../electron/studio/relay'
import type { Identity } from '../../../electron/studio/auth'

// Match the public surface of the already bundled Lite Chat SDK. This tests
// the transport binding and deliberately cannot contact a live account.
const { mock, events } = vi.hoisted(() => {
  const events = new Map<string, (payload?: unknown) => void>()
  const mock = {
    on: (key: string, fn: () => void) => events.set(key, fn),
    getUserProfile: vi.fn(),
    destroy: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
    createCustomMessage: vi.fn((m) => m),
    sendMessage: vi.fn(async () => {})
  }
  return { mock, events }
})
vi.mock('../../../electron/studio/tencent', () => ({
  tencentSdk: () => ({
    create: () => mock,
    EVENT: {
      FRIEND_LIST_UPDATED: 'friends',
      SDK_READY: 'ready',
      SDK_NOT_READY: 'offline',
      KICKED_OUT: 'logout',
      MESSAGE_RECEIVED: 'message'
    },
    TYPES: { MSG_CUSTOM: 'TIMCustomElem', CONV_C2C: 'C2C' }
  })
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
  expect(mock.sendMessage).toHaveBeenCalledWith(expect.anything(), {
    messageControlInfo: { excludedFromUnreadCount: true, excludedFromLastMessage: true },
    offlinePushInfo: { disablePush: true }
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

it('reads only the human owner profile, rejecting stale updates and non-HTTPS photos', async () => {
  const identity: Identity = {
    owner: 'whq',
    device: 'device',
    im: {
      sdkAppId: 1,
      self: 'device-im',
      human: 'owner-im',
      peers: {},
      sig: 'fixture',
      expires: Date.now() + 60000
    }
  }
  const notify = vi.fn()
  const transport = await connectIm(identity, vi.fn(), vi.fn(), notify)
  const photo = 'https://images.invalid/person.jpg'
  const data = [
    { userID: 'device-im', nick: 'wrong' },
    { userID: 'owner-im', nick: '  昵称  ', avatar: photo, custom: 'private' }
  ]
  mock.getUserProfile.mockResolvedValueOnce({ data })
  events.get('ready')!()
  await Promise.resolve()
  expect(mock.getUserProfile).toHaveBeenCalledWith({ userIDList: ['owner-im'] })
  expect(notify).toHaveBeenCalledWith({ nickname: '昵称', avatar: photo })
  mock.getUserProfile.mockResolvedValueOnce({ data: [{ userID: 'owner-im', avatar: 'file:///blocked' }] })
  events.get('friends')!()
  await Promise.resolve()
  expect(notify).toHaveBeenLastCalledWith({ nickname: undefined, avatar: undefined })
  mock.getUserProfile.mockResolvedValueOnce({ data })
  events.get('friends')!()
  transport.close()
  await Promise.resolve()
  expect(notify).toHaveBeenCalledTimes(2)
})

it('does not send a fixture login to Tencent, or accept traffic after expiry', async () => {
  const im = {
    sdkAppId: 1,
    self: 'im-b',
    human: 'im-a',
    peers: {},
    sig: 'fixture',
    expires: Date.now() + 60000
  }
  const identity = { owner: 'account', device: 'device', im }
  mock.login.mockClear()
  await expect(connectIm({ ...identity, im: { ...im, mock: true } }, vi.fn(), vi.fn())).rejects.toThrow()
  expect(mock.login).not.toHaveBeenCalled()
  const receive = vi.fn()
  const transport = await connectIm(identity, receive, vi.fn())
  events.get('ready')!()
  im.expires = 0
  events.get('message')!({
    data: [
      {
        flow: 'in',
        from: 'im-a',
        to: 'im-b',
        type: 'TIMCustomElem',
        conversationType: 'C2C',
        payload: { data: 'test' }
      }
    ]
  })
  expect(receive).not.toHaveBeenCalled()
  await expect(transport.send('im-a', 'test')).rejects.toThrow()
  transport.close()
})
