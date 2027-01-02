import { forkHistory, forkName, forkPoints } from './fork'
import { deliveryLog } from './deliveryLog'
import { CommandDetails, fileDetail, type CommandTarget } from './commandDetails'
import { fileRef, patches, type Patch } from './fileChanges'
import { randomBytes, randomUUID } from 'node:crypto'
import { snapshot, textPart, toolPart } from '../conversation/steps'
import { publicItemId } from './commentary'
import { outgoingFile } from './phoneFiles'
import { generatedImageName, studioFile } from './replyFiles'
import { basename } from 'node:path'
import type { WorkstationIdentity as Identity } from './workstation'
import type { Json, Respond, Server } from './codex'
import { AgentRegistry, type AgentRuntime, type AgentConnection, type AgentEvent } from './agent'
import { codexAgent } from './codexAgent'
import { agentOf, type AgentId } from './types'
import { prepareExtras, type NativeEntry } from './additions'
import { prepareSchedule, describeSchedule, scheduleHelp, scheduleToolRequest, specification } from './schedules'
import { nextOccurrence, scheduleLabel } from './scheduleTime'
import type { Schedule, ScheduleRequest } from './types'
import type { MessageDelivery } from './messageDelivery'
import { Mailbox, mail, type Mail } from './mailbox'
import { checkText, contactAddress, phone, same, type Packet } from './protocol'
import type { StudioPreferences } from './preferences'
import type { ModelChange, RetryStatus } from './types'
import { retryStatus } from './retry'
import { usageLimitNotice } from './quota'
import type { Thread, Status, Prompt, Item, Action, Model, ApprovalMode, ApprovalSelection, Extras } from './types'

// Item identity stays stable while commands stream and receipts change.
type Write = { sessionId: string; copyFrom?: string; png?: string; images?: string[]; audio?: string[] }
export type Writes = ReadonlyMap<Item, Write>
type Job = {
  scheduleId?: string
  scheduledFor?: number
  additions?: ReturnType<typeof prepareExtras>
  id: string
  text: string
  origin?: Packet
  // Only follow-ups submitted during this specific startup may join it.
  steerInto?: string
  // Persist correlation, never another copy of attachment payloads. An
  // unconfirmed RPC must not be replayed after process loss.
  pendingSteers?: { id: string; origin?: Packet }[]
  joined?: Packet[]
  // A phone correction must not change the original peer/schedule tool policy.
  phoneFollowup?: Packet
  ownerIntervened?: boolean
  turn?: string
  answer?: string
  // A steered native turn may have several completed desktop replies.
  // Only the history correlation changes, never the job or native turn ID.
  desktopReplyId?: string
  commentarySeq?: number
  // A tool can finish after later commentary. Reserve its position on start.
  stepPositions?: Record<string, number>
}
function phoneFor(job: Job) {
  return job.origin && same(job.origin.from, phone) ? job.origin : job.phoneFollowup
}

// Give same-peer corrections the same attribution as a new peer request.
function inputText(job: Job) {
  const from = job.origin?.from
  return from && !same(from, phone)
    ? '[协作消息 · ' + from.device + '/' + from.session + ']\n' + job.text
    : job.text
}

export type State = {
  threads: Thread[]
  mail: Mail
  queues: Record<string, Job[]>
  active: Record<string, Job>
}
export const initial = (): State => ({ threads: [], mail: mail(), queues: {}, active: {} })
const limit = (t: string) => (t.length > 64000 ? '…' + t.slice(-64000) : t)
const label = (s: string) => {
  if (!s?.trim()) throw Error('请输入会话名称')
  return s.trim().slice(0, 64)
}
const note = (text: string): Item => ({ id: randomUUID(), kind: 'error', text })
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : '请求失败')

// Transient state for a single submitted turn. Persist only the desired
// defaults, never a pending RPC or an old turn's permission snapshot.
type LiveSettings = {
  mode: ApprovalMode
  busy?: boolean
  reviewer?: boolean
  change?: ModelChange
  model?: { model: string; effort?: string; serviceTier?: string | null }
}

// Business session IDs survive resume and are the only external addresses.
// Resolve each event by provider and native thread ID, never by cwd.
export class Studio {
  private readonly agents = new AgentRegistry()
  // Legacy callers supply the Codex catalog. Never use it for other agents.
  get models() { return this.agents.models('codex') }
  set models(models: Model[]) { this.agents.setModels('codex', models) }
  ready(id: AgentId) { return !this.closed && !!this.agents.get(id) && this.authorized(id) }
  get availableAgents() {
    return this.agents.ids.filter(id => this.ready(id)).map(id => {
      const r = this.agents.get(id)!.runtime
      return { id, audio: r.audio, sessionSettings: !!r.setSetting, tipOnly: r.tipOnly,
        models: this.agents.models(id), fork: !!r.fork, plans: !!r.plans, goals: !!r.goal }
    })
  }
  settings(t: Thread) {
    if (t.threadId && this.ready(agentOf(t))) return this.agents.forThread(t)?.runtime.settings?.(t.threadId)
  }
  // Confirmations are restored only from protected host preferences,
  // never from a workspace, incoming message or model argument.
  readonly approvals = new Map<string, ApprovalMode>()
  // A steer shares its native job. Keep the original receipts for exact
  // repeats in either order without suppressing an unrelated later turn.
  private deliveries = new WeakMap<Job, Map<string, MessageDelivery>>()
  private live = new WeakMap<Job, LiveSettings>()
  // Never persist a request to continue. Losing the connection or restarting
  // Studio must not replay an interrupted task.
  private accessStops = new WeakMap<Job, 'resume' | 'interrupt'>()
  fullAccessChange(t: Thread) {
    const job = this.data.active[t.id]
    const s = this.agents.forThread(t)
    // Only local, unqueued work can safely receive a continuation. Other
    // jobs have their own completion owner or an existing next request.
    const effectFor = () => {
      if (!job?.turn || this.live.get(job)?.mode === 'full') return 'confirm' as const
      if (job.origin || job.phoneFollowup || job.scheduleId ||
          t.goal?.status === 'active' || this.data.queues[t.id].length)
        return 'interrupt' as const
      return 'resume' as const
    }
    const effect = effectFor()
    const current = () => !this.closed && this.agents.forThread(t) === s && this.data.active[t.id] === job &&
      !this.accessStops.has(job) && effectFor() === effect
    // Bind the affirmative button to the exact action described by the
    // host dialog. Never interrupt a new turn that arrived while it was open.
    const confirm = async () => {
      if (!s || !this.ready(agentOf(t)) || !current()) throw Error('当前任务已变化，请重新选择权限')
      await this.handle({ type: 'approvalMode', id: t.id, mode: 'full' })
      if (effect === 'confirm' || !current()) return
      this.accessStops.set(job, effect)
      try {
        await s.runtime.interrupt(t.threadId!, job.turn!)
      } catch (error) {
        this.accessStops.delete(job)
        throw error
      }
    }
    return { effect, confirm }
  }
  modelChange(id: string) {
    return this.live.get(this.data.active[id])?.change
  }
  approvalFor(id: string): ApprovalSelection {
    const job = this.data.active[id]
    const live = this.live.get(job)
    const chosen = this.approvals.get(id) ?? 'ask'
    const mode = live?.mode ?? chosen
    const view: ApprovalSelection = { mode }
    if (mode !== chosen) view.next = chosen
    if (live?.reviewer) view.switching = true
    if (job?.origin) view.source = same(job.origin.from, phone) ? 'im' : 'peer'
    else if (job?.scheduleId) view.source = 'schedule'
    return view
  }

