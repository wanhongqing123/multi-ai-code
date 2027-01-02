import { MessageDelivery } from './messageDelivery'
import { deliveryLog } from './deliveryLog'
import type { WorkstationSubscription } from './workstation'
import type { ConversationSnapshot } from '../conversation/MaiConversationWire'
import { commentaryFrames, longAnswerFrames, publicItemId } from './commentary'
import { InvalidAudio } from './audio'
import { outgoingFile, type IncomingFile, type OutgoingFile } from './phoneFiles'
import { generatedImageName, studioFile } from './replyFiles'
import { agentOf, type Picked } from './types'
import { randomUUID } from 'node:crypto'
import type { WorkstationIdentity as Identity } from './workstation'
import type { Contact, Thread, Item } from './types'
import {
  DeliveryRejected,
  same,
  phone,
  parse,
  contactAddress,
  frame,
  encode,
  type Address,
  type Packet
} from './protocol'

// An outbox image is a local reference, never a text packet. Keep it
// outside Packet so the text transport cannot serialize the local item ID.
type ImageDelivery = Omit<Packet, 'kind'> & { kind: 'attachment'; imageItem: string }
type Delivery = Packet | ImageDelivery

export interface Mail {
  // Delivery IDs include the verified sender. Deduplication survives restarts.
  seen: Record<string, Packet>
  outgoing: Record<string, Packet>
  // Pre-migration rows lack a route. Never submit them to a new service.
  pending: (Delivery & { via?: string; sourceGrant?: string; targetGrant?: string })[]
}
export function mail(): Mail {
  return { seen: {}, outgoing: {}, pending: [] }
}
export function key(p: Packet) {
  return JSON.stringify([p.from.device, p.from.session, p.id])
}

