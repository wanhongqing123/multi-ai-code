import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { Identity } from './auth'
import type { Json, Respond, Server } from './codex'
import { Mailbox, mail, type Mail } from './mailbox'
import { checkText, contactAddress, phone, same, tools, type Packet } from './protocol'
import type { Thread, Status, Prompt, Item, Action, Model, ApprovalMode } from './types'

type Job = { id: string; text: string; origin?: Packet; turn?: string; answer?: string }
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

// Business session IDs survive resume and are the only external addresses.
// Every model notification is resolved by the native thread ID, never by cwd.
export class Studio {
  models: Model[] = []
  // Approval choices are local to this process, never restored from a
  // workspace file, IM packet, or model tool argument.
  readonly approvals = new Map<string, ApprovalMode>()
  readonly box: Mailbox
  private loaded = new Set<string>()
  private callbacks = new Map<string, { thread: Thread; reply: Respond; prompt: Prompt }>()
  private starting = new Set<string>()
  private closed = false
  private scheduled?: NodeJS.Timeout
  private server?: Server
  constructor(
    readonly self: Identity,
    readonly data: State,
    private save: (s: State) => void,
    private notify: () => void
  ) {
    this.box = new Mailbox(
      self,
      data.mail,
      data.threads,
      () => this.persist(),
      (p) => {
        const t = this.thread(p.to.session)
        this.enqueue(t, { id: randomUUID(), text: p.text, origin: p })
      },
      notify
    )
    // Crash recovery is deliberately at-most-once for a submitted turn. Never
    // replay shell side effects when the final receipt could have been lost.
    for (const t of data.threads) {
      t.prompts = []
      if (data.active[t.id]) this.finish(t, 'interrupted', '上次连接中断，请先核对结果')
    }
  }
  attach(server: Server) {
    this.server = server
    for (const t of this.data.threads) void this.pump(t)
  }
  close() {
    this.closed = true
    clearTimeout(this.scheduled)
    this.box.close()
    this.server?.close()
    this.callbacks.clear()
    this.save(this.data)
  }
  disconnect(reason: string) {
    if (this.closed) return
    this.server = undefined
    this.loaded.clear()
    this.approvals.clear()
    for (const t of this.data.threads) if (this.data.active[t.id]) this.finish(t, 'interrupted', reason)
  }
  private persist() {
    if (this.closed) return
    clearTimeout(this.scheduled)
    this.scheduled = undefined
    this.save(this.data)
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
  create(cwd: string, name: string) {
    const id = randomUUID()
    this.data.threads.unshift({
      id,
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
  private enqueue(t: Thread, job: Job) {
    this.data.queues[t.id].push(job)
    const from = job.origin?.from
    t.items.push({
      kind: 'user',
      id: job.id,
      text: job.text,
      title: from ? this.box.label(from) : undefined,
      status: '排队中'
    })
    this.persist()
    void this.pump(t)
  }
  async input(t: Thread, text: string) {
    if (this.closed || !this.server) throw Error('请先连接 Codex')
    if (!checkText(text)) throw Error('请发送 1 到 8000 字节的文本')
    const active = this.data.active[t.id]
    // Local input may steer its own turn. IM inputs each get a separate job:
    // merging senders into one turn would lose reply attribution.
    if (!active?.turn || active.origin || t.prompts.length || this.data.queues[t.id].length) {
      this.enqueue(t, { id: randomUUID(), text })
      return
    }
    const id = randomUUID()
    const item: Item = { id, text, kind: 'user', status: '提交中' }
    t.items.push(item)
    this.persist()
    try {
      await this.server.call('turn/steer', {
        threadId: t.threadId,
        expectedTurnId: active.turn,
        clientUserMessageId: id,
        input: [{ type: 'text', text }]
      })
      item.status = ''
    } catch (e) {
      item.status = '未确认'
      throw e
    } finally {
      this.persist()
    }
  }
  private async pump(t: Thread) {
    const s = this.server
    const q = this.data.queues[t.id]
    if (!s || this.closed || this.starting.has(t.id) || this.data.active[t.id] || !q?.length) return
    this.starting.add(t.id)
    const job = q.shift()!
    this.data.active[t.id] = job
    t.status = 'starting'
    t.plan = []
    t.task = job.text.slice(0, 100)
    t.updated = Date.now()
    this.persist()
    try {
      const opts = { cwd: t.cwd, model: t.model, sandbox: 'workspace-write', approvalPolicy: 'on-request' }
      if (!this.loaded.has(t.id)) {
        const r = t.threadId
          ? await s.call('thread/resume', { ...opts, threadId: t.threadId, excludeTurns: true })
          : await s.call('thread/start', { ...opts, dynamicTools: tools })
        if (this.closed || this.data.active[t.id] !== job) return
        const id = r.thread?.id
        if (
          !id ||
          (t.threadId && id !== t.threadId) ||
          this.data.threads.some((other) => other !== t && other.threadId === id)
        )
          throw Error('Codex 会话标识不匹配')
        t.threadId = id
        t.model = t.model || r.model
        t.effort = t.effort || r.reasoningEffort
        this.loaded.add(t.id)
        this.persist()
      }
      const from = job.origin?.from
      const text =
        from && !same(from, phone)
          ? '[协作消息 · ' + from.device + '/' + from.session + ']\n' + job.text
          : job.text
      // The upstream turn API retains overrides. Explicitly restore all three
      // settings for IM/collaboration jobs and for a return to the default.
      const mode = job.origin ? 'ask' : (this.approvals.get(t.id) ?? 'ask')
      const result = await s.call('turn/start', {
        approvalPolicy: mode === 'full' ? 'never' : 'on-request',
        approvalsReviewer: mode === 'review' ? 'auto_review' : 'user',
        sandboxPolicy:
          mode === 'full'
            ? { type: 'dangerFullAccess' }
            : {
                type: 'workspaceWrite',
                writableRoots: [],
                networkAccess: false,
                excludeTmpdirEnvVar: false,
                excludeSlashTmp: false
              },
        threadId: t.threadId,
        model: t.model,
        effort: t.effort,
        clientUserMessageId: job.id,
        input: [{ type: 'text', text }]
      })
      if (this.data.active[t.id] !== job || this.closed) return
      if (!result.turn?.id || (job.turn && job.turn !== result.turn.id)) throw Error('Codex 轮次标识不匹配')
      job.turn = result.turn.id
      if (!t.prompts.length) t.status = 'running'
      const item = t.items.find((x) => x.id === job.id)
      if (item) item.status = ''
      this.persist()
    } catch (e) {
      if (this.data.active[t.id] === job && !this.closed) this.finish(t, 'failed', errorMessage(e))
    } finally {
      this.starting.delete(t.id)
      if (!this.closed && this.server === s && !this.data.active[t.id]) void this.pump(t)
    }
  }
  private finish(t: Thread, status: Status, reason?: string) {
    const job = this.data.active[t.id]
    if (!job) return
    delete this.data.active[t.id]
    for (const p of t.prompts) this.callbacks.delete(p.id)
    t.prompts = []
    t.status = status
    t.updated = Date.now()
    const item = t.items.find((x) => x.id === job.id)
    if (item) item.status = ''
    if (reason) t.items.push(note(reason))
    if (job.origin)
      this.box.finish(
        job.origin,
        status === 'completed' ? job.answer || '已完成' : '任务未完成',
        status !== 'completed'
      )
    this.persist()
    void this.pump(t)
  }
  async handle(action: Extract<Action, { id: string }>) {
    const t = this.thread(action.id)
    switch (action.type) {
      case 'rename':
        t.name = label(action.name)
        this.persist()
        this.box.catalogChanged()
        break
      case 'approvalMode': {
        if (!['ask', 'review', 'full'].includes(action.mode)) throw Error('未知的审批模式')
        if (this.data.active[t.id] || this.data.queues[t.id].length) throw Error('请等待会话空闲')
        this.approvals.set(t.id, action.mode)
        this.notify()
        break
      }
      case 'configure': {
        const option = this.models.find((m) => m.id === action.model)
        if (!option || (action.effort && !option.efforts.includes(action.effort)))
          throw Error('模型选项不可用')
        if (this.data.active[t.id]) throw Error('请等待本轮任务结束')
        t.model = option.id
        t.effort = action.effort || undefined
        this.persist()
        break
      }
      case 'input':
        await this.input(t, action.text)
        break
      case 'stop': {
        const job = this.data.active[t.id]
        if (!this.server || !job?.turn) throw Error('当前没有可中断的任务')
        await this.server.call('turn/interrupt', { threadId: t.threadId, turnId: job.turn })
        break
      }
      case 'send':
        await this.box.send(t, contactAddress(action.contact), action.text)
        break
      case 'reply': {
        const ref = this.callbacks.get(action.prompt)
        if (!ref || ref.thread !== t) throw Error('请求已过期')
        const questions = ref.prompt.questions
        if (questions) {
          const answers = Object.fromEntries(
            questions.map((q) => [q.id, { answers: [action.answers?.[q.id] ?? ''] }])
          )
          ref.reply({ answers: action.allow ? answers : {} })
        } else ref.reply({ decision: action.allow ? 'accept' : 'decline' })
        this.removePrompt(t, ref.prompt.id)
        this.persist()
      }
    }
  }
  private removePrompt(t: Thread, id: string) {
    if (this.callbacks.get(id)?.thread !== t) return
    this.callbacks.delete(id)
    t.prompts = t.prompts.filter((p) => p.id !== id)
    if (this.data.active[t.id])
      t.status = t.prompts.length ? (t.prompts[0].questions ? 'question' : 'approval') : 'running'
  }
  private async tool(t: Thread, job: Job, p: Json, reply: Respond) {
    const result = (value: unknown, success = true) =>
      reply({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] })
    try {
      if (p.tool === 'studio_session_list') return result(this.box.contacts().filter((c) => c.id !== t.id))
      if (p.tool === 'studio_session_inbox')
        return result(t.items.filter((x) => x.kind === 'peer').slice(-20))
      if (p.tool !== 'studio_session_send' || (job.origin && !same(job.origin.from, phone)))
        throw Error('不允许自动转发协作任务')
      const a = p.arguments
      if (!checkText(a?.text)) throw Error('消息为空或过长')
      result(await this.box.send(t, { device: a.device, session: a.id }, a.text))
    } catch (e) {
      result(errorMessage(e), false)
    }
  }
  receive(method: string, p: Json, reply?: Respond, requestId?: string | number) {
    const t = this.data.threads.find((x) => x.threadId && x.threadId === p.threadId)
    const job = t && this.data.active[t.id]
    if (!t || !job || this.closed) {
      reply?.(null, true)
      return
    }
    if (method === 'turn/started' && !job.turn) {
      job.turn = p.turn?.id
      this.box.progress(job.origin, { state: 'running', turnId: job.turn })
    }
    if (method === 'serverRequest/resolved') {
      this.removePrompt(t, JSON.stringify([t.id, p.requestId]))
      this.persist()
      return
    }
    const turnId = p.turnId ?? p.turn?.id
    if (!job.turn || job.turn !== turnId) {
      reply?.(null, true)
      return
    }
    if (reply) {
      if (method === 'item/tool/call') {
        void this.tool(t, job, p, reply)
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
        prompt = { id, label: [action, p.command, p.cwd, p.reason].filter(Boolean).join('\n') }
      } else if (method === 'item/permissions/requestApproval') {
        reply({ permissions: {}, scope: 'turn' })
        return
      } else {
        reply(null, true)
        return
      }
      this.box.progress(job.origin, { state: prompt.questions ? 'question' : 'approval', turnId })
      this.callbacks.set(id, { reply, prompt, thread: t })
      t.prompts.push(prompt)
      t.status = t.prompts[0].questions ? 'question' : 'approval'
      this.persist()
      return
    }
    if (method === 'turn/completed') {
      const status =
        p.turn.status === 'completed'
          ? 'completed'
          : p.turn.status === 'interrupted'
            ? 'interrupted'
            : 'failed'
      this.finish(t, status, p.turn.error?.message)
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
    const raw = p.item
    const id = raw?.id ?? p.itemId
    if (!id) return
    const uid = job.id + '/' + id
    const prior = t.items.find((x) => x.id === uid)
    let next: Item | undefined
    if (method === 'item/agentMessage/delta' || method === 'item/commandExecution/outputDelta') {
      if (prior?.status === 'completed') return
      const kind = method === 'item/agentMessage/delta' ? 'assistant' : 'command'
      next = { id: uid, kind, title: prior?.title, text: limit((prior?.text ?? '') + p.delta) }
    } else if (method === 'item/started' || method === 'item/completed') {
      const done = method === 'item/completed'
      const status = done ? (raw.status ?? 'completed') : 'inProgress'
      if (raw.type === 'agentMessage') {
        const text = raw.text || prior?.text || ''
        if (done && raw.phase !== 'commentary' && text) job.answer = text
        next = { id: uid, kind: 'assistant', text: limit(text), status }
      } else if (raw.type === 'commandExecution') {
        const explored = raw.commandActions?.filter((a: Json) =>
          ['read', 'listFiles', 'search'].includes(a.type)
        )
        const title = explored?.length ? '探索 · ' + raw.command : raw.command
        next = {
          id: uid,
          kind: 'command',
          title,
          status,
          text: limit(raw.aggregatedOutput ?? prior?.text ?? '')
        }
      } else if (raw.type === 'fileChange') {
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
      // Preserve the first event time as deltas and the final snapshot replace one another.
      next.timestamp = prior?.timestamp ?? p.startedAtMs ?? Date.now()
      if (method === 'item/completed' && ['command', 'diff', 'tool', 'plan'].includes(next.kind)) {
        this.box.progress(job.origin, {
          state: 'item',
          turnId,
          itemId: id,
          kind: next.kind,
          status: next.status
        })
      }
      if (prior) Object.assign(prior, next)
      else t.items.push(next)
      this.changed()
    }
  }
}
