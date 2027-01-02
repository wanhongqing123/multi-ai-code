import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { structuredPatch, formatPatch } from 'diff'
import { AgentMcp, type ToolSession } from './agentMcp'
import type { AgentEvent, AgentRuntime, Steer, Turn } from './agent'
import { configIds, modelName, readSettings } from './acpSettings'
import type { SessionSettings, SettingKey } from './types'
import type { Json } from './codex'

type Pending = { resolve(value: Json): void; reject(error: Error): void }
type Run = {
  id: string
  text: string
  tools: Map<string, Json>
  pending: number
  status?: string
  cancelling?: boolean
}
const expired = 'Google 登录已失效，请重新连接'
const unavailable = 'Antigravity 连接已中断'

// Only explicit ACP diffs from completed tools become file cards. Never
// reconstruct a change by reading the current contents of an agent-supplied path.
function patches(content: Json[]) {
  return content.flatMap(({ type, path, oldText, newText }) => {
    if (type !== 'diff' || typeof path !== 'string' || typeof newText !== 'string') return []
    if (oldText == null) return [{ path, kind: { type: 'add' }, diff: newText }]
    if (typeof oldText !== 'string' || oldText === newText) return []
    const change = structuredPatch(path, path, oldText, newText, '', '', { timeout: 150 })
    if (!change) return []
    return [{ path, kind: { type: 'update' }, diff: formatPatch(change) }]
  })
}

// One ACP connection per MaiChat profile. Session IDs are private to this
// process. Never inherit credentials or configuration from another profile.
export function agentEnv(home: string) {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|pathext|systemroot|comspec|windir|temp|tmp|tmpdir|lang|lc_all|https?_proxy|no_proxy)$/i.test(key))
      env[key] = value
  }
  // Homebrew normally sets this in its shell wrapper. The host alone
  // manages upgrades when we launch the signed executable directly.
  return { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', HOME: home, USERPROFILE: home, APPDATA: home,
    LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home, XDG_DATA_HOME: home }
}

export class Antigravity implements AgentRuntime {
  readonly id = 'antigravity'
  readonly deferredSteer = true
  readonly tipOnly = true
  fork?: AgentRuntime['fork']
  private catalogs = new Map<string, SessionSettings>()
  audio = false
  steer?: AgentRuntime['steer']
  private child
  private pending = new Map<number, Pending>()
  private runs = new Map<string, Run>()
  private sessions = new Map<string, ToolSession>()
  private mcp?: AgentMcp
  private sequence = 0
  private closed = false
  events?: AgentEvent

  constructor(exe: string, home: string, private lost: (message: string) => void) {
    this.child = spawn(exe, ['acp', '--process-per-session'], {
      cwd: home, env: agentEnv(home), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    })
    const stop = () => this.fail(unavailable)
    this.child.once('error', stop).once('exit', stop)
    this.child.stdin.on('error', stop)
    this.child.stdout.on('error', stop)
    createInterface({ input: this.child.stdout }).on('line', line => {
      if (this.closed) return
      try { this.read(JSON.parse(line)) } catch { stop() }
    })
  }

  private fail(reason: string) {
    if (this.closed) return
    this.close()
    this.lost(reason)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.mcp?.close()
    this.sessions.clear()
    this.catalogs.clear()
    this.runs.clear()
    for (const request of this.pending.values()) request.reject(Error(unavailable))
    this.pending.clear()
    this.child.stdin.end()
    this.child.kill()
  }

  private write(data: Json) {
    if (!this.closed) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  }

