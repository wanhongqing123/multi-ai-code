import { deliveryLog } from './deliveryLog'
// MaiIM owns delivery IDs. The original session frame ID is stable across
// retries and is also the key used by the local, persistent Studio mailbox.
import { validMedia } from '../remote-im/attachment'
import { validId, validPeers, type MaiGrant } from './auth'
import type { Json } from './codex'
import { openMaiIM, type Request, type SessionRoute } from './maiimNative'
import type { SessionEvent } from './maiimSession'
import { incomingMedia, type OutgoingFile } from './phoneFiles'
import { conversationFor, DeliveryRejected, type Packet } from './protocol'
import type { WorkstationEvents as Hooks, WorkstationSubscription } from './workstation'
import type { OwnerProfile } from './types'

function profile(value: Json): OwnerProfile {
  const nickname = typeof value.nickname === 'string' ? value.nickname.trim() || undefined : undefined
  if (typeof value.avatar === 'string' && URL.canParse(value.avatar)) {
    const url = new URL(value.avatar)
    if (url.protocol === 'https:' && !url.username && !url.password) return { nickname, avatar: url.href }
  }
  return { nickname }
}

// Public IDs always identify the original message. Delivery IDs are
// retained only in the native envelope for acknowledgements and downloads.
export type MaiMessage = {
  ID: string
  from: string
  flow: 'in' | 'out'
  to: string
  conversationType: 'C2C'
  payload: { text: string } | { data: string } | { file: OutgoingFile }
  message: Json
}
export type ReceivedMessage = Omit<MaiMessage, 'payload' | 'flow'> & {
  flow: 'in'
  payload: { data: string } | { fileName: string; fileSize: number }
}
type Listener = (event: { name: 'messageReceived'; data: ReceivedMessage[] }) => void | Promise<void>

// Match the message creation, Promise-based send and on/off surface used by
// the desktop. The shared C++ SDK owns validation, routing and transfer steps.
// Each notification keeps the array interface but settles one delivery only.
export class MaiIMClient {
  private readonly sdk: ReturnType<typeof openMaiIM>
  private readonly listeners = new Set<Listener>()
  private timer?: NodeJS.Timeout
  private retryTimer?: NodeJS.Timeout
  private ready = false
  private draining = false
  private wake = false
  private generation = 0
  private started = false
  private closed = false
  private online = false
  private failures = 0
  private refreshAt = 0
  private canDefer = false

  constructor(
    origin: string,
    private readonly device: string,
    private readonly im: MaiGrant,
    private readonly hooks: Omit<Hooks, 'receive'>,
    request: Request = fetch
  ) {
    this.sdk = openMaiIM(origin, device, im, request, () => this.expire(), event => this.sessionEvent(event),
      hooks.readCommand)
  }

  on(name: 'messageReceived', listener: Listener) {
    if (name === 'messageReceived') this.listeners.add(listener)
  }
  off(name: 'messageReceived', listener: Listener) {
    if (name === 'messageReceived') this.listeners.delete(listener)
  }

  createTextMessage(options: {
    ID: string
    sessionRoute: SessionRoute
    payload: { text: string }
  }): MaiMessage {
    const { ID, sessionRoute, payload } = options
    const message = this.sdk.createText(sessionRoute, ID, payload.text)
    // The native transport has already selected the room. Only attach the
    // application header to that bound frame; never replace its addresses.
    message.frame.conversation = conversationFor(message.frame as Packet)
    return {
      ID,
      from: this.im.self,
      flow: 'out',
      to: this.im.peers[sessionRoute.to.device],
      conversationType: 'C2C',
      payload,
      message
    }
  }
  createCustomMessage(options: {
    to: string
    conversationType: 'C2C'
    payload: { data: string }
  }): MaiMessage {
    const frame = JSON.parse(options.payload.data)
    const target = frame.to.device === 'owner' ? this.im.human : this.im.peers[frame.to.device]
    if (options.to !== target) throw new DeliveryRejected('目标设备已失效')
    return { ...options, ID: frame.id, from: this.im.self, flow: 'out', message: this.sdk.create(frame) }
  }
  createFileMessage(options: {
    to: string
    conversationType: 'C2C'
    payload: { file: OutgoingFile }
  }): MaiMessage {
    const { frame, attachment, data } = options.payload.file
    if (
      options.to !== this.im.human ||
      frame.to.device !== 'owner' ||
      !validMedia(attachment) ||
      attachment.size !== data.length
    )
      throw Error('附件无效')
    return {
      ...options,
      ID: frame.id,
      from: this.im.self,
      flow: 'out',
      message: this.sdk.create(frame, attachment)
    }
  }
  async sendMessage(message: MaiMessage) {
    const bytes = 'file' in message.payload ? message.payload.file.data : undefined
    const { result } = await this.sdk.run({ op: 'send', message: message.message }, bytes)
    // Relay acceptance does not imply model completion or recipient receipt.
    return { code: 0, data: { message, id: result.id } }
  }

