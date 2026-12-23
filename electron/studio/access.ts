import type { Json, Server } from './codex'
import type { CodexPhase } from './types'

// One gate per App Server connection. Notifications can arrive before the
// initialize or login responses. Only an authoritative account/read unlocks it.
export class CodexAccess {
  private revision = 0
  private loginId?: string
  private initialized = false
  private closed = false
  private checking = false
  private dirty = false
  phase: CodexPhase = 'checking'
  error = ''

  constructor(
    private server: Server,
    private publish: () => void,
    private openBrowser: (url: string) => Promise<void>
  ) {}

  private set(phase: CodexPhase, message = '') {
    if (this.closed) return
    this.phase = phase
    this.error = message
    this.publish()
  }

  close() {
    this.closed = true
    this.revision++
  }

  async start() {
    this.initialized = true
    await this.check()
  }

  private async check() {
    if (!this.initialized || this.closed) return
    if (this.checking) {
      this.dirty = true
      return
    }
    this.checking = true
    const revision = this.revision
    try {
      const result = await this.server.call('account/read', {})
      if (this.closed || this.dirty || this.revision !== revision) return
      if (result.account || result.requiresOpenaiAuth === false) {
        this.loginId = undefined
        this.set('ready')
      } else if (this.phase !== 'authorizing') {
        this.set('required', this.error)
      }
    } catch {
      if (this.revision === revision) this.set('required', '无法确认登录状态，请重试')
    } finally {
      this.checking = false
      if (this.dirty) {
        this.dirty = false
        void this.check()
      }
    }
  }

  notify(method: string, params: Json) {
    if (this.closed || !this.initialized) return
    if (method === 'account/updated') {
      // A sign-out notification must close the gate before the next IPC input.
      if (params.authMode === null && this.phase === 'ready') this.set('checking')
      void this.check()
    } else if (method === 'account/login/completed') {
      if (this.loginId && params.loginId && params.loginId !== this.loginId) return
      if (this.phase === 'ready') return
      this.revision++
      this.loginId = undefined
      if (params.success) {
        this.set('checking')
        void this.check()
      } else this.set('required', '登录未完成，请重试')
    }
  }

  async login() {
    if (this.closed || this.phase !== 'required') return
    const revision = ++this.revision
    this.set('authorizing')
    try {
      const r = await this.server.call('account/login/start', { type: 'chatgpt' })
      if (this.closed || this.revision !== revision || !this.pending()) return
      this.loginId = r.loginId
      const url = new URL(r.authUrl)
      if (url.protocol !== 'https:' || !['auth.openai.com', 'chatgpt.com'].includes(url.hostname))
        throw Error('登录地址无效')
      await this.openBrowser(url.href)
    } catch {
      if (this.revision === revision && this.pending()) await this.cancel('无法打开登录页，请重试')
    }
  }

  private pending() {
    return this.phase === 'authorizing'
  }

  async cancel(message = '') {
    if (this.closed || !this.pending()) return
    const id = this.loginId
    this.loginId = undefined
    this.revision++
    this.set('checking', message)
    if (id) await this.server.call('account/login/cancel', { loginId: id }).catch(() => {})
    await this.check()
  }
}