  // The native turn API publishes changes for subsequent steps. Serialize
  // patches and coalesce slider drags so a slow reply cannot win a race
  // against a later choice or a different turn.
  private async updateLive(t: Thread, job: Job) {
    const s = this.agents.forThread(t)
    const live = this.live.get(job)
    if (!s || !live || live.busy || !job.turn || (!live.model && !live.reviewer)) return
    const current = () => !this.closed && s === this.agents.forThread(t) && this.data.active[t.id] === job
    live.busy = true
    try {
      while (current() && (live.model || live.reviewer)) {
        const model = live.model
        const desired = this.approvals.get(t.id) ?? 'ask'
        // The API can switch reviewers, but cannot replace the active
        // sandbox or approval policy. A change to/from full waits for a new turn.
        const reviewer = live.reviewer && desired !== 'full' && live.mode !== 'full' && desired !== live.mode
        if (!model && !reviewer) {
          live.reviewer = false
          break
        }
        // A provider without live settings applies the selection on the next turn.
        const result = await s.runtime.update?.(t.threadId!, job.turn!, reviewer ? { reviewer: desired } : model!)
          .catch(() => false)
        if (!current()) return
        if (reviewer) {
          if (result) live.mode = desired
          live.reviewer = desired !== (this.approvals.get(t.id) ?? 'ask')
        } else if (live.model === model) {
          live.model = undefined
          live.change = result ? undefined : 'next'
        }
      }
    } finally {
      live.busy = false
      if (current()) this.notify()
    }
  }
  // Transient network state belongs to this connection, never SQLite or IM.
  readonly retrying = new Map<string, RetryStatus>()
  readonly box: Mailbox
  private readonly commandDetails = new CommandDetails()
  readDetail(target: CommandTarget) {
    if (this.closed || !this.self.im || this.self.im.transport !== 'maiim' ||
        this.self.device !== target.device || !target.grant ||
        this.self.im.grant_id !== target.grant || this.self.im.expires <= Date.now()) return
    const command = this.commandDetails.read(target)
    if (command) return command
    // A delayed outbox delivery may outlive the process. Resolve only the
    // exact snapshot published for this grant, never today's working file.
    const thread = this.data.threads.find(t => t.id === target.session)
    const ref = fileRef(target)
    const row = thread?.items.find(i => i.fileRef === ref && i.kind === 'diff' && i.status === 'completed')
    if (row) return fileDetail(row.text, row.truncated)
  }
  private catalogs = new Map<string, Map<string, NativeEntry>>()
  // Closing a card must survive a short disconnect without retaining a
  // command or a callback. Forget the notice when its original lease ends.
  private closingReviews = new Map<string, {
    input: Packet; grant: string; expiresAt: number; state: string; turnId: string
  }>()
  private callbacks = new Map<string, {
    thread: Thread
    reply: Respond
    prompt: Prompt
    // Only an explicit owner-originated schedule can be decided in MaiChat.
    // Never expose the token to the model or restore a pending decision.
    scheduleReply?: { code: string; until: number; grant: string }
    // Only live callbacks hold the binding. Native request IDs can be reused
    // after restart; a phone always sees a fresh, unrelated one-time ID.
    remote?: {
      input: Packet; grant: string; job: Job; turn: string
      id: string; expiresAt: number; refreshAt: number
    }
  }>()
  private closed = false
  private scheduled?: NodeJS.Timeout
  private alarm?: NodeJS.Timeout
  private writes = new Map<Item, Write>()
  constructor(
    readonly self: Identity,
    readonly data: State,
    private save: (s: State, writes: Writes) => void,
    private notify: () => void,
    private authorized: (id: AgentId) => boolean = () => true,
    private chooseShare?: (thread: Thread) => Promise<string | undefined>,
    private preferences?: Pick<StudioPreferences, 'restore' | 'select'>,
    private codexHome?: string
  ) {
    this.box = new Mailbox(
      self,
      data.mail,
      data.threads,
      () => this.persist(),
      (p, file) => {
        const t = this.thread(p.to.session)
        if (!file && same(p.from, phone) && this.scheduleReply(t, p)) return
        // The authenticated owner can correct a live turn from either device.
        // Only the initiating peer may correct its own delegation.
        const result = this.submit(t, {
          id: randomUUID(),
          text: p.text,
          origin: p,
          additions: file ? prepareExtras({ files: [file] }) : undefined
        })
        // Mailbox acceptance is synchronous. Later native failures are
        // reported against the original packet by steer(), never retried.
        void result?.catch(() => {})
      },
      notify,
      (t, item) => this.track(t, item),
      codexHome
    )
    this.box.onDecision = packet => this.decideCommand(packet)
    this.box.onOnline = () => this.refreshReviews(Date.now(), true)
    // Crash recovery is deliberately at-most-once for a submitted turn. Never
    // replay shell side effects when the final receipt could have been lost.
    let repaired = false
    for (const t of data.threads) {
      t.prompts = []
      // Old versions could already have removed the job while its last
      // command still showed a spinner, even after a newer turn completed.
      if (this.retireActivities(t)) repaired = true
      if (data.active[t.id]) {
        // We cannot measure when a previous process stopped. Never count
        // the intervening downtime as task execution.
        delete t.run
        this.finish(t, 'interrupted', '上次任务中断，未自动重试，请核对执行结果')
      }
    }
    if (repaired) this.commit()
  }
  attach(server: Server, catalogReady?: Promise<void>) {
    // The original Codex entry point also accepts a replacement transport.
    // Keep its already supplied catalog, retire pending work before rebinding.
    if (this.agents.get('codex')) {
      const models = this.models
      this.disconnect('连接已变更')
      this.models = models
    }
    return this.attachAgent(codexAgent(server), catalogReady)
  }
  attachAgent(runtime: AgentRuntime, catalogReady?: Promise<void>): AgentEvent {
    if (this.closed) throw Error('工作区已关闭')
    const connection = this.agents.attach(runtime, catalogReady)
    if (runtime.models) {
      // A slow catalog from a signed-out account must never replace the new
      // connection's choices. Text turns can still use the provider default.
      connection.catalogReady = runtime.models().then(models => {
        if (this.agents.get(runtime.id) !== connection) return
        this.agents.setModels(runtime.id, models)
        this.notify()
      }, () => {})
    }
    const threads = this.data.threads.filter(t => agentOf(t) === runtime.id)
    if (this.preferences) {
      const saved = this.preferences.restore(this.self.owner, threads)
      for (const [id, mode] of saved) this.approvals.set(id, mode)
    }
    this.alarm ??= setInterval(() => this.tick(), 15000)
    this.alarm.unref()
    this.resumePending(runtime.id)
    // Provider identity comes from the host's connection, never the wire.
    return (method, data, reply, requestId) => {
      if (this.agents.get(runtime.id) !== connection) return reply?.(null, true)
      this.receive(method, data, reply, requestId, runtime.id)
    }
  }
  // A transient authorization check can pause the queue without tearing
  // down the runtime. On recovery only wake the sessions for this provider.
  resumePending(id: AgentId) {
    if (!this.ready(id)) return
    this.tick()
    for (const t of this.data.threads) if (agentOf(t) === id) void this.pump(t)
  }
  close() {
    this.closed = true
    clearInterval(this.alarm)
    clearTimeout(this.scheduled)
    this.commandDetails.clear()
    this.box.close()
    this.agents.close()
    this.callbacks.clear()
    this.closingReviews.clear()
    this.commit()
  }
  disconnect(reason: string, id: AgentId = 'codex') {
    if (this.closed) return
    this.agents.detach(id)
    if (!this.agents.ids.length) {
      clearInterval(this.alarm)
      this.alarm = undefined
    }
    for (const t of this.data.threads) {
      if (agentOf(t) !== id) continue
      this.catalogs.delete(t.id)
      this.approvals.delete(t.id)
      if (this.data.active[t.id]) this.finish(t, 'interrupted', reason)
    }
  }
  // Append-only transcript. Changes to existing items are upserts and retain
  // the first timestamp. Clear the write set only after SQLite commits.
  private track(t: Thread, item: Item, png?: string) {
    item.timestamp ??= Date.now()
    if (!this.writes.has(item)) this.writes.set(item, { sessionId: t.id, png })
  }
  private append(t: Thread, item: Item, additions?: Job['additions']) {
    t.items.push(item)
    // A sketch precedes regular images in the native input. Persist bytes
    // once when appending, separately from later status-only upserts.
    const images = additions?.parts.filter((x) => x.type === 'image').map((x) => x.url)
    this.track(t, item, additions?.sketch ? images?.shift() : undefined)
    if (images?.length) this.writes.get(item)!.images = images
    const audio = additions?.parts.filter((x) => x.type === 'audio').map((x) => x.url)
    if (audio?.length) this.writes.get(item)!.audio = audio
  }
  private commit() {
    try { this.save(this.data, this.writes) }
    catch (error) {
      deliveryLog('save_failed', { depth: this.data.mail.pending.length })
      throw error
    }
    this.writes.clear()
  }
  // Cancel any pending stream refresh before committing, including when
  // enqueue defers its notification until the dispatcher selects a job.
  private flushWrites() {
    clearTimeout(this.scheduled)
    this.scheduled = undefined
    this.commit()
  }
  private persist() {
    if (this.closed) return
    this.flushWrites()
    this.notify()
  }
  private changed() {
    if (this.closed || this.scheduled) return
    this.scheduled = setTimeout(() => {
      this.scheduled = undefined
      this.notify()
    }, 80)
  }
  thread(id: string) {
    const t = this.data.threads.find((x) => x.id === id)
    if (!t) throw Error('会话不存在')
    return t
  }
  private forking = new Set<string>()
  async fork(source: Thread, message: string) {
    const server = this.agents.forThread(source)
    const parent = source.threadId
    if (!server || !this.ready(agentOf(source))) throw Error('请先连接会话助手')
    if (!server.runtime.fork) throw Error('当前助手不支持会话分支')
    const anchor = source.items.find(i => i.id === message)
    if (!parent || !anchor?.turnId || !forkPoints(source, server.runtime.tipOnly).has(message) ||
        this.data.active[source.id]?.turn === anchor.turnId)
      throw Error('请选择已结束轮次的最后一条回复')
    if (this.forking.has(source.id)) throw Error('正在创建聊天分支')
    // Reserve the tip until native fork completes, queuing concurrent input.
    if (server.runtime.tipOnly) {
      if (server.starting.has(source.id) || this.data.active[source.id]) throw Error('请在本轮结束后创建分支')
      server.starting.add(source.id)
    }
    this.forking.add(source.id)
    try {
      // The bound assistant owns context and tool history. Never replay the transcript
      // as new prompts, change the parent, or silently fork at the tip.
      const items = forkHistory(source.items, anchor)
      const { cwd, project, model, effort, fast } = source
      const native = await server.runtime.fork(parent, anchor.turnId, cwd, model)
      if (this.agents.forThread(source) !== server || !this.ready(agentOf(source)) || parent !== source.threadId)
        throw Error('连接已变更')
      if (typeof native.id !== 'string' || !native.id || (native.parent && native.parent !== parent) ||
          this.data.threads.some(t => agentOf(t) === agentOf(source) && t.threadId === native.id))
        throw Error('分支会话标识不匹配')
      const id = randomUUID()
      const child: Thread = {
        id, agent: agentOf(source), name: forkName(source, this.data.threads), cwd, project,
        model: model || native.model, modelLabel: native.modelLabel,
        effort: effort || native.effort, fast, threadId: native.id,
        forkedFrom: { id: source.id, message }, updated: Date.now(), status: 'idle', task: '',
        items, prompts: [], resetPlan: true
      }
      this.data.threads.unshift(child)
      this.data.queues[id] = []
      for (const item of items) this.writes.set(item, { sessionId: id, copyFrom: source.id })
      try {
        this.commit()
      } catch (error) {
        this.data.threads.shift()
        delete this.data.queues[id]
        for (const item of items) this.writes.delete(item)
        throw error
      }
      // thread/fork loads the new native thread. A subsequent process will
      // resume it normally using the persisted ID, just like a new chat.
      server.loaded.set(id, Promise.resolve())
      this.notify()
      this.box.catalogChanged()
      return id
    } finally {
      this.forking.delete(source.id)
      if (server.runtime.tipOnly) {
        server.starting.delete(source.id)
        void this.pump(source)
      }
    }
  }
  create(cwd: string, name: string, agent: AgentId = 'codex') {
    if (agent !== 'codex' && !this.ready(agent)) throw Error('助手尚未连接')
    const id = randomUUID()
    this.data.threads.unshift({
      id, agent,
      name: label(name),
      cwd,
      project: basename(cwd) || cwd,
      task: '',
      updated: Date.now(),
      items: [],
      prompts: [],
      status: 'idle'
    })
    this.data.queues[id] = []
    this.persist()
    this.box.catalogChanged()
    return id
  }
  // Advance the cursor and persist the queued input in the same transaction.
  // A sleeping or offline app catches up once, never once per missed day.
  tick(now = Date.now()) {
    if (this.closed) return
    this.refreshReviews(now)
    for (const t of this.data.threads)
      for (const task of t.schedules ?? []) {
        if (!this.ready(agentOf(t)) || task.nextRun == null || task.nextRun > now) continue
        const due = task.nextRun
        task.nextRun = nextOccurrence(task, now, due)
        if (this.hasScheduledJob(t, task.id)) this.persist()
        else this.queueSchedule(t, task, due)
      }
  }
  private hasScheduledJob(t: Thread, key: string) {
    return (
      this.data.active[t.id]?.scheduleId === key || this.data.queues[t.id].some((j) => j.scheduleId === key)
    )
  }
  private queueSchedule(t: Thread, task: Schedule, due?: number) {
    if (this.hasScheduledJob(t, task.id)) throw Error('该任务正在运行或等待执行')
    task.lastStatus = 'queued'
    this.enqueue(t, { id: randomUUID(), text: task.prompt, scheduleId: task.id, scheduledFor: due })
  }
  schedule(t: Thread, request: ScheduleRequest, source: 'local' | AgentId = 'local') {
    if (!this.ready(agentOf(t))) throw Error(agentOf(t) === 'codex' ? '请先连接 Codex' : '请先连接会话助手')
    const task = prepareSchedule(t, request, Date.now())
    const tasks = (t.schedules ??= [])
    if (request.operation === 'run') {
      this.queueSchedule(t, task)
      return task
    }
    const index = tasks.findIndex((x) => x.id === task.id)
    if (index >= 0) {
      // Never replace the instructions underneath a pending or active run.
      if (this.hasScheduledJob(t, task.id)) throw Error('请等待该任务执行结束')
      if (request.operation === 'delete') tasks.splice(index, 1)
      else tasks[index] = task
    } else {
      tasks.push(task)
      this.append(t, {
        kind: 'schedule',
        source,
        id: randomUUID(),
        scheduleId: task.id,
        title: task.name,
        text: scheduleLabel(task),
        timestamp: Date.now()
      })
    }
    this.persist()
    return task
  }
  // Do not let Codex silently replace a recording with an omission marker.
  // Check again after resume because a queued job may outlive a model change.
  private checkAudio(t: Thread, additions: Job['additions']) {
    if (!additions?.parts.some((p) => p.type === 'audio')) return
    const model = this.agents.models(agentOf(t)).find((m) => (t.model ? m.id === t.model : m.isDefault))
    if (!(model ? model.audio : this.agents.forThread(t)?.runtime.audio))
      throw Error('当前会话模型未声明支持语音，请在 MaiStudio 选择支持音频的模型后重发')
  }
  // Independent jobs only compete for the next turn. Never let one disable
  // an owner correction, or steer another peer's work into this context.
  private canSteer(t: Thread, active: Job, job: Job) {
    const from = job.origin?.from
    const runtime = this.agents.forThread(t)?.runtime
    return this.ready(agentOf(t)) && !!runtime?.steer &&
      (!active.turn || runtime.acceptsSteer?.(t.threadId!, active.turn) !== false) &&
      !job.scheduleId && !this.accessStops.has(active) &&
      (!from || same(from, phone) || !!active.origin && same(from, active.origin.from)) &&
      !job.additions?.plan && !t.prompts.length &&
      !(this.modelChange(t.id) && job.additions?.parts.some(p => p.type === 'audio'))
  }
  private submit(t: Thread, job: Job): Promise<void> | undefined {
    const active = this.data.active[t.id]
    if (active && this.canSteer(t, active, job)) {
      if (active.turn) return this.steer(t, active, job)
      job.steerInto = active.id
    }
    this.enqueue(t, job)
  }
  private enqueue(t: Thread, job: Job) {
    this.data.queues[t.id].push(job)
    const from = job.origin?.from
    this.append(
      t,
      {
        kind: 'user',
        timestamp: Date.now(),
        jobId: job.id,
        source: from ? (same(from, phone) ? 'im' : 'peer') : job.scheduleId ? 'schedule' : 'local',
        scheduleId: job.scheduleId,
        scheduledFor: job.scheduledFor,
        link: from ? { ...from, direction: 'in', packetId: job.origin!.id } : undefined,
        id: job.id,
        text: job.text,
        title: from ? this.box.label(from) : undefined,
        labels: job.scheduleId
          ? ['定时任务 · ' + t.schedules?.find((x) => x.id === job.scheduleId)?.name]
          : job.additions?.labels,
        sketch: !!job.additions?.sketch,
        attachments: job.additions?.attachments,
        status: job.steerInto ? '提交中' : '排队中'
      },
      job.additions
    )
    try {
      // Keep the durable enqueue before dispatch. Let pump publish the
      // first snapshot once it knows whether this job actually has to wait.
      if (this.closed) return
      this.flushWrites()
    } catch (error) {
      // A failed synchronous SQLite transaction leaves the write set intact.
      // Remove this inbound job before a sibling delivery can commit it.
      const item = t.items.at(-1)
      if (job.origin && item?.jobId === job.id && this.writes.delete(item)) {
        t.items.pop()
        this.data.queues[t.id].pop()
      }
      throw error
    }
    void this.pump(t, true)
  }
  async catalog(t: Thread) {
    const server = this.agents.forThread(t)
    if (!server || !this.ready(agentOf(t))) throw Error('会话助手未连接')
    if (!server.runtime.additions) return { entries: [], partial: false }
    const { entries, partial } = await server.runtime.additions(t.cwd)
    if (server !== this.agents.forThread(t) || this.closed) throw Error('连接已变更')
    this.catalogs.set(t.id, entries)
    return {
      entries: [...entries.values()].map(({ key, label, description }) => ({ key, label, description })),
      partial
    }
  }
  async input(t: Thread, text: string, extras?: Extras) {
    if (!this.ready(agentOf(t))) throw Error(agentOf(t) === 'codex' ? '请先连接 Codex' : '请先连接会话助手')
    const additions = extras ? prepareExtras(extras, this.catalogs.get(t.id)) : undefined
    this.checkAudio(t, additions)
    if (!checkText(text) && !(text === '' && (extras?.sketch || additions?.attachments?.length)))
      throw Error('请发送 1 到 8000 字节的文本')
    // Retain validated media once per local message, including turn/steer.
    // Never broadcast media bytes with every streaming workspace snapshot.
    const id = randomUUID()
    return this.submit(t, { id, text, additions })
  }
  // Commit before sending, so a phone replay cannot execute the steer twice.
  // Keep this part synchronous so Mailbox can roll back its receipt on failure.
  private steer(t: Thread, active: Job, job: Job, queued?: Item, position = 0): Promise<void> {
    const { id, text, additions, origin } = job
    const item: Item = queued ?? {
      id, text, kind: 'user', source: origin ? (same(origin.from, phone) ? 'im' : 'peer') : 'local',
      title: origin ? this.box.label(origin.from) : undefined,
      link: origin ? { ...origin.from, direction: 'in', packetId: origin.id } : undefined,
      sketch: !!additions?.sketch, attachments: additions?.attachments, labels: additions?.labels
    }
    const pending = active.pendingSteers ??= []
    pending.push({ id, origin })
    item.jobId = active.id
    item.turnId = active.turn
    item.status = '提交中'
    if (queued) this.track(t, item)
    else this.append(t, item, additions)
    try {
      this.persist()
    } catch (error) {
      pending.pop()
      if (queued) {
        this.data.queues[t.id].splice(position, 0, job)
        item.jobId = id
        item.turnId = undefined
        item.status = '排队中'
      } else {
        t.items.pop()
        this.writes.delete(item)
      }
      throw error
    }
    const deferred = this.agents.forThread(t)?.runtime.deferredSteer
    const receipt = this.sendSteer(t, active, job, item)
    // sendSteer records delayed failures on the original item and IM packet.
    // Do not lock the editor or resubmit the input while waiting for ACP.
    if (!deferred) return receipt
    void receipt.catch(() => {})
    return Promise.resolve()
  }
  private async sendSteer(t: Thread, active: Job, job: Job, item: Item) {
    const { id, additions, origin } = job
    const text = inputText(job)
    // Even a lost acknowledgement may mean the private input reached the agent.
    // Fail closed on peer delivery without elevating the delegated turn.
    if (active.origin && !same(active.origin.from, phone) && (!origin || same(origin.from, phone)))
      active.ownerIntervened = true
    try {
      this.checkAudio(t, additions)
      const runtime = this.agents.forThread(t)?.runtime
      if (!runtime?.steer) throw Error('当前助手不支持追加消息')
      await runtime.steer({
        threadId: t.threadId!, turnId: active.turn!, messageId: id, text, parts: additions?.parts
      })
      if (this.closed || this.data.active[t.id] !== active) return
      item.status = ''
      // Keep one public stream and one full answer. The first accepted phone
      // request takes over desktop mirroring, later ones get terminal receipts.
      if (origin) {
        if (same(origin.from, phone) && !phoneFor(active)) active.phoneFollowup = origin
        else (active.joined ??= []).push(origin)
        this.box.progress(origin, { state: 'running', turnId: active.turn })
      }
    } catch (error) {
      if (this.closed || this.data.active[t.id] !== active) return
      item.status = '未确认'
      if (origin) {
        active.pendingSteers = active.pendingSteers?.filter(p => p.id !== id)
        this.track(t, item)
        this.box.finish(origin, '追加未确认，请核对当前任务后再试', true)
      }
      throw error
    } finally {
      if (!this.closed && this.data.active[t.id] === active) {
        active.pendingSteers = active.pendingSteers?.filter(p => p.id !== id)
        this.track(t, item)
        this.persist()
      }
    }
  }
  private ensureThread(t: Thread, s: AgentConnection): Promise<void> {
    const cache = s.loaded
    const existing = cache.get(t.id)
    if (existing) return existing
    const ready = s.runtime.open({ cwd: t.cwd, model: t.model, threadId: t.threadId }).then((r) => {
      if (this.closed || this.agents.forThread(t) !== s) throw Error('连接已变更')
      const id = r.id
      if (
        !id ||
        (t.threadId && id !== t.threadId) ||
        this.data.threads.some((other) => other !== t && agentOf(other) === agentOf(t) && other.threadId === id)
      )
        throw Error('助手会话标识不匹配')
      t.threadId = id
      t.modelLabel = r.modelLabel
      t.model = t.model || r.model
      t.effort = t.effort || r.effort
      this.persist()
    })
    cache.set(t.id, ready)
    // A failed preparation is not a submitted turn. The next explicit send
    // can try again, while any current waiter still receives the failure.
    void ready.catch(() => cache.delete(t.id))
    return ready
  }

