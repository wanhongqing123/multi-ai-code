import { AccountRejected, type Json, type Server } from './codex'
import type { CodexPhase } from './types'

const retryNotice = '暂时无法确认 Codex 登录状态，正在自动重试'

// One gate per App Server connection. Notifications can arrive before the
// initialize or login responses. Only an authoritative account/read unlocks it.
export class CodexAccess {
  private revision = 0
  private loginId?: string
  private initialized = false
  private closed = false
  private checking = false
  private dirty = false
  private retryTimer?: NodeJS.Timeout
  private retryDelay = 2000
  phase: CodexPhase = 'checking'
  private message = ''

  get error() {
    return this.retryTimer ? retryNotice : this.message
  }

  constructor(
    private server: Server,
    private publish: () => void,
    private openBrowser: (url: string) => Promise<void>
  ) {}

  private set(phase: CodexPhase, message = '') {
    if (this.closed) return
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.phase = phase
    this.message = message
    this.publish()
  }

  close() {
    clearTimeout(this.retryTimer)
    this.closed = true
    this.revision++
  }

  async start() {
    this.initialized = true
    await this.check()
  }

  private async check() {
    if (!this.initialized || this.closed) return
    // A fresh notification supersedes the scheduled read. Never overlap
    // requests or let an older failure overwrite a newer login result.
    clearTimeout(this.retryTimer)
    if (this.checking) {
      this.dirty = true
      return
    }
    this.checking = true
    const revision = this.revision
    try {
      const result = await this.server.call('account/read', {})
      if (this.closed || this.dirty || this.revision !== revision) return
      // Only an explicit signed-out result can invalidate an existing
      // account. An incomplete RPC result is still an unknown state.
      const usable = result.account || result.requiresOpenaiAuth === false
      if (!usable && !(result.account === null && result.requiresOpenaiAuth === true))
        throw Error('Codex 账号响应不完整')
      this.retryDelay = 2000
      if (usable) {
        this.loginId = undefined
        this.set('ready')
      } else if (this.phase !== 'authorizing') {
        this.set('required', this.message)
      } else if (this.retryTimer) this.set('authorizing')
    } catch (error) {
      if (this.closed || this.dirty || this.revision !== revision) return
      if (error instanceof AccountRejected) {
        this.loginId = undefined
        this.set('required', error.message)
        return
      }
      // A connectivity failure cannot grant or revoke access. Keep the
      // current mount, including drafts, only if this server was verified.
      const firstFailure = !this.retryTimer
      this.retryTimer = setTimeout(() => void this.check(), this.retryDelay)
      this.retryDelay = Math.min(30000, this.retryDelay * 2)
      if (firstFailure) this.publish()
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