// The host generates job IDs with randomUUID. Only mark owner-bound copies,
// never route a device's chosen reply ID as a desktop input.
const desktopId = /^desktop-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export class Mailbox {
  private remote = new Map<string, Map<string, Contact>>()
  private requests = new Map<string, { id: string; entries: Map<string, Contact> }>()
  private deliveries = new WeakMap<Delivery, MessageDelivery>()
  private sending = false
  private transport?: WorkstationSubscription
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
    private track: (t: Thread, item: Item) => void,
    private codexHome?: string
  ) {}
  get connected() {
    // On wake the expiry timer may not have run yet. Never flush with a
    // stale token even if the native session still reports itself online.
    return this.online && !this.closed && !!this.transport && (this.self.im?.expires ?? 0) > Date.now()
  }
  private get canQueueDesktop() {
    // The outbox stores only the public grant ID. A renewed short token
    // can drain it after flush() checks the same route and grant again.
    const im = this.self.im
    return im && (im.expires > Date.now() || (im.transport === 'maiim' && !!im.grant_id))
  }
  // A token rotation replaces the subscriber, not its durable queue.
  detach() {
    this.online = false
    this.transport?.close()
    this.transport = undefined
  }
  attach(t: WorkstationSubscription) {
    if (this.closed) {
      t.close()
      return
    }
    this.transport = t
    if (this.online) this.onlineChanged(true)
  }
  onOnline?: () => void
  onlineChanged(online: boolean) {
    if (this.closed) return
    deliveryLog(online ? 'online' : 'offline', { depth: this.state.pending.length })
    this.online = online
    if (this.connected) {
      this.onOnline?.()
      for (const other of Object.keys(this.self.im?.peers ?? {})) {
        this.refresh(other)
      }
      // The phone may request a list immediately after QR approval while
      // Codex is still signing in. Invite a fresh request when IM comes online.
      if (this.self.im) {
        // This hint is replaceable. A failed hint must never block the durable outbox.
        const hint = frame(this.addr('catalog'), phone, 'changed', 'sessions')
        void this.transport!.send(this.self.im.human, encode(hint))
          .catch(() => deliveryLog('hint_failed', { packet: hint }))
      }
      void this.flush()
    }
    this.notify()
  }
  // Only the authenticated directory can add peers. Drop stale catalog replies
  // immediately, even if they arrive between removal and the next refresh.
  updatePeers(peers: Record<string, string>, grants?: Record<string, string>) {
    const im = this.self.im
    if (!im || this.closed) return
    const previous = im.peers
    // A reauthorized device may retain its IM address. Invalidate the old
    // catalog and its pending correlation ID when only the grant changes.
    const previousGrants = im.grants
    im.grants = grants
    im.peers = peers
    let changed = false
    for (const device of new Set([...Object.keys(previous), ...Object.keys(peers)])) {
      if (previous[device] === peers[device] && previousGrants?.[device] === grants?.[device]) continue
      changed = true
      this.remote.delete(device)
      this.requests.delete(device)
      if (Object.hasOwn(peers, device) && this.connected) this.refresh(device)
    }
    if (changed) this.notify()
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
  async progress(input: Packet | undefined, event: object) {
    if (!input || !same(input.from, phone) || !this.connected) return false
    // Private progress is only for the phone that submitted this exact job.
    // A pending command is a display-only snapshot, never a native callback or tool output.
    const p = frame(input.to, phone, 'progress', JSON.stringify(event), input.id)
    try {
      await this.transport!.send(this.self.im!.human, encode(p))
      return true
    } catch { return false }
  }
  // The outbox consumes public protocol values only. Native callbacks,
  // commands, arguments and output stay with their local execution owner.
  publish(input: Packet, step: ConversationSnapshot) {
    if (this.closed || input.kind !== 'input' || !same(input.from, phone) ||
        step.sessionId !== input.to.session || step.turnId !== input.id ||
        !step.seq || step.seq > 1000000 || step.active || step.role !== 'assistant' ||
        step.parts.length !== 1 || step.parts[0].id !== step.id) return
    const part = step.parts[0]
    if (part.kind === 'tool') {
      if (part.state === 'pending' || part.state === 'running') return
      const packet = frame(input.to, phone, 'progress', JSON.stringify(step), input.id)
      encode(packet) // Validate both transport budgets before committing.
      return this.enqueueRemote([packet])
    }
    if (part.kind !== 'text') return
    const packets = commentaryFrames(input, step.id, step.seq, part.text)
    if (packets.length) return this.enqueueText(packets)
    this.commentaryFailed(input.to.session, '中间回复过长，未发送到手机')
    this.persist()
  }
  // Desktop-origin patches have no input to acknowledge. Accept only a
  // single terminal edit summary, never arbitrary desktop tool activity.
  desktopFile(step: ConversationSnapshot) {
    const part = step.parts[0]
    if (this.closed || !this.canQueueDesktop || !desktopId.test(step.turnId) ||
        !step.seq || step.seq > 1000000 || step.active || step.role !== 'assistant' ||
        step.parts.length !== 1 || step.id !== part.id || part.kind !== 'tool' ||
        part.state === 'pending' || part.state === 'running' || part.tool !== 'fileChange' || !part.file) return
    const packet = frame(this.addr(step.sessionId), phone, 'progress', JSON.stringify(step), step.turnId)
    encode(packet)
    this.enqueueRemote([packet])
  }
  // The relay's acceptance completes an owner-only history write. There is
  // no inbound request or phone ACK. Each group ends with a single result.
  desktopText(session: string, replyId: string, seq: number, text: string, intermediateId?: string) {
    const im = this.self.im
    const group = 'desktop-' + replyId
    if (this.closed || !this.canQueueDesktop)
      return deliveryLog(this.closed ? 'closed' : !im ? 'no_grant' : 'expired', { group })
    const context = { to: this.addr(session), id: group }
    if (!desktopId.test(context.id)) return deliveryLog('invalid_group', { group })
    let packets: Packet[]
    if (intermediateId) {
      packets = commentaryFrames(context, publicItemId(context, intermediateId), seq, text)
    } else {
      const result = frame(context.to, phone, 'result', text, context.id)
      try {
        encode(result)
        packets = [result]
      } catch {
        packets = longAnswerFrames(context, seq, text)
      }
    }
    if (packets.length) return this.enqueueText(packets)
    deliveryLog('oversize', { group })
    this.commentaryFailed(session, '回复过长，未能同步至 MaiChat')
  }
  private commentaryFailed(session: string, text: string, packet?: Packet) {
    const thread = this.threads.find((t) => t.id === session)
    if (!thread) return deliveryLog('thread_missing', { packet })
    deliveryLog('local_warning', { packet })
    const item: Item = { id: randomUUID(), kind: 'error', source: 'system', timestamp: Date.now(), text }
    thread.items.push(item)
    this.track(thread, item)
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
  async share(source: Thread, file: OutgoingFile) {
    if (!this.connected || !this.transport?.sendFile) throw Error('请先连接 MaiChat')
    const replyTo = file.frame.replyTo
    await this.transport.sendFile(file)
    if (this.closed) return
    const item: Item = {
      id: file.frame.id,
      kind: 'peer',
      source: 'local',
      title: '发往 MaiChat',
      text: file.attachment.name,
      // Retain only the sent descriptor, never the original path or bytes.
      // Image previews have separate storage and delivery handling.
      ...(file.attachment.kind === 'file' ? { attachments: [file.attachment] } : {}),
      status: '已发送',
      timestamp: Date.now(),
      link: { ...phone, direction: 'out', packetId: file.frame.id, replyTo }
    }
    source.items.push(item)
    this.track(source, item)
    this.persist()
  }
  // Serialize downloads within a conversation, but never chain plain
  // text to an unfinished transfer. A file and its own caption remain one
  // input, accepted only after verification and persistence.
  private loading = new Map<string, Promise<void>>()
  onDecision?: (p: Packet) => void
  receive(sender: string, wire: string, file?: IncomingFile) {
    // Recheck the same envelope after queueing and downloading. The roster
    // or login can change during either wait, even for captionless inputs.
    const authorized = () => !this.closed && parse(wire, sender, this.self, file)
    const p = authorized()
    if (!p) return
    if (p.kind === 'approval_decision') {
      if (this.connected) this.onDecision?.(p)
      return
    }
    if (p.kind === 'input' && file) {
      const prior = this.loading.get(p.to.session) ?? Promise.resolve()
      const task = prior
        // The caller of the previous delivery observes its own failure. Keep
        // later independent inputs eligible after that attempt has settled.
        .catch(() => {})
        .then(async () => {
          if (!authorized()) return
          if (this.state.seen[key(p)] || !this.threads.some((t) => t.id === p.to.session))
            return this.route(p)
          // Download and disk failures are not terminal job results. Reject
          // this delivery without writing a receipt, so redelivery can load it.
          let picked: Picked
          try {
            picked = await file.load()
          } catch (e) {
            // Malformed audio will not improve on redelivery. Temporary
            // download errors still reject so the channel can defer them.
            if (!(e instanceof InvalidAudio)) throw e
            if (authorized()) this.finish(p, e.message, true)
            return
          }
          if (authorized()) this.route(p, picked)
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
      // Keep titles unchanged for older clients and never expose the model, path or account.
      for (const t of this.threads) {
        this.deliver({ ...frame(this.addr(t.id), p.from, 'session', t.name, p.id), agent: agentOf(t) })
      }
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
  private route(p: Packet, file?: Picked, batch = false) {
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
      try {
        this.dispatch(p, file)
      } catch (error) {
        // Undo the reservation if preparing or persisting the job failed.
        // Otherwise a retry could receive a receipt for a job never enqueued.
        delete this.state.seen[key(p)]
        throw error
      }
      // An inline owner decision can have already committed its terminal
      // result. Do not overwrite it with a late acceptance on the client.
      if (this.state.seen[key(p)] === receipt) this.deliver(receipt)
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
      // finishBatch commits every loopback and remote receipt together.
      if (!batch) this.persist()
    }
  }
  finish(p: Packet, text: string, error = false, seq = 1) {
    if (this.closed) return
    const packets = this.terminal(p, text, error, seq)
    if (packets.length === 1) this.deliver(packets[0])
    else this.enqueueRemote(packets)
  }
  // Store remote and same-device receipts and clear the shared active job in
  // one SQLite commit. A crash between individual replies would strand
  // later packet IDs at their original "received" receipt.
  finishBatch(replies: { packet: Packet; text: string; error: boolean; seq?: number }[]) {
    if (this.closed || !replies.length) return
    const remote: Packet[] = []
    for (const { packet, text, error, seq } of replies) {
      for (const result of this.terminal(packet, text, error, seq ?? 1)) {
        if (result.to.device === this.self.device) this.route(result, undefined, true)
        else remote.push(result)
      }
    }
    if (remote.length) this.enqueueRemote(remote)
    else this.persist()
  }
  private terminal(p: Packet, text: string, error: boolean, seq: number): Packet[] {
    let reply = frame(p.to, p.from, error ? 'error' : 'result', text || '任务已完成', p.id)
    try {
      encode(reply)
    } catch {
      // Only the phone understands multipart text. Persist the parts and
      // terminal marker atomically. Replayed inputs get only the marker.
      if (!error && p.kind === 'input' && same(p.from, phone)) {
        const parts = longAnswerFrames(p, seq, text)
        if (parts.length) {
          this.state.seen[key(p)] = parts[parts.length - 1]
          return parts
        }
      }
      reply = frame(p.to, p.from, 'error', '结果过长，请在原会话查看', p.id)
    }
    this.state.seen[key(p)] = reply
    return [reply]
  }
  private deliver(p: Packet) {
    if (this.closed) return
    if (p.to.device === this.self.device) {
      this.route(p)
      this.persist()
      return
    }
    this.enqueueRemote([p])
  }
  // Save the outbox operation and local image in the same transaction.
  // Only phone-originated jobs have a server input to attach to. A desktop
  // image is a standalone share, not a reserved desktop text paragraph.
  queueImage(thread: Thread, item: Item, replyTo?: string) {
    if (!item.generated || this.closed || !this.self.im) return
    item.generated.delivery = 'queued'
    const base = frame(this.addr(thread.id), phone, 'result', '来自 MaiStudio', replyTo)
    this.enqueueRemote([{ ...base, kind: 'attachment', imageItem: item.id }])
  }
  private imageItem(p: ImageDelivery) {
    const thread = this.threads.find(t => t.id === p.from.session)
    const item = thread?.items.find(i => i.id === p.imageItem && i.kind === 'assistant' && i.source === 'codex')
    return { thread, item }
  }
  private async sendImage(p: ImageDelivery) {
    const { thread, item } = this.imageItem(p)
    const transport = this.transport
    const name = generatedImageName(thread?.threadId, item?.generated?.name, this.codexHome)
    if (!thread || !name || !transport?.sendFile || !same(p.to, phone) || p.from.device !== this.self.device)
      throw new DeliveryRejected('图片消息不可用')
    let file: OutgoingFile
    try {
      const path = await studioFile(thread, name, this.codexHome)
      file = await outgoingFile(p.from, path, p.replyTo)
    } catch {
      // A missing or invalid local original must not stall other sessions.
      throw new DeliveryRejected('生成的图片不可用')
    }
    if (!this.connected || this.transport !== transport) throw Error('连接已变更')
    // Lost receipts and restart retries must use the exact same request ID.
    file.frame.id = p.id
    await transport.sendFile(file)
  }
  private enqueueText(packets: Packet[]) {
    const receipt = new MessageDelivery(packets[packets.length - 1].id)
    this.enqueueRemote(packets, receipt)
    return receipt
  }
  private enqueueRemote(packets: Delivery[], receipt?: MessageDelivery) {
    // Persist the entire batch alongside the local history before the
    // first send. Capture only public grant IDs, never bearer credentials.
    const im = this.self.im
    const start = this.state.pending.length
    for (const p of packets) {
      const entry = {
        ...p,
        via: im?.transport,
        sourceGrant: im?.grant_id,
        targetGrant: im?.grants?.[p.to.device]
      }
      this.state.pending.push(entry)
      if (receipt) this.deliveries.set(entry, receipt)
    }
    try {
      this.persist()
    } catch (error) {
      // A failed explicit send must not escape on the next successful save.
      if (receipt) this.state.pending.splice(start)
      throw error
    }
    for (const packet of packets) deliveryLog('queued', { packet, depth: this.state.pending.length })
    void this.flush()
  }
  private rejectCommentary(p: Packet) {
    // Public text and tool steps use durable progress. A permanent refusal
    // drops unsent siblings, and must never leave the phone waiting for
    // an impossible assembly. The next flush save includes the local error.
    const { id: itemId } = JSON.parse(p.text)
    this.state.pending = this.state.pending.filter((entry, i) =>
      i === 0 || entry.kind !== 'progress' || entry.replyTo !== p.replyTo ||
      !same(entry.from, p.from) || JSON.parse(entry.text).id !== itemId
    )
    if (itemId?.startsWith('final-')) {
      if (desktopId.test(p.replyTo ?? '')) {
        // No owner input exists to replay. Drop the now impossible completion
        // without fabricating an error response or modifying the inbox ledger.
        this.state.pending = this.state.pending.filter(entry => entry.id !== 'end-' + itemId)
      } else {
        const failure = frame(p.from, phone, 'error', '长答复未完整送达，请在原会话查看', p.replyTo)
        const k = JSON.stringify([phone.device, phone.session, p.replyTo])
        this.state.seen[k] = failure
        this.state.pending = this.state.pending.map(entry =>
          entry.id === 'end-' + itemId ? { ...entry, ...failure } : entry
        )
      }
    }
    this.commentaryFailed(p.from.session, '回复未能完整送达手机，请在本机查看', p)
  }
  private async flush() {
    if (this.sending || !this.connected) return
    this.sending = true
    try {
      while (this.connected && this.state.pending.length) {
        const entry = this.state.pending[0]
        const receipt = this.deliveries.get(entry)
        const { via, sourceGrant, targetGrant, ...p } = entry
        const im = this.self.im!
        let rejected = false
        const start = performance.now()
        deliveryLog('attempt', { packet: p, depth: this.state.pending.length })
        const user = same(p.to, phone) ? im.human : im.peers[p.to.device]
        try {
          // Never replay an unresolved job over a different channel after login.
          if (
            !user ||
            !via ||
            via !== im.transport ||
            sourceGrant !== im.grant_id ||
            targetGrant !== im.grants?.[p.to.device]
          ) {
            deliveryLog(!user ? 'missing_peer' : !via || via !== im.transport ? 'route_changed'
              : sourceGrant !== im.grant_id ? 'source_changed' : 'target_changed', { packet: p })
            throw new DeliveryRejected('目标已离线或授权已变更')
          }
          if (p.kind === 'attachment') await this.sendImage(p)
          else if (p.kind === 'input' && targetGrant && this.transport!.sendText)
            await this.transport!.sendText(p, targetGrant)
          else await this.transport!.send(user, encode(p))
          // This is a relay acceptance only. The phone may still be offline.
          deliveryLog('accepted', { packet: p, ms: Math.round(performance.now() - start) })
        } catch (error) {
          if (this.closed || !(error instanceof DeliveryRejected)) {
            receipt?.update(p.id, 'queued')
            throw error
          }
          rejected = true
          deliveryLog('rejected', { packet: p, ms: Math.round(performance.now() - start) })
          if (p.kind === 'progress') {
            const before = this.state.pending.length
            this.rejectCommentary(p)
            deliveryLog('discarded_parts', { packet: p, count: before - this.state.pending.length })
          }
          if (p.kind === 'result' && same(p.to, phone) && desktopId.test(p.replyTo ?? '')) {
            this.commentaryFailed(p.from.session, '回复未能同步至 MaiChat，请在本机查看', p)
          }
          if (p.kind === 'input' && Object.hasOwn(this.state.outgoing, p.id)) {
            const source = this.threads.find((t) => t.id === p.from.session)
            const item = source?.items.find((i) => i.id === p.id)
            if (source && item) {
              item.status = '未确认送达'
              this.track(source, item)
            }
            delete this.state.outgoing[p.id]
            this.notify()
          }
        }
        if (this.closed) return
        if (p.kind === 'attachment') {
          const { thread, item } = this.imageItem(p)
          if (thread && item?.generated) {
            item.generated.delivery = rejected ? 'failed' : 'accepted'
            this.track(thread, item)
          }
        }
        receipt?.update(p.id, rejected ? 'failed' : 'accepted')
        this.state.pending.shift()
        this.persist()
      }
    } catch {
      if (!this.closed) {
        deliveryLog('retry', { packet: this.state.pending[0], depth: this.state.pending.length, retry_ms: 10000 })
        clearTimeout(this.retry)
        this.retry = setTimeout(() => void this.flush(), 10000)
      }
    } finally {
      this.sending = false
    }
  }
}
