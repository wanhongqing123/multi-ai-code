import { File as NodeFile } from 'node:buffer'
import { withStoragePut } from './tencentUpload'
import type { NativeFile } from './phoneFiles'
import { tencentSdk, type ChatSdk } from './tencent'
import type { Identity } from './auth'
import type { Json } from './codex'
import type { Transport } from './protocol'
import type { OwnerProfile } from './types'

// Studio logs into IM as a device. getMyProfile would return the wrong face.
// Only forward the owner's presentation fields, not the full SDK profile.
function ownerProfile(data: unknown, human: string): OwnerProfile | undefined {
  if (!Array.isArray(data)) return
  const row = data.find((p) => p?.userID === human)
  if (!row) return
  const nickname = typeof row.nick === 'string' ? row.nick.trim() || undefined : undefined
  let avatar: string | undefined
  if (typeof row.avatar === 'string' && URL.canParse(row.avatar)) {
    const url = new URL(row.avatar)
    if (url.protocol === 'https:' && !url.username && !url.password) avatar = url.href
  }
  return { nickname, avatar }
}

// Keep the Tencent device identity in the main process. No raw IM signing
// material is exposed to the UI, model, child process or persisted transcript.
export async function connectIm(
  self: Identity,
  onPacket: (from: string, data: string) => void,
  onStatus: (ready: boolean) => void,
  onOwner?: (profile: OwnerProfile) => void,
  testSdk?: ChatSdk,
  onFile?: (sender: string, metadata: string, file: NativeFile) => void
): Promise<Transport> {
  const im = self.im
  if (!im || im.expires <= Date.now()) throw Error('未授权')
  // Never log a local test identity into Tencent or pass a real grant to a test transport.
  const sdk = im.mock ? testSdk : tencentSdk()
  if (!sdk) throw Error('未配置隔离测试通道')
  const chat = sdk.create({ SDKAppID: im.sdkAppId })
  // Never print message payloads or authorization material to Electron logs.
  chat.setLogLevel?.(4)
  let closed = false,
    ready = false
  let profileRequest = 0
  async function refreshOwner() {
    if (!onOwner || closed || !ready || !im) return
    const request = ++profileRequest
    try {
      const result = await chat.getUserProfile({ userIDList: [im.human] })
      const profile = ownerProfile(result.data, im.human)
      if (profile && !closed && ready && profileRequest === request && im.expires > Date.now()) {
        onOwner(profile)
      }
    } catch {
      // Missing profile support or a transient lookup failure must not break chat.
    }
  }
  function update(value: boolean) {
    if (!closed) {
      ready = value && im!.expires > Date.now()
      onStatus(ready)
      if (ready) void refreshOwner()
    }
  }
  chat.on(sdk.EVENT.SDK_READY, () => update(true))
  if (onOwner) chat.on(sdk.EVENT.FRIEND_LIST_UPDATED, () => void refreshOwner())
  chat.on(sdk.EVENT.SDK_NOT_READY, () => update(false))
  chat.on(sdk.EVENT.KICKED_OUT, () => update(false))
  chat.on(sdk.EVENT.MESSAGE_RECEIVED, (e: Json) => {
    if (closed || !ready || im.expires <= Date.now() || !Array.isArray(e.data)) return
    for (const msg of e.data) {
      if (
        msg?.conversationType !== sdk.TYPES.CONV_C2C ||
        msg.flow !== 'in' ||
        msg.to !== im.self ||
        typeof msg.from !== 'string'
      )
        continue
      if (msg.type === sdk.TYPES.MSG_CUSTOM && typeof msg.payload?.data === 'string')
        onPacket(msg.from, msg.payload.data)
      else if (
        msg.type === sdk.TYPES.MSG_FILE &&
        msg.type &&
        msg.from === im.human &&
        typeof msg.cloudCustomData === 'string'
      )
        onFile?.(msg.from, msg.cloudCustomData, msg.payload)
    }
  })
  const close = () => {
    if (closed) return
    closed = true
    void chat.destroy().catch(() => {})
  }
  try {
    await chat.login({ userID: im.self, userSig: im.sig })
  } catch {
    close()
    throw Error('MaiChat 通信连接失败')
  }
  return {
    close,
    async sendFile(metadata, name, data) {
      if (!ready || closed || im.expires <= Date.now()) throw Error('手机未连接')
      try {
        const message = chat.createFileMessage({
          to: im.human,
          conversationType: sdk.TYPES.CONV_C2C,
          cloudCustomData: metadata,
          payload: { file: new NodeFile([new Uint8Array(data)], name) }
        })
        await withStoragePut(() =>
          chat.sendMessage(message, {
            messageControlInfo: { excludedFromUnreadCount: true, excludedFromLastMessage: true },
            offlinePushInfo: { disablePush: true }
          })
        )
      } catch {
        throw Error('附件未确认送达，请检查连接')
      }
    },
    async send(user, data) {
      if (!ready || closed || im.expires <= Date.now()) throw Error('设备未连接')
      const message = chat.createCustomMessage({
        to: user,
        conversationType: sdk.TYPES.CONV_C2C,
        payload: { data, description: '', extension: '' }
      })
      // StudioInbox owns the unread state and thread previews. The ordinary
      // MaiChat conversation must not count control frames as chat messages.
      await chat.sendMessage(message, {
        messageControlInfo: { excludedFromUnreadCount: true, excludedFromLastMessage: true },
        offlinePushInfo: { disablePush: true }
      })
    }
  }
}
