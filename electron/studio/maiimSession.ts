import { deliveryLog } from './deliveryLog'
import { randomUUID } from 'node:crypto'
import { rootCertificates } from 'node:tls'
import type { Json } from './codex'

// Events are delivered on the JS thread by the Node-API bridge. Queuing a
// native write does not acknowledge the operation or remove its outbox row.
export interface SessionBinding {
  sessionOpen(url: string, token: string, ca: string, proxy: string | null,
    event: (type: number, data: string) => void): object
  sessionSend(socket: object, data: string): boolean
  sessionClose(socket: object): void
}
export type SessionEvent = 'connected' | 'disconnected' | 'changed' | 'roster'
export type SessionOptions = { url: string; ca: string; proxy: () => Promise<string | null> }
export type StudioReply = { status: number; body?: Json }
const endpoint = 'wss://ichat.life/api/v1/session-sync/ws'

// Match Electron's selected route, including system proxy exclusions. Never
// silently choose DIRECT if the configured first hop cannot be represented.
export function connectProxy(routes: string) {
  const route = routes.split(';')[0].trim()
  if (route === 'DIRECT') return null
  const parts = /^PROXY ([a-z0-9._-]+|\[[a-f0-9:]+\]):(\d{1,5})$/i.exec(route)
  if (!parts || Number(parts[2]) < 1 || Number(parts[2]) > 65535) throw Error('工作站代理配置不支持')
  return 'http://' + parts[1] + ':' + parts[2]
}

export function sessionOptions(origin: string, resolveProxy: (url: string) => Promise<string>): SessionOptions | null {
  if (origin === 'https://ichat.life/api') {
    return {
      url: endpoint,
      ca: rootCertificates.join('\n'),
      proxy: async () => connectProxy(await resolveProxy(endpoint))
    }
  }
  // Local QR fixtures have no production identity. Both ends must be
  // loopback before accepting a fixture CA or using the old HTTP simulator.
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(origin)) throw Error('工作站地址无效')
  const url = process.env.MAISTUDIO_SESSION_URL
  if (!url) return null
  const ca = process.env.MAISTUDIO_SESSION_CA_PEM
  const proxy = process.env.MAISTUDIO_SESSION_PROXY
  if (!/^wss:\/\/localhost:\d{1,5}\/api\/v1\/session-sync\/ws$/.test(url) || !ca ||
      (proxy && !/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(proxy)))
    throw Error('工作站回环配置无效')
  return { url, ca, proxy: async () => proxy || null }
}

type Pending = { timer: NodeJS.Timeout; finish: (result: StudioReply) => void }
const failed = { status: 0 }

export class MaiImSession {
  private socket?: object
  private generation = 0
  private online = false
  private closed = false
  private retry?: NodeJS.Timeout
  private readonly pending = new Map<string, Pending>()

  constructor(
    private binding: SessionBinding,
    private settings: SessionOptions,
    private token: string,
    private notify: (event: SessionEvent) => void
  ) {}

  async start() {
    if (this.closed || this.socket) return
    const generation = ++this.generation
    try {
      const proxy = await this.settings.proxy()
      if (generation !== this.generation) return
      this.socket = this.binding.sessionOpen(this.settings.url, this.token, this.settings.ca, proxy, (type, data) => {
        if (this.generation === generation) this.event(type, data)
      })
    } catch {
      // A proxy lookup or setup failure does not invalidate a login.
      if (generation === this.generation) {
        deliveryLog('setup_failed', { retry_ms: 2000 })
        this.reopen()
      }
    }
  }

  private event(type: number, data: string) {
    if (type === 5) {
      deliveryLog('socket_overflow', { depth: this.pending.size, retry_ms: 2000 })
      return this.reopen()
    }
    if (type === 1) {
      deliveryLog('socket_open')
      this.online = true
      this.notify('connected')
    } else if (type === 2 || type === 4) {
      // SDK workers reconnect automatically. No application requests are
      // replayed here: the durable mailbox owns the original frame IDs.
      deliveryLog(type === 4 ? 'socket_error' : 'socket_closed', { depth: this.pending.size })
      this.disconnect()
    } else if (type === 3 && this.online) {
      let msg
      try { msg = JSON.parse(data) } catch { return deliveryLog('invalid_response') }
      if (msg?.type === 'studio.changed') return this.notify(msg.roster === true ? 'roster' : 'changed')
      if (msg?.type !== 'response' || typeof msg.id !== 'string') return
      const entry = this.pending.get(msg.id)
      if (!entry) return deliveryLog('late_response', { request: msg.id })
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      entry.finish(Number.isInteger(msg.status) && msg.status >= 100 && msg.status <= 599
        ? { status: msg.status, body: msg.body } : failed)
    }
  }

  post(path: string, body: Json): Promise<StudioReply> {
    if (!this.online || !this.socket || this.pending.size >= 64) {
      deliveryLog(this.online && this.socket ? 'socket_busy' : 'socket_offline',
        { op: path, packet: body.frame, depth: this.pending.size })
      return Promise.resolve(failed)
    }
    const id = randomUUID()
    const data = JSON.stringify({ op: 'studio.' + path, id, body })
    if (Buffer.byteLength(data) > 34 * 1024) return Promise.resolve({ status: 413 })
    // Correlate a particular attempt even when retries share a frame ID.
    const trace = { request: id, op: path, packet: body.frame, depth: this.pending.size }
    if (path !== 'poll' && path !== 'roster') deliveryLog('request', trace)
    const socket = this.socket
    return new Promise(resolve => {
      // A lost response must release the SDK ticket. Reopen a stalled
      // channel so an idle workstation cannot miss all subsequent pushes.
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        deliveryLog('timeout', { ...trace, ms: path === 'detail-reply' ? 6000 : 15000 })
        // Detail lookups have their own shorter deadline and must not
        // interrupt active deliveries or unrelated acknowledgements.
        if (path === 'detail-reply') {
          this.pending.delete(id)
          resolve(failed)
        } else this.reopen()
      }, path === 'detail-reply' ? 6000 : 15000)
      // Join the server's per-attempt tag even on a disconnect before
      // completion. Suppress successful empty polls and roster refreshes.
      this.pending.set(id, { timer, finish: result => {
        if (!result.status || result.status >= 400 || (path !== 'poll' && path !== 'roster'))
          deliveryLog(result.status ? 'response' : 'unconfirmed', { ...trace, status: result.status })
        resolve(result)
      } })
      try {
        if (this.binding.sessionSend(socket, data)) return
      } catch { /* fail only this request */ }
      deliveryLog('write_failed', trace)
      clearTimeout(timer)
      this.pending.delete(id)
      resolve(failed)
    })
  }

  private disconnect() {
    const wasOnline = this.online
    this.online = false
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.finish(failed)
    }
    this.pending.clear()
    if (wasOnline && !this.closed) this.notify('disconnected')
  }

  private reset() {
    this.generation++
    clearTimeout(this.retry)
    this.disconnect()
    if (this.socket) this.binding.sessionClose(this.socket)
    this.socket = undefined
  }

  private reopen() {
    this.reset()
    if (!this.closed) this.retry = setTimeout(() => void this.start(), 2000)
  }

  close() {
    this.closed = true
    this.reset()
  }
}
