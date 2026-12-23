import type { Identity } from './auth'
import type { Json } from './codex'
import type { Transport } from './protocol'

// Keep the Tencent device identity in the main process. No raw IM signing
// material is exposed to the UI, model, child process or persisted transcript.
export async function connectIm(
  self: Identity,
  onPacket: (from: string, data: string) => void,
  onStatus: (ready: boolean) => void
): Promise<Transport> {
  const im = self.im
  if (!im) throw Error('未授权')
  const sdk = (await import('@tencentcloud/lite-chat')).default
  const chat = sdk.create({ SDKAppID: im.sdkAppId })
  let closed = false,
    ready = false
  function update(value: boolean) {
    if (!closed) {
      ready = value
      onStatus(value)
    }
  }
  chat.on(sdk.EVENT.SDK_READY, () => update(true))
  chat.on(sdk.EVENT.SDK_NOT_READY, () => update(false))
  chat.on(sdk.EVENT.KICKED_OUT, () => update(false))
  chat.on(sdk.EVENT.MESSAGE_RECEIVED, (e: Json) => {
    if (closed || !ready || !Array.isArray(e.data)) return
    for (const msg of e.data) {
      if (
        msg?.conversationType === 'C2C' &&
        msg.type === sdk.TYPES.MSG_CUSTOM &&
        msg.flow === 'in' &&
        msg.to === im.self &&
        typeof msg.from === 'string' &&
        typeof msg.payload?.data === 'string'
      )
        onPacket(msg.from, msg.payload.data)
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
    async send(user, data) {
      if (!ready || closed || im.expires <= Date.now()) throw Error('设备未连接')
      const message = chat.createCustomMessage({
        to: user,
        conversationType: sdk.TYPES.CONV_C2C,
        payload: { data, description: '', extension: '' }
      })
      await chat.sendMessage(message)
    }
  }
}