  private call(method: string, params: Json, timeout = 45000): Promise<Json> {
    if (this.closed) return Promise.reject(Error(unavailable))
    const id = ++this.sequence
    // A slow session/load must not tear down other concurrent chats.
    const timer = timeout ? setTimeout(() => {
      this.pending.get(id)?.reject(Error('连接超时，请重试'))
    }, timeout) : undefined
    return new Promise<Json>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ id, method, params })
    }).finally(() => {
      this.pending.delete(id)
      clearTimeout(timer)
    })
  }

  async check() {
    const info = await this.call('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'maistudio', version: '1' }
    })
    if (info.protocolVersion !== 1) throw Error('Antigravity 协议版本不兼容')
    // agy documents concurrent session/prompt steering from 1.5.0.
    // ACP has no standard steer flag. Keep unknown and older builds queued.
    const version = /^(\d+)\.(\d+)\.\d+/.exec((info.agentInfo ?? info.agent_info)?.version ?? '')
    this.steer = version && (+version[1] > 1 || (+version[1] === 1 && +version[2] >= 5))
      ? this.appendPrompt.bind(this) : undefined
    // Only pass HTTP servers to agents advertising this ACP transport.
    // The listener starts lazily when opening the first session after login.
    const capabilities = info.agentCapabilities ?? info.agent_capabilities
    const sessions = capabilities?.sessionCapabilities ?? capabilities?.session_capabilities
    // ACP forks the current tip. Studio checks the anchor before entering here.
    if (sessions?.fork) this.fork = (parent, _turn, cwd) => this.openNative(cwd, undefined, parent)
    this.audio = (capabilities?.promptCapabilities ?? capabilities?.prompt_capabilities)?.audio === true
    if ((capabilities?.mcpCapabilities ?? capabilities?.mcp_capabilities)?.http === true)
      this.mcp ??= new AgentMcp()
    // Do not launch a browser or create an empty session on automatic restore.
    try { await this.call('session/list', {}) }
    catch (error) {
      if ((error as Json).code !== -32000) throw error
      if (!info.authMethods?.some((m: Json) => m.id === 'oauth-personal')) throw Error('Google 登录不可用')
      return false
    }
    return true
  }

  async login() {
    await this.call('authenticate', { methodId: 'oauth-personal' }, 300000)
    await this.call('session/list', {})
  }

  async open({ cwd, threadId }: { cwd: string; threadId?: string }) {
    return this.openNative(cwd, threadId)
  }

  settings(id: string) { return this.catalogs.get(id) }

  async setSetting(sessionId: string, key: SettingKey, value: string) {
    const current = this.catalogs.get(sessionId)
    if (!Object.hasOwn(configIds, key) || !current?.[key]?.options.some(x => x.value === value))
      throw Error('当前会话不支持该选项')
    if (this.runs.has(sessionId)) throw Error('请在本轮结束后切换设置')
    const result = await this.call('session/set_config_option', { sessionId, configId: configIds[key], value })
    if (this.closed) throw Error(unavailable)
    if (Array.isArray(result.configOptions)) this.refresh(sessionId, readSettings(result, this.settings(sessionId)))
    if (this.settings(sessionId)?.[key]?.current !== value) throw Error('助手未确认该设置')
  }

  private refresh(threadId: string, settings: SessionSettings) {
    this.catalogs.set(threadId, settings)
    this.events?.('thread/options/updated', { threadId, modelLabel: modelName(settings) })
  }

  private async openNative(cwd: string, threadId?: string, parent?: string) {
    if (threadId && this.sessions.has(threadId)) return { id: threadId }
    const binding = await this.mcp?.register()
    try {
      const params = { cwd, mcpServers: binding ? [binding.config] : [] }
      const result = parent ? await this.call('session/fork', { ...params, sessionId: parent }) :
        threadId ? await this.call('session/load', { ...params, sessionId: threadId }) :
        await this.call('session/new', params)
      const id = threadId || result.sessionId
      if (!id || typeof id !== 'string' || this.closed || this.sessions.has(id)) throw Error('无法打开 Antigravity 会话')
      if (id === parent) throw Error('无法创建独立会话')
      const settings = readSettings(result, this.catalogs.get(id))
      this.catalogs.set(id, settings)
      // A parent grant must never silently authorize the new branch.
      if (parent && settings.mode?.current !== 'default') {
        try { await this.setSetting(id, 'mode', 'default') }
        catch (error) {
          this.catalogs.delete(id)
          throw error
        }
      }
      this.sessions.set(id, binding?.session ?? {})
      return { id, modelLabel: modelName(this.catalogs.get(id)!, result.models) }
    } catch (error) {
      binding?.revoke()
      throw error
    }
  }

  private prompt({ text, parts }: Pick<Turn, 'text' | 'parts'>) {
    const prompt: Json[] = text ? [{ type: 'text', text }] : []
    for (const part of parts ?? []) {
      if (part.type === 'text') prompt.push({ type: 'text', text: part.text })
      else {
        const media = /^data:([^;,]+);base64,(.+)$/.exec(part.url ?? '')
        if (!media || !['image', 'audio'].includes(part.type)) throw Error('Antigravity 不支持此附件')
        prompt.push({ type: part.type, mimeType: media[1], data: media[2] })
      }
    }
    return prompt
  }

  async start(input: Turn) {
    const { threadId } = input
    const session = this.sessions.get(threadId)
    if (!session || this.runs.has(threadId) || this.closed) throw Error('会话暂不可用')
    const prompt = this.prompt(input)
    const id = randomUUID()
    const run: Run = { id, text: '', tools: new Map(), pending: 1 }
    this.runs.set(threadId, run)
    if (this.events) session.turn = { events: this.events, threadId, turnId: id }
    // Binding the turn synchronously drains startup steers. Write the
    // initial prompt first so a follow-up cannot become the primary turn.
    void this.call('session/prompt', { sessionId: threadId, prompt }, 0).then(
      r => { run.status = r.stopReason === 'cancelled' ? 'interrupted' :
        r.stopReason === 'end_turn' ? 'completed' : 'failed' },
      () => { run.status = 'failed' }
    ).finally(() => this.settle(threadId, run))
    this.events?.('turn/started', { threadId, turn: { id } })
    return id
  }

  acceptsSteer(threadId: string, turnId: string) {
    const run = this.runs.get(threadId)
    return !!run && run.id === turnId && !run.cancelling && run.pending > 0
  }

  private async appendPrompt({ threadId, turnId, ...input }: Steer) {
    if (!this.acceptsSteer(threadId, turnId)) throw Error('当前轮次已结束')
    const run = this.runs.get(threadId)!
    const prompt = this.prompt(input)
    run.pending++
    try {
      const r = await this.call('session/prompt', { sessionId: threadId, prompt }, 0)
      if (r.stopReason !== 'end_turn') throw Error('追加未确认')
    } finally {
      this.settle(threadId, run)
    }
  }

  private settle(threadId: string, run: Run) {
    // Responses can arrive in any order. Let Studio record the last
    // acknowledgement before emitting the single shared terminal event.
    if (--run.pending || this.runs.get(threadId) !== run) return
    delete this.sessions.get(threadId)!.turn
    setImmediate(() => {
      if (this.runs.get(threadId) === run) this.finish(threadId, run.status ?? 'failed')
    })
  }

  async interrupt(sessionId: string, turnId: string) {
    const run = this.runs.get(sessionId)
    if (!run || run.id !== turnId || !run.pending || run.cancelling) return
    run.cancelling = true
    // Stop accepting new calls immediately, even before ACP acknowledges cancellation.
    delete this.sessions.get(sessionId)!.turn
    this.write({ method: 'session/cancel', params: { sessionId } })
  }

  private flush(threadId: string, run: Run, phase: string) {
    if (!run.text) return
    this.events?.('item/completed', { threadId, turnId: run.id,
      item: { id: randomUUID(), type: 'agentMessage', text: run.text, status: 'completed', phase } })
    run.text = ''
  }

  private finish(threadId: string, status: string) {
    const run = this.runs.get(threadId)
    if (!run) return
    if (status === 'completed') this.flush(threadId, run, 'final_answer')
    this.runs.delete(threadId)
    this.events?.('turn/completed', { threadId, turn: { id: run.id, status,
      error: status === 'failed' ? { message: 'Antigravity 未能完成本次请求' } : undefined } })
  }

  private read({ method, id, params, result, error }: Json) {
    if (!method) {
      const request = this.pending.get(id)
      if (!request) return
      if (!error) return request.resolve(result ?? {})
      request.reject(Object.assign(Error('Antigravity 请求失败'), { code: error.code }))
      if (error.code === -32000 && this.events) this.fail(expired)
      return
    }
    const threadId = params?.sessionId
    const run = this.runs.get(threadId)
    if (id != null) {
      if (method !== 'session/request_permission') {
        this.write({ id, error: { code: -32601, message: 'Unsupported method' } })
        return
      }
      // An approval is for this invocation only. Never select allow_always,
      // even when the provider lists it first or no one-time option exists.
      const once = params.options?.find((o: Json) => o.kind === 'allow_once')
      const answer = (v?: unknown) => {
        const allow = once && run && this.runs.get(threadId) === run && (v as Json)?.decision === 'accept'
        const outcome = allow ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' }
        this.write({ id, result: { outcome } })
      }
      if (!run || !once || !this.events) return answer()
      const tool = params.toolCall
      const raw = tool?.rawInput
      // ACP can supply a display title instead of the actual command.
      // Keep the title for desktop only. Never grant a remote action by title.
      const literal = typeof raw?.CommandLine === 'string' ? raw.CommandLine :
        typeof raw?.command === 'string' ? raw.command : undefined
      const command = literal || tool?.title
      if (!command || typeof command !== 'string') return answer()
      const approval = tool.kind === 'edit'
        ? 'item/fileChange/requestApproval' : 'item/commandExecution/requestApproval'
      this.events(approval, { threadId, turnId: run.id, command,
        localOnly: !literal || !['execute', 'terminal', undefined].includes(tool.kind),
        cwd: raw?.Cwd ?? raw?.cwd, reason: typeof raw?.toolSummary === 'string' ? raw.toolSummary : undefined }, answer, id)
      return
    }
    // session/load replays historical messages. Only a live prompt may
    // append items. Private thought chunks are never forwarded.
    if (method !== 'session/update' || !params.update) return
    const u = params.update
    // Session metadata can arrive between turns, independently of prompt output.
    const state = this.settings(threadId)
    if (state && u.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions))
      return this.refresh(threadId, readSettings(u, state))
    if (state && u.sessionUpdate === 'current_mode_update' && state.mode) {
      const mode = state.mode.options.some(x => x.value === u.currentModeId)
        ? { ...state.mode, current: u.currentModeId } : undefined
      return this.refresh(threadId, { ...state, mode })
    }
    if (state && u.sessionUpdate === 'usage_update' && Number.isFinite(u.used) && u.used >= 0 &&
        Number.isFinite(u.size) && u.size > 0)
      return this.refresh(threadId, { ...state, context: Math.min(100, Math.round(100 * u.used / u.size)) })
    if (!run) return
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') run.text += u.content.text
    if (!['tool_call', 'tool_call_update'].includes(u.sessionUpdate)) return
    this.flush(threadId, run, 'commentary')
    const tool = { ...run.tools.get(u.toolCallId), ...u }
    run.tools.set(u.toolCallId, tool)
    const done = ['completed', 'failed'].includes(tool.status)
    const contentItems = tool.content?.flatMap((block: Json) =>
      block.type === 'content' && block.content?.type === 'text' ? [block.content] : [])
    const item = { id: tool.toolCallId, type: 'dynamicToolCall', tool: tool.title || 'Antigravity', contentItems,
      status: done ? tool.status : 'inProgress', success: tool.status === 'completed' }
    this.events?.(done ? 'item/completed' : 'item/started', { threadId, turnId: run.id, item })
    if (!done) return
    run.tools.delete(tool.toolCallId)
    const changes = tool.status === 'completed' ? patches(tool.content ?? []) : []
    if (changes.length) this.events?.('item/completed', { threadId, turnId: run.id,
      item: { type: 'fileChange', id: item.id + '/files', status: 'completed', changes } })
  }
}
