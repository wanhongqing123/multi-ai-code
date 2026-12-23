import { outgoingFile, type IncomingFile } from './phoneFiles'
import type { Picked } from './types'
import { randomUUID } from 'node:crypto'
import type { Identity } from './auth'
import type { Contact, Thread, Item } from './types'
import {
  same,
  phone,
  parse,
  contactAddress,
  frame,
  encode,
  type Address,
  type Packet,
  type Transport
} from './protocol'

export interface Mail {
  // Delivery IDs include the verified sender. Deduplication survives restarts.
  seen: Record<string, Packet>
  outgoing: Record<string, Packet>
  pending: Packet[]
}
export function mail(): Mail {
  return { seen: {}, outgoing: {}, pending: [] }
}
export function key(p: Packet) {
  return JSON.stringify([p.from.device, p.from.session, p.id])
}

export class Mailbox {
  private remote = new Map<string, Map<string, Contact>>()
  private requests = new Map<string, { id: string; entries: Map<string, Contact> }>()
  private sending = false
  private transport?: Transport
  private online = false
  private closed = false
  private retry?: NodeJS.Timeout
  constructor(
    private self: Identity,
    private state: Mail,
    private threads: Thread[],
    private persist: () => void,
    private dispatch: (p: Packet, file?: Picked) => void,
    private notify: () => void,
    private track: (t: Thread, item: Item) => void
  ) {}
  get connected() {
    return this.online && !this.closed && !!this.transport
  }
  attach(t: Transport) {
    if (this.closed) {
      t.close()
      return
    }
    this.transport = t
    if (this.online) this.onlineChanged(true)
  }
  onlineChanged(online: boolean) {
    if (this.closed) return
    this.online = online
    if (this.connected) {
      for (const other of Object.keys(this.self.im?.peers ?? {})) {
        this.refresh(other)
      }
      // The phone may request a list immediately after QR approval while
      // Codex is still signing in. Invite a fresh request when IM comes online.
      if (this.self.im) {
        // This hint is replaceable. A failed hint must never block the durable outbox.
        const hint = frame(this.addr('catalog'), phone, 'changed', 'sessions')
        void this.transport!.send(this.self.im.human, encode(hint)).catch(() => {})
      }
      void this.flush()
    }
    this.notify()
  }
  // Catalog data is reconstructed, not replayed as authority after relogin.
  private refresh(device: string) {
    const p = frame(this.addr('catalog'), { device, session: 'catalog' }, 'list', 'sessions')
    this.requests.set(device, { id: p.id, entries: new Map() })
    this.deliver(p)
  }
  catalogChanged() {
    if (!this.connected) return
    for (const device of Object.keys(this.self.im!.peers))
      this.deliver(frame(this.addr('catalog'), { device, session: 'catalog' }, 'changed', 'sessions'))
    this.deliver(frame(this.addr('catalog'), phone, 'changed', 'sessions'))
  }
  progress(input: Packet | undefined, event: object) {
    if (!input || !same(input.from, phone) || !this.connected) return
    // Private progress is only for the phone that submitted this exact job.
    // Never forward raw command output, approval secrets or arbitrary tool JSON.
    const p = frame(input.to, phone, 'progress', JSON.stringify(event), input.id)
    void this.transport!.send(this.self.im!.human, encode(p)).catch(() => {})
  }
  close() {
    this.closed = true
    clearTimeout(this.retry)
    this.transport?.close()
  }
  addr(session: string) {
    return { device: this.self.device, session }
  }
  contacts(): Contact[] {
    return [
      ...this.threads.map((t) => ({ id: t.id, device: this.self.device, name: t.name })),
      ...Array.from(this.remote.values()).flatMap((entries) => [...entries.values()])
    ]
  }
  async send(source: Thread, target: Address, text: string) {
    if (
      this.closed ||
      same(this.addr(source.id), target) ||
      !this.contacts().some((c) => same(contactAddress(c), target))
    )
      throw Error('目标会话不可用')
    const p = frame(this.addr(source.id), target, 'input', text)
    encode(p)
    this.state.outgoing[p.id] = p
    // Store endpoint IDs separately from mutable, localized display names.
    const outgoing: Item = {
      id: p.id,
      source: 'peer',
      timestamp: Date.now(),
      link: { ...target, direction: 'out', packetId: p.id },
      kind: 'peer',
      title: '发往 ' + this.label(target),
      text,
      status: '排队中'
    }
    source.items.push(outgoing)
    this.track(source, outgoing)
    this.deliver(p)
    return { messageId: p.id, status: 'queued' }
  }
  label(a: Address) {
    if (same(a, phone)) return 'MaiChat'
    return this.contacts().find((c) => same(contactAddress(c), a))?.name ?? a.session
  }
  async share(source: Thread, path: string, replyTo?: string) {
    if (!this.connected || !this.transport?.sendFile) throw Error('请先连接 MaiChat')
    const file = await outgoingFile(this.addr(source.id), path, replyTo)
    if (!this.connected) throw Error('手机连接已断开')
    await this.transport.sendFile(file.metadata, file.name, file.data)
    if (this.closed) return
    const item: Item = {
      id: file.id,
      kind: 'peer',
      source: 'local',
      title: '发往 MaiChat',
      text: file.name,
      status: '已发送',
      timestamp: Date.now(),
      link: { ...phone, direction: 'out', packetId: file.id, replyTo }
    }
    source.items.push(item)
    this.track(source, item)
    this.persist()
  }
  // Queue downloads per conversation. A second text instruction must not
  // overtake the file it refers to. Catalog queries stay independent.
  private loading = new Map<string, Promise<void>>()
  receive(sender: string, wire: string, file?: IncomingFile) {
    const p = parse(wire, sender, this.self)
    if (!p || this.closed || (file && (p.kind !== 'input' || !same(p.from, phone)))) return
    if (p.kind === 'input' && (file || this.loading.has(p.to.session))) {
      const prior = this.loading.get(p.to.session) ?? Promise.resolve()
      const task = prior
        .then(async () => {
          if (this.closed || !parse(wire, sender, this.self)) return
          if (!file || this.state.seen[key(p)] || !this.threads.some((t) => t.id === p.to.session))
            return this.route(p)
          let picked: Picked
          try {
            picked = await file.load()
          } catch {
            return this.finish(p, '附件接收失败，请检查文件并重新发送', true)
          }
          if (!this.closed && parse(wire, sender, this.self)) this.route(p, picked)
        })
        .finally(() => {
          if (this.loading.get(p.to.session) === task) this.loading.delete(p.to.session)
        })
      this.loading.set(p.to.session, task)
      return task
    }
    if (p.kind === 'changed') {
      this.refresh(p.from.device)
      return
    }
    if (p.kind === 'list') {
      for (const t of this.threads) this.deliver(frame(this.addr(t.id), p.from, 'session', t.name, p.id))
      this.deliver(frame(this.addr('catalog'), p.from, 'end', 'sessions', p.id))
      return
    }
    if (p.kind === 'session' || p.kind === 'end') {
      const request = this.requests.get(p.from.device)
      if (!request || request.id !== p.replyTo) return
      if (p.kind === 'end') {
        this.remote.set(p.from.device, request.entries)
        this.requests.delete(p.from.device)
        this.notify()
        return
      }
      request.entries.set(p.from.session, {
        device: p.from.device,
        id: p.from.session,
        name: p.text.slice(0, 80)
      })
      return
    }
    this.route(p)
  }
  private route(p: Packet, file?: Picked) {
    const target = this.threads.find((t) => t.id === p.to.session)
    if (p.kind === 'input') {
      const prior = this.state.seen[key(p)]
      if (prior) {
        if (same(prior.from, p.to)) this.deliver(prior)
        return
      }
      if (!target) {
        this.finish(p, '会话不存在', true)
        return
      }
      // No await between reserving this ID and durably queuing its input.
      const receipt = frame(p.to, p.from, 'receipt', '已接收', p.id)
      this.state.seen[key(p)] = receipt
      this.dispatch(p, file)
      this.deliver(receipt)
    } else if (target && p.replyTo && Object.hasOwn(this.state.outgoing, p.replyTo)) {
      const sent = this.state.outgoing[p.replyTo]
      if (!same(sent.to, p.from) || !same(sent.from, p.to)) return
      const item = target.items.find((i) => i.id === sent.id)
      if (item) item.status = p.kind === 'receipt' ? '已接收' : p.kind === 'result' ? '已完成' : '失败'
      if (item) this.track(target, item)
      if (p.kind !== 'receipt') {
        delete this.state.outgoing[sent.id]
        // A peer's wire ID is scoped to its sender. It must not collide with
        // another peer's row or replace a local input in the same session.
        const incoming: Item = {
          kind: 'peer',
          id: randomUUID(),
          title: this.label(p.from),
          text: p.text,
          timestamp: Date.now(),
          source: 'peer',
          link: { ...p.from, direction: 'in', packetId: p.id, replyTo: p.replyTo }
        }
        target.items.push(incoming)
        this.track(target, incoming)
      }
      this.persist()
    }
  }
  finish(p: Packet, text: string, error = false) {
    if (this.closed) return
    let reply = frame(p.to, p.from, error ? 'error' : 'result', text || '任务已完成', p.id)
    try {
      encode(reply)
    } catch {
      reply = frame(p.to, p.from, 'error', '结果过长，请在原会话查看', p.id)
    }
    this.state.seen[key(p)] = reply
    this.deliver(reply)
  }
  private deliver(p: Packet) {
    if (this.closed) return
    if (p.to.device === this.self.device) {
      this.route(p)
      this.persist()
      return
    }
    this.state.pending.push(p)
    this.persist()
    void this.flush()
  }
  private async flush() {
    if (this.sending || !this.connected) return
    this.sending = true
    try {
      while (this.connected && this.state.pending.length) {
        const p = this.state.pending[0]
        const user = same(p.to, phone) ? this.self.im!.human : this.self.im!.peers[p.to.device]
        if (user) await this.transport!.send(user, encode(p))
        if (this.closed) return
        this.state.pending.shift()
        this.persist()
      }
    } catch {
      if (!this.closed) {
        clearTimeout(this.retry)
        this.retry = setTimeout(() => void this.flush(), 10000)
      }
    } finally {
      this.sending = false
    }
  }
}
