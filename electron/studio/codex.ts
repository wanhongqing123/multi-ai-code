import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Keep protocol request IDs separate from thread/turn IDs. Notifications and
// server-initiated requests may interleave across threads and use the same IDs.
export type Json = Record<string, any>
// account/read reports invalid accounts separately from transient routing
// failures. Keep this distinction without forwarding provider error text.
export class AccountRejected extends Error {}
export type Respond = (value: unknown, unsupported?: boolean) => void
export interface Server {
  call(method: string, params: Json): Promise<Json>
  close(): void
}
// The bundled Codex defaults to trying the system proxy only after direct
// requests fail. On macOS let Codex use the OS route (including exclusions)
// from the first WebSocket handshake. Don't replace an explicit route.
export function serverArgs(platform: string, env: NodeJS.ProcessEnv, home: string) {
  const args = ['app-server', '--listen', 'stdio://']
  // Opt the bundled server into step changes unless the user has already
  // configured the feature. Proxy selection is independent of model switching.
  let config = ''
  try {
    config = readFileSync(join(home, 'config.toml'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return args
  }
  if (!/^\s*(?:features\.)?step_model_switching\s*=/m.test(config))
    args.push('--enable', 'step_model_switching')
  if (platform !== 'darwin' || Object.keys(env).some((k) => /^(https?|all)_proxy$/i.test(k) && env[k]))
    return args
  if (!/\brespect_system_proxy\b/.test(config)) args.push('--enable', 'respect_system_proxy')
  return args
}

export class CodexServer implements Server {
  private seq = 0
  private closed = false
  private closing = false
  private child: ChildProcessWithoutNullStreams
  private waiting = new Map<
    number,
    { method: string; resolve: (o: Json) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  constructor(
    exe: string,
    home: string,
    receive: (method: string, p: Json, reply?: Respond, requestId?: string | number) => void,
    ended: (reason: string) => void
  ) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // The host has no per-thread PTY environment. Do not inherit the outer
    // application's IM bridge, test hooks or account configuration.
    const env = { ...process.env, CODEX_HOME: home }
    for (const key of Object.keys(env))
      if (/^(MULTI_AI_CODE_|MAISTUDIO_|ELECTRON_|CODEX_(?!HOME$))/.test(key))
        delete (env as NodeJS.ProcessEnv)[key]
    const child = (this.child = spawn(exe, serverArgs(process.platform, env, home), {
      cwd: home,
      env,
      windowsHide: true
    }))
    const fail = (reason: string) => {
      if (this.closed) return
      this.closed = true
      for (const q of this.waiting.values()) {
        clearTimeout(q.timer)
        q.reject(Error(reason))
      }
      this.waiting.clear()
      child.stdin.end()
      if (child.exitCode === null)
        setTimeout(() => {
          if (child.exitCode === null) child.kill()
        }, 2000).unref()
      ended(reason)
    }
    child.on('error', () => fail('无法启动内置 Codex，请检查内核构建'))
    child.once('close', () => fail('Codex 连接已关闭'))
    child.stdin.on('error', () => fail('Codex 输入流中断'))
    child.stderr.resume()
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (this.closed) return
      let m: Json
      try {
        m = JSON.parse(line)
      } catch {
        fail('Codex 协议错误')
        return
      }
      if (typeof m?.method === 'string') {
        let replied = false
        const respond: Respond = (value, unsupported) => {
          if (this.closed || replied) return
          replied = true
          this.send(
            unsupported
              ? { id: m.id, error: { code: -32601, message: 'Unsupported request' } }
              : { id: m.id, result: value }
          )
        }
        try {
          receive(m.method, m.params ?? {}, m.id == null ? undefined : respond, m.id)
        } catch {
          fail('处理 Codex 事件失败')
        }
      } else {
        const pending = this.waiting.get(m?.id)
        if (!pending) return
        this.waiting.delete(m.id)
        clearTimeout(pending.timer)
        if (pending.method === 'account/read' && (m.error?.code === -32600 || m.error?.data?.action === 'relogin'))
          pending.reject(new AccountRejected('Codex 账号需要重新登录'))
        else if (m.error) pending.reject(Error(m.error.message || 'Codex 请求失败'))
        else pending.resolve(m.result ?? {})
      }
    })
    lines.on('close', () => fail('Codex 连接已关闭'))
  }
  private send(value: Json) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(value) + '\n')
  }
  // Report the running application version, including packaged release builds.
  async initialize(version: string) {
    await this.call('initialize', {
      clientInfo: { name: 'maistudio', title: 'MaiStudio', version },
      capabilities: { experimentalApi: true, requiredHumanApproval: true }
    })
    this.send({ method: 'initialized' })
  }
  call(method: string, params: Json): Promise<Json> {
    if (this.closed) return Promise.reject(Error('请重新连接 Codex'))
    // Account reads can stall during network changes. A late read is safe
    // to discard by ID and must never kill a process with active turns.
    const background = [
      'account/read', 'account/rateLimits/read', 'plugin/installed', 'skills/list', 'turn/settings/update'
    ].includes(method)
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.waiting.delete(id)
          reject(Error('请求超时，执行状态未知：' + method))
          // Catalog discovery, speculative resume and fork have not
          // submitted a turn. Their timeout must not sign other chats out.
          if (background || method === 'model/list' || method === 'thread/resume' || method === 'thread/fork') return
          // A lost turn/start response must never be retried as a second turn.
          this.close()
        },
        background ? 15000 : 90000
      )
      this.waiting.set(id, { method, resolve, reject, timer })
      this.send({ method, params, id })
    })
  }
  close() {
    if (this.closing || this.closed) return
    this.closing = true
    this.child.stdin.end()
    const child = this.child
    setTimeout(() => {
      if (child.exitCode === null) child.kill()
    }, 2000).unref()
  }
}