  // An active goal may start its own native turn. Never duplicate it by
  // sending the objective as a second turn/start or assigning it to an IM job.
  private async goal(t: Thread, objective: string | null) {
    const server = this.agents.forThread(t)
    if (!server || !this.ready(agentOf(t))) throw Error('会话助手未连接')
    if (objective !== null && !checkText(objective)) throw Error('目标为空或过长')
    if (!server.runtime.goal) throw Error('当前助手不支持目标')
    if (server.starting.has(t.id) || (objective !== null && this.data.active[t.id]))
      throw Error('请等待会话空闲')
    server.starting.add(t.id)
    try {
      await this.ensureThread(t, server)
      if (this.closed || this.agents.forThread(t) !== server) return
      if (objective !== null) {
        await server.runtime.prepareGoal?.(t.threadId!, {
          mode: this.approvals.get(t.id) ?? 'ask', model: t.model, effort: t.effort, resetPlan: t.resetPlan
        })
        if (this.closed || this.agents.forThread(t) !== server) return
        delete t.resetPlan
      }
      const goal = await server.runtime.goal(t.threadId!, objective)
      if (this.closed || this.agents.forThread(t) !== server) return
      t.goal = goal
      this.persist()
    } finally {
      server.starting.delete(t.id)
      if (!this.closed && this.agents.forThread(t) === server) void this.pump(t)
    }
  }
  // Start at dequeue (or autonomous goal start), including setup and
  // approval time but excluding time waiting behind another request.
  private startRun(t: Thread, job: Job) {
    t.updated = Date.now()
    t.plan = []
    t.run = { jobId: job.id, startedAt: t.updated }
  }
  private async pump(t: Thread, notifyIfWaiting = false) {
    const s = this.agents.forThread(t)
    const q = this.data.queues[t.id]
    if (!s || !this.ready(agentOf(t)) || s.starting.has(t.id) || this.data.active[t.id] || !q?.length) {
      // A blocked enqueue still needs its position immediately. Other pump
      // calls only try to resume work and have no new row to announce.
      if (notifyIfWaiting) this.notify()
      return
    }
    s.starting.add(t.id)
    const job = q.shift()!
    this.data.active[t.id] = job
    t.status = 'starting'
    const schedule = t.schedules?.find((task) => task.id === job.scheduleId)
    if (schedule) {
      schedule.lastRun = Date.now()
      schedule.lastStatus = 'running'
    }
    t.task = job.text.slice(0, 100) || job.additions?.attachments?.[0]?.name || '草图'
    const starting = t.items.find(i => i.id === job.id)
    if (starting) {
      starting.status = '提交中'
      this.track(t, starting)
    }
    this.startRun(t, job)
    this.persist()
    try {
      await this.ensureThread(t, s)
      if (this.closed || this.agents.forThread(t) !== s || this.data.active[t.id] !== job) return
      // A restored audio queue can start before the startup model list returns.
      // Only audio waits for that lookup, never delay ordinary messages.
      if (job.additions?.parts.some((p) => p.type === 'audio')) {
        await s.catalogReady
        if (this.closed || this.agents.forThread(t) !== s || this.data.active[t.id] !== job) return
        this.checkAudio(t, job.additions)
      }
      const text = inputText(job)
      // Always override all sticky settings. A local hand-off uses the
      // recipient's own confirmed mode, never the sender's permissions.
      const { mode } = this.approvalFor(t.id)
      // Explicitly end Plan on the next ordinary request. Otherwise the
      // upstream session would inherit the prior collaboration mode.
      const planning = !!job.additions?.plan
      if (planning && !t.model) throw Error('请先选择模型')
      if (planning && !s.runtime.plans) throw Error('当前助手不支持计划模式')
      if (planning) {
        t.resetPlan = true
        this.persist()
      }
      // Use a turn-only tier. Local acceleration must not become a sticky
      // thread override for incoming IM messages or independent goal turns.
      const fast =
        !job.origin && !job.scheduleId && t.fast &&
        this.agents.models(agentOf(t)).some((m) => m.id === t.model && m.fastSpeed)
      this.live.set(job, { mode })
      if (!this.ready(agentOf(t))) throw Error('会话助手未连接')
      const turnId = await s.runtime.start({
        threadId: t.threadId!, model: t.model, effort: t.effort, mode, fast: !!fast, planning,
        resetPlan: t.resetPlan, messageId: job.id, text, parts: job.additions?.parts
      })
      if (this.data.active[t.id] !== job || this.closed) return
      if (!planning) delete t.resetPlan
      if (!turnId || (job.turn && job.turn !== turnId)) throw Error('助手轮次标识不匹配')
      this.bindTurn(t, job, turnId)
      if (!t.prompts.length) t.status = 'running'
      this.persist()
    } catch (e) {
      if (this.data.active[t.id] === job && !this.closed) this.finish(t, 'failed', errorMessage(e))
    } finally {
      s.starting.delete(t.id)
      if (!this.closed && this.agents.forThread(t) === s && !this.data.active[t.id]) void this.pump(t)
    }
  }
  // The turn/start reply and turn/started event can arrive in either order.
  // Bind once so a fast response cannot swallow or duplicate phone progress.
  private bindTurn(t: Thread, job: Job, turnId: string) {
    if (job.turn) return
    job.turn = turnId
    // A selection may have changed between submitting and binding the turn.
    void this.updateLive(t, job)
    const input = t.items.find((item) => item.id === job.id)
    if (input) {
      input.turnId = turnId
      input.status = ''
      this.track(t, input)
    }
    this.box.progress(job.origin, { state: 'running', turnId })
    // Both turn/started and the RPC response bind here. Flush only once,
    // in arrival order, without waiting for the first model response.
    const queue = this.data.queues[t.id]
    for (const next of queue.slice()) {
      if (next.steerInto !== job.id) continue
      const item = t.items.find(i => i.id === next.id)
      if (!item) continue
      if (this.canSteer(t, job, next)) this.steerQueued(t, job, next, item).catch(() => {})
      else {
        delete next.steerInto
        item.status = '排队中'
        this.track(t, item)
      }
    }
  }
  private steerQueued(t: Thread, active: Job, job: Job, item: Item) {
    const queue = this.data.queues[t.id]
    const index = queue.indexOf(job)
    queue.splice(index, 1)
    return this.steer(t, active, job, item, index)
  }
  // Expose only references to transcript rows, never pending input bytes.
  queueFor(t: Thread) {
    const active = this.data.active[t.id]
    return this.data.queues[t.id].filter(job => !active || job.steerInto !== active.id).map(job => ({
      message: job.id,
      target: active?.turn && this.canSteer(t, active, job) ? active.id : undefined
    }))
  }
  private async manageQueue(t: Thread, action: Extract<Action, { type: 'queue' }>) {
    const queue = this.data.queues[t.id]
    const active = this.data.active[t.id]
    const waiting = queue.filter(job => !active || job.steerInto !== active.id)
    const job = waiting.find(j => j.id === action.message)
    const item = t.items.find(i => i.id === action.message)
    if (!job || !item) throw Error('等待任务已变化')
    const index = queue.indexOf(job)
    if (action.operation === 'steer') {
      // A stale click must never redirect an old request into a newer turn.
      if (!active?.turn || active.id !== action.target || !this.canSteer(t, active, job))
        throw Error('当前任务已变化，无法追加')
      this.checkAudio(t, job.additions)
      return this.steerQueued(t, active, job, item)
    }
    if (action.operation === 'cancel') {
      queue.splice(index, 1)
      item.status = '已取消'
      this.track(t, item)
      const task = t.schedules?.find(s => s.id === job.scheduleId)
      if (task) task.lastStatus = 'interrupted'
      if (job.origin) this.box.finish(job.origin, '等待任务已取消', true)
    } else {
      if (action.operation !== 'up' && action.operation !== 'down') throw Error('未知队列操作')
      const other = waiting[waiting.indexOf(job) + (action.operation === 'up' ? -1 : 1)]
      if (!other) return
      queue[queue.indexOf(other)] = job
      queue[index] = other
    }
    this.persist()
  }
  // On startup nothing from the old connection is still being observed.
  // During normal operation only retire the ending job. Missing a final
  // event proves neither success nor failure, so preserve any partial output.
  private retireActivities(t: Thread, jobId?: string) {
    let changed = false
    for (const item of t.items) {
      if (item.status !== 'inProgress' || (jobId && item.jobId !== jobId)) continue
      if (!['command', 'tool', 'diff', 'plan'].includes(item.kind)) continue
      item.status = 'interrupted'
      this.track(t, item)
      changed = true
    }
    for (const step of t.plan ?? []) {
      if (step.status !== 'inProgress') continue
      step.status = 'interrupted'
      changed = true
    }
    return changed
  }
  private finish(t: Thread, status: Status, reason?: string, errorCode?: unknown) {
    const job = this.data.active[t.id]
    if (!job) return
    this.retrying.delete(t.id)
    this.retireActivities(t, job.id)
    delete this.data.active[t.id]
    // Inputs waiting for a turn ID were never submitted. Keep them as
    // ordinary queued jobs if startup failed or the process restarted.
    for (const next of this.data.queues[t.id]) {
      if (next.steerInto !== job.id) continue
      delete next.steerInto
      const row = t.items.find(i => i.id === next.id)
      if (row) {
        row.status = '排队中'
        this.track(t, row)
      }
    }
    for (const p of t.prompts) this.removePrompt(t, p.id)
    t.prompts = []
    t.status = status
    const schedule = t.schedules?.find((task) => task.id === job.scheduleId)
    if (schedule) schedule.lastStatus = status
    t.updated = Date.now()
    if (t.run?.jobId === job.id) t.run.durationMs = Math.max(0, t.updated - t.run.startedAt)
    const item = t.items.find((x) => x.id === job.id)
    if (item) {
      // Startup can fail before Codex ever confirms the native turn.
      item.status = job.turn ? '' : '启动未确认'
      item.turnId = job.turn
      this.track(t, item)
    }
    if (reason) this.append(t, { ...note(reason), source: 'system', jobId: job.id, turnId: job.turn })
    // A terminal event can race a steer acknowledgement. Do not claim
    // success for an unconfirmed message or submit it again in another turn.
    const replies: Parameters<Mailbox['finishBatch']>[0] = []
    for (const pending of job.pendingSteers ?? []) {
      const item = t.items.find(i => i.id === pending.id)
      if (item) {
        item.status = '未确认'
        this.track(t, item)
      }
      if (pending.origin) replies.push({ packet: pending.origin, text: '追加未确认，请核对执行结果', error: true })
    }
    const failed = status !== 'completed'
    // Owner follow-ups can share a turn with a collaborator. Select the
    // receipt per recipient, including joined inputs retained for replay.
    const quota = status === 'failed' ? usageLimitNotice(reason, errorCode) : undefined
    const terminal = (packet: Packet, success: string, seq?: number) => {
      const failure = quota && same(packet.from, phone) ? quota : '任务未完成'
      replies.push({ packet, text: failed ? failure : success, error: failed, seq })
    }
    for (const packet of job.joined ?? []) terminal(packet, '已合并到本轮处理')
    const text = job.answer || '已完成'
    const owner = phoneFor(job)
    if (owner) {
      // A separate desktop notification cannot close the phone's input.
      // Return its terminal receipt without sending the same body twice.
      const duplicate = this.deliveries.get(job)?.get(text)?.explicit
      terminal(owner, duplicate ? '已完成' : text, (job.commentarySeq ?? 0) + 1)
    }
    if (job.origin && !same(job.origin.from, phone)) {
      // A mixed turn has no reliable per-author output boundaries.
      const receipt = '本轮有用户追加，已完成处理，完整回复保留在原会话'
      terminal(job.origin, job.ownerIntervened ? receipt : text)
    }
    this.box.finishBatch(replies)
    const resume = this.accessStops.get(job) === 'resume'
    this.accessStops.delete(job)
    if (resume && status === 'interrupted' && this.agents.forThread(t) && !this.closed &&
        this.approvals.get(t.id) === 'full' && !this.data.queues[t.id].length && t.goal?.status !== 'active') {
      // Only the matching native terminal event permits one follow-up.
      // Keep the thread without resending its original input or commands.
      this.enqueue(t, { id: randomUUID(), text: '继续，先核对执行结果' })
      return
    }
    this.persist()
    void this.pump(t)
  }
  async handle(action: Extract<Action, { id: string }>) {
    const t = this.thread(action.id)
    switch (action.type) {
      case 'agentSetting': {
        const s = this.agents.forThread(t)
        if (!s?.runtime.setSetting || !this.ready(agentOf(t))) throw Error('助手设置不可用')
        // Opening the picker explicitly may create an empty native session.
        // A queued prompt must not overtake a pending permission change.
        if (s.starting.has(t.id) || this.data.active[t.id]) throw Error('请在本轮结束后切换设置')
        s.starting.add(t.id)
        try {
          await this.ensureThread(t, s)
          if (this.agents.forThread(t) !== s || !this.ready(agentOf(t))) throw Error('连接已变更')
          if (action.key !== undefined) {
            if (typeof action.value !== 'string') throw Error('设置无效')
            await s.runtime.setSetting(t.threadId!, action.key, action.value)
          }
        } finally {
          s.starting.delete(t.id)
          void this.pump(t)
        }
        break
      }
      case 'prepare':
        // Opening existing history can overlap typing. Never create an
        // empty native thread, start a turn or wake an autonomous goal here.
        if (this.ready(agentOf(t)) && t.threadId && !this.data.active[t.id] && !t.goal)
          await this.ensureThread(t, this.agents.forThread(t)!)
        break
      case 'rename':
        t.name = label(action.name)
        this.persist()
        this.box.catalogChanged()
        break
      case 'approvalMode': {
        if (!['ask', 'review', 'full'].includes(action.mode)) throw Error('未知的审批模式')
        this.preferences?.select(this.self.owner, t, action.mode)
        this.approvals.set(t.id, action.mode)
        const job = this.data.active[t.id]
        const live = this.live.get(job)
        if (live && live.mode !== 'full' && action.mode !== 'full') {
          live.reviewer = true
          void this.updateLive(t, job)
        }
        this.notify()
        break
      }
      case 'configure': {
        const option = this.agents.models(agentOf(t)).find((m) => m.id === action.model)
        if (!option || (action.effort && !option.efforts.includes(action.effort)))
          throw Error('模型选项不可用')
        if (action.fast && !option.fastSpeed) throw Error('当前模型不支持快速模式')
        t.fast = action.fast === true
        t.model = option.id
        t.effort = action.effort || undefined
        const job = this.data.active[t.id]
        const live = this.live.get(job)
        if (live) {
          live.change = 'switching'
          live.model = {
            model: t.model, effort: t.effort,
            serviceTier: job.origin || job.scheduleId ? undefined : t.fast ? 'priority' : null
          }
        }
        this.persist()
        if (live) void this.updateLive(t, job)
        break
      }
      case 'schedule':
        this.schedule(t, action.request)
        break
      case 'goal':
        await this.goal(t, action.objective)
        break
      case 'sharePhone':
        await this.share(t)
        break
      case 'queue':
        return this.manageQueue(t, action)
      case 'input':
        await this.input(t, action.text, action.extras)
        break
      case 'stop': {
        const job = this.data.active[t.id]
        const connection = this.agents.forThread(t)
        if (!connection || !job?.turn) throw Error('当前没有可中断的任务')
        this.accessStops.set(job, 'interrupt')
        try {
          await connection.runtime.interrupt(t.threadId!, job.turn)
        } catch (error) {
          this.accessStops.delete(job)
          this.notify()
          throw error
        }
        break
      }
      case 'send':
        await this.box.send(t, contactAddress(action.contact), action.text)
        break
      case 'reply': {
        const ref = this.callbacks.get(action.prompt)
        if (!ref || ref.thread !== t) throw Error('请求已过期')
        // Consume a command before calling out to either runtime: a native
        // reply may synchronously finish the turn or resolve another prompt.
        if (ref.remote) {
          this.removePrompt(t, ref.prompt.id)
          ref.reply({ decision: action.allow ? 'accept' : 'decline' })
          this.persist()
          return
        }
        const questions = ref.prompt.questions
        if (questions) {
          const answers = Object.fromEntries(
            questions.map((q) => [q.id, { answers: [action.answers?.[q.id] ?? ''] }])
          )
          ref.reply({ answers: action.allow ? answers : {} })
        } else if (ref.prompt.approval?.schedule && action.allow && action.schedule) {
          // Keep the prompt open on invalid edits. Never forward form data
          // to unrelated approval handlers or allow changing the operation.
          ref.reply({ decision: 'accept', schedule: specification(action.schedule) })
        } else ref.reply({ decision: action.allow ? 'accept' : 'decline' })
        this.removePrompt(t, ref.prompt.id)
        this.persist()
      }
    }
  }
  // Consume only a complete, unquoted reply in the authenticated owner
  // channel. A stale or replayed decision must never become a model task.
  private scheduleReply(t: Thread, input: Packet) {
    const match = /^(确认|拒绝)定时任务\s+([a-f0-9]{12})$/i.exec(input.text.trim())
    if (!match) return false
    const ref = [...this.callbacks.values()].find(c =>
      c.thread === t && c.scheduleReply?.code === match[2].toLowerCase())
    const decision = ref?.scheduleReply
    if (!ref || !decision || decision.until <= Date.now() || decision.grant !== this.self.im?.grant_id) {
      this.box.finish(input, '定时任务确认已失效，请核对当前会话和任务状态', true)
      return true
    }
    this.removePrompt(t, ref.prompt.id)
    // The original tool response carries the actual outcome. This receipt
    // only acknowledges the decision, including when the task changed meanwhile.
    const accept = match[1] === '确认'
    ref.reply({ decision: accept ? 'accept' : 'decline' })
    this.box.finish(input, accept ? '已收到确认，请查看原请求的执行结果' : '已拒绝定时任务操作')
    return true
  }
  private removePrompt(t: Thread, id: string) {
    const ref = this.callbacks.get(id)
    if (ref?.thread !== t) return
    const wasFirst = t.prompts[0]?.id === id
    this.callbacks.delete(id)
    t.prompts = t.prompts.filter((p) => p.id !== id)
    if (this.data.active[t.id])
      t.status = t.prompts.length ? (t.prompts[0].questions ? 'question' : 'approval') : 'running'
    if (ref.remote && this.self.im?.grant_id === ref.remote.grant) {
      const { input, id, grant, turn, expiresAt } = ref.remote
      this.closingReviews.set(id, {
        input: { ...input, text: '' }, grant, expiresAt, turnId: turn,
        state: t.prompts.length ? (t.prompts[0].questions ? 'question' : 'approval') : 'running'
      })
      this.sendReviewClose(id)
    }
    if (wasFirst && this.data.active[t.id] && t.prompts.length) this.showFirstPrompt(t)
  }