  async downloadFile(item: ReceivedMessage) {
    const { received } = await this.sdk.run({ op: 'download', message: item.message })
    if (!received) throw Error('下载未完成')
    return received
  }
  private async updateRoster(generation: number) {
    // Mark the start, not completion: a concurrent roster wake must survive.
    this.refreshAt = Date.now() + 30000
    const { result } = await this.sdk.run({ op: 'roster' })
    if (this.closed || generation !== this.generation) return
    if (
      result.expires !== this.im.expires ||
      !validPeers(result.peers, this.device, this.im.self, this.im.human)
    ) {
      deliveryLog('roster_invalid')
      throw Error('设备名录无效')
    }
    this.canDefer = Number.isInteger(result.delivery_version) && result.delivery_version >= 2
    // Apply the same directory snapshot before the mailbox discovers new peers.
    this.im.grants = result.grants
    this.hooks.roster(result.peers)
    this.hooks.profile(profile(result))
  }
  start() {
    if (this.started || this.closed) return
    this.started = true
    this.hooks.profile(profile(this.im))
    if (this.sdk.session) void this.sdk.session.start()
    else this.sessionEvent('connected')
  }
  destroy() {
    if (this.closed) return
    this.closed = true
    this.generation++
    clearTimeout(this.timer)
    clearTimeout(this.retryTimer)
    this.listeners.clear()
    this.sdk.close()
  }
  private expire() {
    if (this.closed) return
    this.destroy()
    this.hooks.expired()
  }

  // Notify in page order, but let each local commit finish independently.
  // Never convert a failed ACK into a defer: the server may already have it.
  private async receiveOne(message: Json, listeners: Listener[]) {
    const id = message.id
    const trace = { packet: message.frame, receipt: id }
    deliveryLog('inbound', trace)
    const item: ReceivedMessage = {
      ID: message.frame.id,
      from: message.sender,
      to: this.im.self,
      flow: 'in',
      conversationType: 'C2C',
      payload: message.attachment
        ? { fileName: message.attachment.name, fileSize: message.attachment.size }
        : { data: JSON.stringify(message.frame) },
      message
    }
    try {
      for (const listener of listeners) {
        if (this.closed || !this.listeners.has(listener)) return false
        await listener({ name: 'messageReceived', data: [item] })
      }
    } catch {
      deliveryLog('listener_failed', { ...trace, retry_ms: this.canDefer ? 3000 : undefined })
      // Older services retain the delivery when no ACK arrives. The shared
      // SDK drives pagination and retry visibility on capable services.
      if (!this.closed && this.canDefer) await this.sdk.run({ op: 'defer', ids: [id], delay_ms: 3000 })
      return false
    }
    if (this.closed || listeners.some((listener) => !this.listeners.has(listener))) return false
    await this.sdk.run({ op: 'ack', ids: [id] })
    deliveryLog('acknowledged', trace)
    return true
  }

  private sessionEvent(event: SessionEvent) {
    if (this.closed) return
    if (event === 'roster') this.refreshAt = 0
    if (event === 'connected' || event === 'disconnected') {
      this.generation++
      this.ready = event === 'connected'
      this.refreshAt = 0
      this.failures = 0
      clearTimeout(this.timer)
      clearTimeout(this.retryTimer)
      this.timer = this.retryTimer = undefined
      if (!this.ready) {
        if (this.online) this.hooks.online(false)
        this.online = false
        this.wake = false
        return
      }
    }
    this.requestDrain()
  }

