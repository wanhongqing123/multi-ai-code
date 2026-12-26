import { File as NodeFile } from 'node:buffer'
import { withStoragePut } from './tencentUpload'
import { incomingFile } from './tencentFiles'
import { tencentSdk } from './tencent'
import type { TencentGrant } from './auth'
import type { Json } from './codex'
import type { WorkstationEvents, WorkstationSubscription } from './workstation'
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
export function connectTencent(
  im: TencentGrant,
  root: string,
  hooks: WorkstationEvents
): WorkstationSubscription {
  if (im.expires <= Date.now() || im.transport !== 'tencent' || im.sig === 'mock-only') throw Error('未授权')
  const sdk = tencentSdk()
  const chat = sdk.create({ SDKAppID: im.sdkAppId })
  // Never print message payloads or authorization material to Electron logs.
  chat.setLogLevel?.(4)
  let closed = false,
    ready = false
  let profileRequest = 0
  async function refreshOwner() {
    if (closed || !ready) return
    const request = ++profileRequest
    try {
      const result = await chat.getUserProfile({ userIDList: [im.human] })
      const profile = ownerProfile(result.data, im.human)
      if (profile && !closed && ready && profileRequest === request && im.expires > Date.now()) {
        hooks.profile(profile)
      }
    } catch {
      // Missing profile support or a transient lookup failure must not break chat.
    }
  }
  function update(value: boolean) {
    if (!closed) {
      ready = value && im.expires > Date.now()
      hooks.online(ready)
      if (ready) void refreshOwner()
    }
  }
  chat.on(sdk.EVENT.SDK_READY, () => update(true))
  chat.on(sdk.EVENT.FRIEND_LIST_UPDATED, () => void refreshOwner())
  chat.on(sdk.EVENT.SDK_NOT_READY, () => update(false))
  chat.on(sdk.EVENT.KICKED_OUT, () => {
    if (!closed) hooks.expired()
  })
  // C2C push has no per-item server defer. Isolate each callback, without
  // reporting storage success or switching providers when the inbox rejects it.
  async function receive(msg: Json) {
    if (msg.from !== im.human && !Object.values(im.peers).includes(msg.from)) return
    if (msg.type === sdk.TYPES.MSG_CUSTOM && typeof msg.payload?.data === 'string')
      return hooks.receive(msg.from, msg.payload.data)
    if (msg.type === sdk.TYPES.MSG_FILE && msg.from === im.human) {
      const file = incomingFile(msg.cloudCustomData, msg.payload, root)
      if (file) return hooks.receive(msg.from, file.wire, file)
    }
  }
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
      void receive(msg).catch(() => {})
    }
  })
  const close = () => {
    if (closed) return
    closed = true
    void chat.destroy().catch(() => {})
  }
  // Return the subscription immediately so logout also cancels a pending login.
  void chat.login({ userID: im.self, userSig: im.sig }).catch(() => {
    if (closed) return
    close()
    hooks.expired()
  })
  return {
    close,
    async sendFile({ frame, attachment, data }) {
      const name = attachment.name
      const metadata = JSON.stringify({
        namespace: 'multi-ai-code',
        version: 2,
        origin: 'machine',
        attachment,
        studio: frame
      })
      if (Buffer.byteLength(metadata) > 1000) throw Error('附件信息过长')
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
      if (user !== im.human && !Object.values(im.peers).includes(user)) throw Error('目标未授权')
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