  private sendReviewClose(id: string) {
    const notice = this.closingReviews.get(id)
    if (!notice) return
    if (notice.expiresAt <= Date.now() || notice.grant !== this.self.im?.grant_id) {
      this.closingReviews.delete(id)
      return
    }
    void this.box.progress(notice.input, {
      state: notice.state, turnId: notice.turnId, approvalClosed: id
    }).then(sent => { if (sent) this.closingReviews.delete(id) })
  }

  // An owner may relaunch after the original transient notice was ACKed.
  // Repeat only live prompts with their original ID and deadline. Never
  // persist the approval payload or turn a reconnect into fresh authority.
  private refreshReviews(now: number, force = false) {
    for (const id of this.closingReviews.keys()) this.sendReviewClose(id)
    if (!this.box.connected) return
    for (const { remote, thread, prompt } of this.callbacks.values()) {
      if (remote && thread.prompts[0] === prompt && remote.expiresAt > now &&
          (force || remote.refreshAt <= now)) this.showFirstPrompt(thread)
    }
  }

  // Both views operate on the same head of the prompt queue. Publishing
  // several pending commands together could displace the original card.
  private showFirstPrompt(thread: Thread) {
    const prompt = thread.prompts[0]
    const job = this.data.active[thread.id]
    if (!prompt || !job) return
    const remote = this.callbacks.get(prompt.id)?.remote
    if (!remote || remote.expiresAt <= Date.now()) {
      void this.box.progress(phoneFor(job), { state: prompt.questions ? 'question' : 'approval', turnId: job.turn })
      return
    }
    if (remote.grant !== this.self.im?.grant_id || job !== remote.job ||
        this.accessStops.has(job) || !this.ready(agentOf(thread))) return
    remote.refreshAt = Date.now() + 30000
    const { command, cwd, reason } = prompt.approval!
    void this.box.progress(remote.input, { state: 'approval', turnId: remote.turn,
      approval: { id: remote.id, expiresAt: remote.expiresAt, command, cwd, reason } })
  }