  // Latch changes that arrive during poll, roster refresh or local delivery.
  // A reconnect starts with a fresh roster and drain even without a push.
  private requestDrain() {
    if (this.closed || !this.ready) return
    this.wake = true
    if (this.draining || this.timer) return
    void this.poll()
  }

  private later(delay: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.requestDrain()
    }, delay)
  }

  private async poll() {
    if (Date.now() >= this.im.expires) return this.expire()
    const generation = this.generation
    this.draining = true
    this.wake = false
    try {
      const { result } = await this.sdk.run({ op: 'poll' })
      if (this.closed || generation !== this.generation) return
      const { messages, more, needs_roster } = result
      if (Date.now() >= this.refreshAt || needs_roster) await this.updateRoster(generation)
      if (this.closed || generation !== this.generation) return
      if (!this.online) {
        this.online = true
        this.hooks.online(true)
      }
      let delivered = false
      let retry = !!needs_roster
      if (messages.length && this.listeners.size) {
        const listeners = [...this.listeners]
        const results = await Promise.allSettled(
          messages.map((message: Json) => this.receiveOne(message, listeners))
        )
        if (this.closed || generation !== this.generation) return
        delivered = results.some(r => r.status === 'fulfilled' && r.value)
        retry ||= results.some(r => r.status === 'rejected' || !r.value)
      }
      this.failures = 0
      if (more && (result.delivery_version >= 2 || delivered)) this.wake = true
      if (this.sdk.session) {
        // A deferred item becoming visible, or a dropped ACK, need not
        // produce a new push. Keep a retry separate from immediate pagination.
        if (retry || (more && !this.wake)) {
          clearTimeout(this.retryTimer)
          this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined
            this.requestDrain()
          }, this.canDefer ? 3100 : 2000)
        }
      } else if (!this.wake) this.later(2000) // loopback HTTP fixture only
    } catch {
      if (this.closed || generation !== this.generation) return
      if (this.online) this.hooks.online(false)
      this.online = false
      this.refreshAt = 0
      const delay = Math.min(30000, 1000 * 2 ** Math.min(++this.failures, 5))
      deliveryLog('poll_retry', { count: this.failures, retry_ms: delay })
      this.later(delay)
    } finally {
      this.draining = false
      if (this.wake) this.requestDrain()
    }
  }
}

// Adapt the shared SDK to existing mailbox operations. Business receipts,
// approvals, history and deduplication keep their existing implementations.
export function connectMaiIm(
  origin: string,
  device: string,
  im: MaiGrant,
  root: string,
  hooks: Hooks,
  request: Request = fetch
): WorkstationSubscription {
  const client = new MaiIMClient(origin, device, im, hooks, request)
  const receive: Listener = async ({ data }) => {
    for (const item of data) {
      const { from, payload, message } = item
      if ('data' in payload) await hooks.receive(from, payload.data)
      else if (from === im.human && validMedia(message.attachment) && validId(message.file_id)) {
        const wire = JSON.stringify(message.frame)
        // The mailbox checks destination and duplicate IDs before loading.
        const file = incomingMedia(wire, message.attachment, root, () => client.downloadFile(item))
        await hooks.receive(from, wire, file)
      } else throw Error('附件投递无效')
    }
  }
  client.on('messageReceived', receive)
  client.start()
  return {
    close() {
      client.off('messageReceived', receive)
      client.destroy()
    },
    async send(to, data) {
      await client.sendMessage(client.createCustomMessage({ to, conversationType: 'C2C', payload: { data } }))
    },
    async sendText(packet, epoch) {
      await client.sendMessage(
        client.createTextMessage({
          ID: packet.id,
          sessionRoute: { to: { ...packet.to, epoch }, source_session: packet.from.session },
          payload: { text: packet.text }
        })
      )
    },
    async sendFile(file) {
      await client.sendMessage(
        client.createFileMessage({ to: im.human, conversationType: 'C2C', payload: { file } })
      )
    }
  }
}
