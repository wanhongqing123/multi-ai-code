import { expect, it, vi } from 'vitest'
import { startupRoute, workstation } from '../../../electron/studio/workstationFactory'
import type { TencentGrant } from '../../../electron/studio/auth'
import { storageUrl } from '../../../electron/studio/tencentFiles'
import { frame, phone } from '../../../electron/studio/protocol'

// Keep both the user identity and SDK completely local. Exercise the adapter
// through the same subscription used by the Electron composition root.
const { sdk, events } = vi.hoisted(() => {
  const events = new Map<string, (payload?: unknown) => void>()
  const sdk = {
    on: (key: string, fn: () => void) => events.set(key, fn),
    getUserProfile: vi.fn(async () => ({ data: [{ userID: 'phone', nick: ' owner ' }] })),
    destroy: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
    createCustomMessage: vi.fn((m) => m),
    createFileMessage: vi.fn((m) => m),
    sendMessage: vi.fn(async () => {})
  }
  return { sdk, events }
})
vi.mock('../../../electron/studio/tencent', () => ({
  tencentSdk: () => ({
    create: () => sdk,
    EVENT: {
      FRIEND_LIST_UPDATED: 'friends',
      SDK_READY: 'ready',
      SDK_NOT_READY: 'offline',
      KICKED_OUT: 'logout',
      MESSAGE_RECEIVED: 'message'
    },
    TYPES: { MSG_CUSTOM: 'custom', MSG_FILE: 'file', CONV_C2C: 'C2C' }
  })
}))

const credentials = (): TencentGrant => ({
  transport: 'tencent',
  sdkAppId: 1,
  self: 'work',
  human: 'phone',
  peers: { laptop: 'peer' },
  sig: 'private-fixture',
  expires: Date.now() + 60000
})
const pc = { device: 'desktop', session: 'room' }
const address = { owner: 'account', device: pc.device }
const api = vi.fn()
const hooks = () => ({
  profile: vi.fn(),
  online: vi.fn(),
  expired: vi.fn(),
  roster: vi.fn(),
  receive: vi.fn()
})

it('fixes the route before login and never passes credentials to business code', () => {
  expect(startupRoute()).toBe('maiim')
  expect(startupRoute('tencent')).toBe('tencent')
  expect(() => startupRoute('auto')).toThrow()
  const identity = { ...address, im: credentials() }
  expect(() => workstation('maiim', '', identity, '', api)).toThrow()
  const channel = workstation('tencent', '', identity, '', api)
  expect(channel.identity.im).not.toHaveProperty('sig')
  expect(channel.identity.im).not.toHaveProperty('sdkAppId')
  const next = workstation('tencent', '', identity, '', api)
  expect(next.identity.im?.grant_id).not.toBe(channel.identity.im?.grant_id)
})

it('uses only the authorized C2C subscription, including files, list and receipt frames', async () => {
  const im = credentials()
  const channel = workstation('tencent', '', { ...address, im }, '', api)
  const sink = hooks()
  const sub = channel.subscribe(sink)
  expect(sdk.login).toHaveBeenCalledWith({ userID: im.self, userSig: im.sig })
  await expect(sub.send(im.human, 'early')).rejects.toThrow()
  events.get('ready')!()
  await Promise.resolve()
  expect(sink.profile).toHaveBeenCalledWith({ nickname: 'owner' })
  await expect(sub.send('other', 'unknown')).rejects.toThrow()
  const receipt = JSON.stringify(frame(pc, phone, 'receipt', 'ok', 'corr'))
  await sub.send(im.human, receipt)
  expect(sdk.createCustomMessage).toHaveBeenCalledWith({
    to: im.human,
    conversationType: 'C2C',
    payload: { data: receipt, description: '', extension: '' }
  })
  const input = frame(phone, pc, 'input', 'file')
  const attachment = { kind: 'file' as const, name: 'file.txt', size: 2 }
  const file = {
    frame: { ...frame(pc, phone, 'result', 'file'), kind: 'attachment' as const },
    attachment,
    data: Buffer.from('ok')
  }
  await sub.sendFile!(file)
  expect(JSON.parse(sdk.createFileMessage.mock.calls[0][0].cloudCustomData)).toEqual({
    namespace: 'multi-ai-code',
    version: 2,
    origin: 'machine',
    attachment,
    studio: file.frame
  })
  const msg = {
    type: 'custom',
    flow: 'in',
    from: im.human,
    to: im.self,
    conversationType: 'C2C',
    payload: { data: JSON.stringify(frame(phone, { ...pc, session: 'catalog' }, 'list', 'list')) }
  }
  const media = {
    ...msg,
    type: 'file',
    payload: { fileName: attachment.name, fileSize: 2, fileUrl: 'https://a.myqcloud.com/example' },
    cloudCustomData: JSON.stringify({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'human',
      studio: input,
      attachment
    })
  }
  sink.receive.mockRejectedValueOnce(Error('storage busy'))
  events.get('message')!({
    data: [
      null,
      { ...msg, flow: 'out' },
      { ...msg, from: 'stranger' },
      { ...msg, to: 'other' },
      { ...msg, conversationType: 'GROUP' },
      { ...media, from: 'peer' },
      { ...media, payload: { ...media.payload, fileSize: 3 } },
      msg,
      media
    ]
  })
  expect(sink.receive).toHaveBeenCalledTimes(2)
  expect(sink.receive).toHaveBeenLastCalledWith(
    'phone',
    JSON.stringify(input),
    expect.objectContaining({ load: expect.any(Function) })
  )
  expect(() => storageUrl('https://a.myqcloud.com.invalid/test')).toThrow()
  events.get('offline')!()
  await expect(sub.send('phone', 'late')).rejects.toThrow()
  sub.close()
  events.get('message')!({ data: [msg] })
  expect(sink.receive).toHaveBeenCalledTimes(2)
  expect(api).not.toHaveBeenCalled()
})