  private decideCommand(packet: Packet) {
    const ref = [...this.callbacks.values()].find(r => r.remote?.id === packet.approvalId)
    const request = ref?.remote
    if (!ref || !request || ref.thread.prompts[0] !== ref.prompt || request.expiresAt <= Date.now() || request.grant !== this.self.im?.grant_id ||
        request.input.id !== packet.replyTo || !same(request.input.to, packet.to) ||
        this.data.active[ref.thread.id] !== request.job || request.job.turn !== request.turn ||
        this.accessStops.has(request.job) || !this.ready(agentOf(ref.thread))) return
    // Route both UI actions through the desktop's existing callback.
    void this.handle({ type: 'reply', id: ref.thread.id, prompt: ref.prompt.id,
      allow: packet.text === 'allow_once' }).catch(() => {})
  }

  private addPrompt(t: Thread, job: Job, prompt: Prompt, reply: Respond, commandReview = false) {
    const input = phoneFor(job)
    const im = this.self.im
    const { command, cwd, reason } = prompt.approval ?? {}
    const binding = commandReview && input && input.kind === 'input' && job.turn &&
      !job.scheduleId && im?.transport === 'maiim' && im.grant_id && command?.trim() &&
      [command,cwd,reason].every(s => s === undefined || (typeof s === 'string' &&
        !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s))) &&
      Buffer.byteLength(JSON.stringify({ command, cwd, reason })) <= 3200
      ? { id: randomUUID(), input, grant: im.grant_id, job, turn: job.turn, expiresAt: Date.now() + 600000, refreshAt: Date.now() + 30000 } : undefined
    this.callbacks.set(prompt.id, { reply, prompt, thread: t, remote: binding })
    t.prompts.push(prompt)
    if (t.prompts.length === 1) this.showFirstPrompt(t)
    t.status = t.prompts[0].questions ? 'question' : 'approval'
    this.persist()
  }
  resolveFile(t: Thread, name: string) {
    // Generated images stay in their original native directory. A fork
    // can read only exact image references present in its copied prefix.
    if (agentOf(t) !== 'codex') return studioFile(t, name)
    let owner = t
    const visited = new Set<string>()
    while (owner.forkedFrom && !visited.has(owner.id)) {
      visited.add(owner.id)
      const parent = this.data.threads.find(x => x.id === owner.forkedFrom?.id)
      if (!parent || agentOf(parent) !== 'codex') break
      const image = generatedImageName(parent.threadId, name, this.codexHome)
      if (image && t.items.some(i => i.generated?.name === image))
        return studioFile(parent, image, this.codexHome)
      owner = parent
    }
    return studioFile(t, name, this.codexHome)
  }
  private rememberText(job: Job, text: string, receipt: MessageDelivery | void) {
    if (!receipt) return
    let sent = this.deliveries.get(job)
    if (!sent) {
      sent = new Map()
      this.deliveries.set(job, sent)
    }
    sent.set(text, receipt)
  }
  // Use the same owner-only result route as automatic desktop answers. A
  // fresh group never consumes a future final answer or a phone input ID.
  async sendMessage(t: Thread, text: string) {
    const job = this.data.active[t.id]
    const im = this.self.im
    if (this.thread(t.id) !== t || !this.ready(agentOf(t))) throw Error('请求已失效')
    if (job?.origin && !same(job.origin.from, phone)) throw Error('协作任务不可转发消息')
    if (!im?.human || !im.transport || im.expires <= Date.now()) throw Error('请先连接 MaiChat')
    if (typeof text !== 'string' || !text.trim() || text.includes('\0') || Buffer.byteLength(text) > 256 * 8000)
      throw Error('消息为空、过长或包含无效字符')
    const prior = job && this.deliveries.get(job)?.get(text)
    const receipt = prior || this.box.desktopText(t.id, randomUUID(), 1, text)
    if (!receipt) throw Error('消息未能加入 MaiChat 发送队列')
    receipt.explicit = true
    if (job) this.rememberText(job, text, receipt)
    return receipt.report(this.box.connected, !!prior)
  }
  async share(t: Thread, name?: string, job?: Job) {
    if (!this.box.connected) throw Error('请先连接 MaiChat')
    // Only the manual + menu omits a name. Never fall back to a desktop
    // dialog for an invalid model argument or an unavailable reply file.
    const path = name === undefined ? await this.chooseShare?.(t) : await this.resolveFile(t, name)
    if (!path) return
    const file = await outgoingFile(this.box.addr(t.id), path, job && phoneFor(job)?.id)
    // A stop, logout or session change can race the asynchronous read.
    if (!this.ready(agentOf(t)) || (job && job !== this.data.active[t.id]))
      throw Error('请求已失效')
    await this.box.share(t, file)
  }
  private async tool(t: Thread, job: Job, p: Json, reply: Respond, requestId?: string | number) {
    const result = (value: unknown, success = true) =>
      reply({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] })
    try {
      if (p.tool === 'studio_send_message') {
        // The owner and thread are host-selected, including scheduled runs.
        if (!p.arguments || Object.keys(p.arguments).some(key => key !== 'text'))
          throw Error('只允许指定消息正文')
        const delivery = await this.sendMessage(t, p.arguments.text)
        return result(delivery, delivery.status !== 'failed')
      }
      if (p.tool === 'studio_send_file') {
        if (job.scheduleId || (job.origin && !same(job.origin.from, phone))) throw Error('不允许自动转发附件')
        const name = p.arguments?.name
        if (typeof name !== 'string' || !name.trim()) throw Error('缺少文件名')
        // Some models call the send tool immediately after generation.
        // Coalesce only the exact automatic delivery in this turn. A later
        // explicit request can resend, and pending does not mean accepted.
        const image = agentOf(t) === 'codex' && generatedImageName(t.threadId, name, this.codexHome)
        const sync = image && t.items.find(i => i.jobId === job.id && i.generated?.name === image)?.generated
        if (sync && sync.delivery === 'queued') return result('图片已排队同步至 MaiChat，尚未确认送达')
        if (sync && sync.delivery === 'accepted') return result('图片已同步至 MaiChat')
        await this.share(t, name, job)
        return result('已发送到 MaiChat')
      }
      if (p.tool === 'studio_session_fork') {
        if (job.scheduleId || (job.origin && !same(job.origin.from, phone))) throw Error('协作和定时任务不可创建分支')
        if (p.arguments?.operation === 'list') {
          const points = forkPoints(t, this.agents.forThread(t)?.runtime.tipOnly)
          return result(t.items.filter(i => points.has(i.id)).slice(-20)
            .map(i => ({ message: i.id, text: i.text.slice(0, 100) })))
        }
        if (p.arguments?.operation !== 'create') throw Error('请选择分支操作')
        const id = await this.fork(t, p.arguments.message)
        return result({ id, name: this.thread(id).name })
      }
      if (p.tool === 'studio_session_list') return result(this.box.contacts().filter((c) => c.id !== t.id))
      if (p.tool === 'studio_session_inbox')
        return result(t.items.filter((x) => x.kind === 'peer').slice(-20))
      if (p.tool === 'studio_schedule') {
        // Schedules are scoped to the invoking session. A delegated or
        // unattended run cannot grant itself a persistent background task.
        if (job.scheduleId || (job.origin && !same(job.origin.from, phone)))
          throw Error('协作和定时任务不可管理定时任务')
        if (p.arguments?.operation === 'list') {
          // Preserve the first JSON result for callers on older tool schemas.
          return reply({ success: true, contentItems: [
            { type: 'inputText', text: JSON.stringify(t.schedules ?? []) },
            { type: 'inputText', text: scheduleHelp }
          ] })
        }
        const request = scheduleToolRequest(p.arguments)
        const proposed = prepareSchedule(t, request, Date.now())
        const prior = t.schedules?.find((x) => x.id === proposed.id)
        const description = describeSchedule(request.operation, proposed)
        const id = JSON.stringify([t.id, requestId])
        const prompt: Prompt = {
          id,
          label: description.label,
          approval: {
            reason: description.reason, confirmLabel: description.confirmLabel,
            schedule: request.operation === 'create' || request.operation === 'update'
              ? specification(proposed) : undefined
          }
        }
        const decide: Respond = (value) => {
          if ((value as Json)?.decision !== 'accept') return result('用户已拒绝', false)
          try {
            if (this.data.active[t.id] !== job || (prior && !t.schedules?.includes(prior)))
              throw Error('请求已过期')
            const edit = (value as Json).schedule
            const task = this.schedule(t, edit ? { ...request, ...edit } : request, agentOf(t))
            result({ operation: request.operation, ...task, display: scheduleLabel(task) })
          } catch (e) {
            result(errorMessage(e), false)
          }
        }
        this.addPrompt(t, job, prompt, decide)
        const owner = phoneFor(job)
        const im = this.self.im
        const ref = this.callbacks.get(id)
        if (owner && ref && im?.transport === 'maiim' && im.grant_id && im.expires > Date.now()) {
          // Reuse normal owner commentary, including multipart delivery. Keep
          // the proposed instructions literal even when they include Markdown.
          const code = randomBytes(6).toString('hex')
          const fence = '`'.repeat(Math.max(3, ...(description.reason.match(/`+/g) ?? []).map(s => s.length + 1)))
          const text = [description.label, fence, description.reason, fence, '',
            '仅在当前会话运行。10 分钟内回复以下任一项，或在 MaiStudio 编辑并确认。',
            '', '`确认定时任务 ' + code + '`', '', '`拒绝定时任务 ' + code + '`'].join('\n')
          ref.scheduleReply = { code, until: Date.now() + 600000, grant: im.grant_id }
          job.commentarySeq = (job.commentarySeq ?? 0) + 1
          this.box.publish(owner, snapshot(t.id, owner.id, textPart(publicItemId(owner, id), text), job.commentarySeq))
        }
        return
      }
      if (p.tool !== 'studio_session_send' || job.scheduleId || (job.origin && !same(job.origin.from, phone)))
        throw Error('不允许自动转发协作任务')
      const a = p.arguments
      if (!checkText(a?.text)) throw Error('消息为空或过长')
      result(await this.box.send(t, { device: a.device, session: a.id }, a.text))
    } catch (e) {
      result(errorMessage(e), false)
    }
  }
  receive(method: string, p: Json, reply?: Respond, requestId?: string | number, agent: AgentId = 'codex') {
    const t = this.data.threads.find(x => agentOf(x) === agent && x.threadId && x.threadId === p.threadId)
    if (t && !this.closed) {
      if (method === 'thread/options/updated') {
        if (p.modelLabel && t.modelLabel !== p.modelLabel) {
          t.modelLabel = p.modelLabel
          this.persist()
        } else this.notify()
        return
      }
      if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
        t.goal = method === 'thread/goal/updated' ? p.goal : undefined
        this.persist()
        return
      }
      if (method === 'turn/started' && !this.data.active[t.id] && t.goal?.status === 'active' && p.turn?.id) {
        this.data.active[t.id] = { id: randomUUID(), text: t.goal.objective, turn: p.turn.id }
        t.status = 'running'
        t.task = t.goal.objective
        this.live.set(this.data.active[t.id], { mode: this.approvals.get(t.id) ?? 'ask' })
        this.startRun(t, this.data.active[t.id])
        this.persist()
      }
    }
    const job = t && this.data.active[t.id]
    if (!t || !job || this.closed) {
      reply?.(null, true)
      return
    }
    if (method === 'turn/started' && p.turn?.id) this.bindTurn(t, job, p.turn.id)
    if (method === 'serverRequest/resolved') {
      this.removePrompt(t, JSON.stringify([t.id, p.requestId]))
      this.persist()
      return
    }
    const turnId = p.turnId ?? p.turn?.id
    const retry = this.retrying.get(t.id)
    // Codex 0.179 sends the transport change as a thread warning without
    // a turn ID. It can refine an ongoing reconnect, never start one.
    if (method === 'warning' && retry?.phase === 'stream' && job.turn &&
        (turnId == null || turnId === job.turn) &&
        typeof p.message === 'string' && p.message.startsWith('Falling back from WebSockets to HTTPS transport.')) {
      this.retrying.set(t.id, { phase: 'https', since: retry.since })
      this.notify()
      return
    }
    if (!job.turn || job.turn !== turnId) {
      reply?.(null, true)
      return
    }
    // Codex owns the retry. Only update the display, never resend the input.
    if (method === 'error' && p.willRetry === true) {
      this.retrying.set(t.id, retryStatus(p.error, retry))
      this.notify()
      return
    }
    if (method.startsWith('item/') && this.retrying.delete(t.id)) this.notify()
    if (reply) {
      if (method === 'item/tool/call') {
        void this.tool(t, job, p, reply, requestId)
        return
      }
      const id = JSON.stringify([t.id, requestId])
      let prompt: Prompt
      if (method === 'item/tool/requestUserInput')
        prompt = { id, label: '需要你的回复', questions: p.questions }
      else if (
        ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)
      ) {
        const isFile = method === 'item/fileChange/requestApproval'
        const action = isFile
          ? '批准文件变更？'
          : p.kind === 'writeStdin'
            ? '允许向进程写入？'
            : '允许执行命令？'
        // Keep the exact command (including the shell wrapper) available for review.
        prompt = {
          id,
          label: action,
          approval: {
            command: p.command ?? undefined,
            cwd: p.cwd ?? undefined,
            reason: p.reason ?? undefined,
            networkHost: p.networkApprovalContext?.host,
            grantRoot: p.grantRoot ?? undefined
          }
        }
      } else if (method === 'item/permissions/requestApproval') {
        reply({ permissions: {}, scope: 'turn' })
        return
      } else {
        reply(null, true)
        return
      }
      this.addPrompt(t, job, prompt, reply, method === 'item/commandExecution/requestApproval' &&
        !p.localOnly && !p.networkApprovalContext && !p.grantRoot && !p.additionalPermissions &&
        (!p.kind || p.kind === 'command') && typeof p.command === 'string' &&
        (!p.availableDecisions || (Array.isArray(p.availableDecisions) &&
          p.availableDecisions.includes('accept') && p.availableDecisions.includes('decline'))))
      return
    }
    if (method === 'turn/completed') {
      // Use the kernel's elapsed time, not a sum of parallel command durations.
      // Keep it on one activity item so it survives a restart without a new chat row.
      const duration = p.turn.durationMs
      if (Number.isFinite(duration) && duration >= 0) {
        const first = t.items.find(
          (x) => (x.kind === 'command' || x.kind === 'tool') && x.id.startsWith(job.id + '/')
        )
        if (first) {
          first.turnDurationMs = duration
          this.track(t, first)
        }
      }
      const status =
        p.turn.status === 'completed'
          ? 'completed'
          : p.turn.status === 'interrupted'
            ? 'interrupted'
            : 'failed'
      this.finish(t, status, p.turn.error?.message, p.turn.error?.codexErrorInfo)
      return
    }
    if (method === 'turn/plan/updated') {
      t.plan = p.plan
      this.changed()
      return
    }
    if (method === 'thread/tokenUsage/updated') {
      const usage = p.tokenUsage
      if (usage?.modelContextWindow > 0) {
        t.context = Math.round((100 * usage.last.totalTokens) / usage.modelContextWindow)
        this.changed()
      }
      return
    }
    // A retry can abandon a streamed agent item and finish under another ID.
    // Only item/completed carries the authoritative body. Keep partial text
    // out of workspace snapshots, disk and the final IM receipt.
    if (method === 'item/agentMessage/delta') return
    // Split a multi-file patch before assigning timeline identities. Neither
    // a file attachment nor a tool that merely sends a file enters this path.
    if (p.item?.type === 'fileChange' && (method === 'item/started' || method === 'item/completed')) {
      const files = patches(t.cwd, p.item.changes)
      if (files.length) {
        for (const file of files) this.recordItem(t, job, method, p, file)
        return
      }
      if (!Array.isArray(p.item.changes) || !p.item.changes.length ||
          p.item.changes.some((c: Json) => typeof c?.path !== 'string' || typeof c.diff !== 'string')) return
    }
    this.recordItem(t, job, method, p)
  }
  private recordItem(t: Thread, job: Job, method: string, p: Json, patch?: Patch) {
    const raw = p.item
    const native = raw?.id ?? p.itemId
    if (!native) return
    const id = patch ? JSON.stringify([native, patch.key]) : native
    const uid = job.id + '/' + id
    const prior = t.items.find((x) => x.id === uid)
    // Replayed starts and late deltas cannot revive an immutable completion.
    if (prior?.status && !['inProgress', 'running', 'pending'].includes(prior.status)) return
    // An image completion is a local artifact, not an assistant answer.
    // Store only the scoped reference, never the base64 result or prompt.
    if (method === 'item/completed' && raw?.type === 'imageGeneration' && raw.status === 'completed') {
      if (agentOf(t) !== 'codex') return
      const name = generatedImageName(t.threadId, raw.savedPath, this.codexHome)
      if (name) {
        const image: Item = {
          id: uid, kind: 'assistant', source: 'codex', status: 'completed',
          text: '![生成的图片](' + name + ')', jobId: job.id, turnId: job.turn, generated: { name }
        }
        this.append(t, image)
        // Never upload arbitrary Markdown targets, a peer's output or
        // unattended job files. Only a native generation event qualifies.
        if (this.self.im?.transport === 'maiim' && !job.scheduleId && (!job.origin || same(job.origin.from, phone)))
          this.box.queueImage(t, image, phoneFor(job)?.id)
        else this.persist()
      }
      return
    }
    const origin = phoneFor(job)
    // Project the native completion once. The local timeline keeps additional
    // details. Only the public part is passed to the remote consumer.
    const partId = origin ? publicItemId(origin,id) : id
    const completed = method === 'item/completed'
    const part = !completed ? undefined : raw.type === 'agentMessage'
      ? textPart(partId,raw.text)
      : ['commandExecution','fileChange','dynamicToolCall','mcpToolCall','webSearch'].includes(raw.type)
        ? toolPart(partId,raw.type,raw) : undefined
    const reserve = () => {
      const positions = job.stepPositions ??= {}
      if (!Object.hasOwn(positions, uid)) {
        job.commentarySeq = (job.commentarySeq ?? 0) + 1
        positions[uid] = job.commentarySeq
      }
      return positions[uid]
    }
    let next: Item | undefined
    if (method === 'item/commandExecution/outputDelta') {
      next = { id: uid, kind: 'command', title: prior?.title, text: limit((prior?.text ?? '') + p.delta) }
    } else if (method === 'item/started' || method === 'item/completed') {
      const done = method === 'item/completed'
      const failedTool = part?.kind === 'tool' && part.state === 'error'
      const fallback = patch && part?.kind === 'tool' ? part.state : 'completed'
      const status = done ? (failedTool ? 'failed' : raw.status ?? fallback) : 'inProgress'
      if (raw.type === 'agentMessage') {
        if (origin && !done && (raw.phase === 'commentary' || raw.phase === 'partial_answer')) reserve()
        if (!done || status !== 'completed' || !raw.text?.trim() ||
            (raw.moderation?.display && raw.moderation.display.mode !== 'show')) return
        // Public intermediate text is queued below. Only a terminal answer
        // (or an older provider's unphased answer) supplies the IM result.
        if (raw.phase == null || raw.phase === 'final_answer') job.answer = raw.text
        // Chat history keeps the whole message. Only tool previews are capped.
        if (part?.kind !== 'text') return
        next = { id: uid, kind: 'assistant', text: part.text, phase: raw.phase ?? undefined, status }
      } else if (raw.type === 'commandExecution') {
        next = {
          id: uid,
          kind: 'command',
          title: raw.command ?? prior?.title,
          // The command may contain several actions. Keep the complete shell
          // text once and use only structured metadata for the short labels.
          commandActions:
            raw.commandActions?.map(({ type, name, path, query }: Json) => ({ type, name, path, query })) ??
            prior?.commandActions,
          status,
          text: limit(raw.aggregatedOutput ?? prior?.text ?? '')
        }
      } else if (patch) {
        next = {
          id: uid, kind: 'diff', title: basename(patch.file.path), paths: [patch.file.path],
          file: patch.file, status, text: patch.text, truncated: patch.truncated
        }
      } else if (raw.type === 'fileChange') {
        // Legacy untyped events retain their local path-prefixed body.
        next = {
          id: uid,
          kind: 'diff',
          title: raw.changes.length === 1 ? basename(raw.changes[0].path) : '文件变更',
          paths: raw.changes.map((c: Json) => c.path),
          status,
          text: limit(raw.changes.map((x: Json) => x.path + '\n' + x.diff).join('\n'))
        }
      } else if (raw.type === 'plan')
        next = { id: uid, kind: 'plan', title: '执行计划', status, text: raw.text }
      else if (['mcpToolCall', 'dynamicToolCall', 'webSearch'].includes(raw.type)) {
        next = {
          id: uid,
          kind: 'tool',
          title: raw.tool || raw.query || raw.type,
          status,
          text: limit(JSON.stringify(raw.result ?? raw.contentItems ?? raw.arguments ?? {}, null, 2))
        }
      }
    }
    if (next) {
      if (next.kind === 'command' || next.kind === 'tool') {
        // A plan can advance while a command is still running.
        next.step = prior ? prior.step : t.plan?.find((x) => x.status === 'inProgress')?.step
        if (raw?.durationMs != null) next.durationMs = raw.durationMs
      }
      // Preserve the first event time as deltas and the final snapshot replace one another.
      next.timestamp = prior?.timestamp ?? p.startedAtMs ?? Date.now()
      const publicTool = next.kind === 'command' || next.kind === 'diff' || next.kind === 'tool'
      const publicText = next.kind === 'assistant' && next.status === 'completed' &&
        (next.phase === 'commentary' || next.phase === 'partial_answer')
      const localEdit = patch?.publishable && !job.origin && !job.scheduleId && this.self.im
      const seq = (origin && (publicTool || publicText)) || localEdit ? reserve() : undefined
      next.source = agentOf(t)
      next.jobId = job.id
      next.turnId = job.turn
      next.scheduleId = job.scheduleId
      if (prior) this.track(t, Object.assign(prior, next))
      else this.append(t, next)
      // Report only transitions for the originating phone. Parallel tools
      // share one activity clock, without command text, output or native IDs.
      if (origin && publicTool && (method === 'item/started' || completed)) {
        const another = t.items.some(item => item.jobId === job.id && item.id !== uid &&
          (item.kind === 'command' || item.kind === 'diff' || item.kind === 'tool') &&
          item.status === 'inProgress')
        if (!another && !completed && !prior) this.box.progress(origin, { state: 'item', kind: 'tool' })
        if (!another && completed && prior) this.box.progress(origin, { state: 'running' })
      }
      // The relay may archive a bounded detail after accepting its summary.
      // Only the matching owner grant can ever resolve the public item ID.
      const grant = this.self.im?.grant_id
      if (origin && seq && part?.kind === 'tool' && next.kind === 'command' &&
          completed && grant && this.self.im?.transport === 'maiim') {
        this.commandDetails.remember({ device: this.self.device, grant, session: t.id,
          turn: origin.id, item: part.id }, next.title ?? '', raw.aggregatedOutput ?? next.text)
      }
      const sent = next.kind === 'assistant' && this.deliveries.get(job)?.get(next.text)?.explicit
      // Publish one immutable step per completed native item, never a delta.
      // A premature completion with an active status cannot produce a file
      // snapshot. The shared wire declaration permits only terminal states.
      if (patch?.publishable && seq && part?.kind === 'tool' &&
          part.state !== 'pending' && part.state !== 'running' && (origin || localEdit)) {
        const turn = origin?.id ?? 'desktop-' + (job.desktopReplyId ?? job.id)
        const item = publicItemId({ to: this.box.addr(t.id), id: turn }, id)
        // FC1 does not carry command-only attributes such as exitCode.
        const step = snapshot(t.id, turn, {
          kind: 'tool', tool: 'fileChange', created: 0, id: item, state: part.state, file: patch.file
        }, seq)
        // Bind before committing the batch so a retry after restart can be
        // served. Rejected/failed patches never grant access to their bodies.
        if (part.state === 'completed' && grant && this.self.im?.transport === 'maiim') {
          next.fileRef = fileRef({ device: this.self.device, grant, session: t.id, turn, item })
          if (prior) prior.fileRef = next.fileRef
        }
        if (origin) this.box.publish(origin, step)
        else this.box.desktopFile(step)
      } else if (origin && seq && part && !sent) {
        const delivery = this.box.publish(origin, snapshot(origin.to.session, origin.id, part, seq))
        if (publicText) this.rememberText(job, next.text, delivery)
      }
      // Locally generated public text must survive an offline owner. Only
      // completed assistant text crosses this path. Structured file changes
      // above have a separate route. A phone follow-up already owns the
      // reply, even if the job was initially submitted on this machine.
      if (!origin && (!job.origin || job.origin.from.device === this.self.device) &&
          next.kind === 'assistant' && completed && this.self.im && !sent &&
          (publicText || next.phase == null || next.phase === 'final_answer')) {
        // The relay reserves one terminal slot per desktop reply. Keep all
        // parts together, then start a new group for any subsequent output.
        // Retries use the original packets already saved in the outbox.
        const replyId = job.desktopReplyId ?? job.id
        deliveryLog(publicText ? 'intermediate' : 'final', { job: job.id, group: 'desktop-' + replyId })
        if (!publicText) job.desktopReplyId = randomUUID()
        const delivery = this.box.desktopText(t.id, replyId, reserve(), next.text, publicText ? id : undefined)
        this.rememberText(job, next.text, delivery)
      }
      // A completed message is durable even if the process stops before turn/completed.
      if (method === 'item/completed') this.persist()
      else this.changed()
    }
  }
}
