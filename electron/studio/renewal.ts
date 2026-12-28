import type { Identity, Renewal, StudioLogin } from './auth'
import type { StudioPreferences } from './preferences'

// Short IM credentials rotate in place. A server-confirmed withdrawal ends
// the workspace, while offline startup only retries the original binding.
export class StudioRenewal {
  private record?: Renewal
  private revision = 0
  private refreshing = false
  private timer?: NodeJS.Timeout
  private deadline?: NodeJS.Timeout
  private retry = 2000
  constructor(
    private auth: Pick<StudioLogin, 'manage'>,
    private store: Pick<StudioPreferences, 'login' | 'remember'>,
    private ready: (identity: Identity) => void,
    private lock: (reason: 'recovering' | 'signedOut' | 'sessionExpired') => void
  ) {}

  stop() {
    this.revision++
    this.refreshing = false
    clearTimeout(this.timer)
    clearTimeout(this.deadline)
  }
  restore() {
    this.stop()
    this.record = this.store.login()
    if (!this.record) return false
    this.lock('recovering')
    void this.refresh()
    return true
  }
  signedIn(identity: Identity) {
    this.stop()
    this.record = identity.renewal
    this.retry = 2000
    // Even if OS protection is temporarily unavailable, renewal in the
    // current process can continue. Never write a plaintext fallback.
    try {
      this.store.remember(this.record)
    } catch {
      console.warn('无法在系统安全存储中保存工作站登录')
    }
    this.ready(identity)
    this.schedule(identity)
  }
  private schedule(identity: Identity) {
    const expires = identity.im?.expires
    if (!expires) return
    const remaining = Math.max(0, expires - Date.now())
    if (this.record) {
      const lead = Math.min(300000, remaining / 2)
      this.timer = setTimeout(() => void this.refresh(), Math.max(1000, remaining - lead))
    }
    this.deadline = setTimeout(() => this.expired(true), remaining)
  }
  expired(deadline = false) {
    // Revoking the old IM token can race a successful renew response.
    if (this.refreshing && !deadline) return
    clearTimeout(this.deadline)
    if (!this.record) return this.lock('sessionExpired')
    // A wake from sleep or a lost refresh response can race the SDK's
    // expiry callback. Lock first and allow only one renewal in flight.
    this.lock('recovering')
    void this.refresh()
  }
  private async refresh() {
    if (!this.record || this.refreshing) return
    const rev = this.revision
    clearTimeout(this.timer)
    this.refreshing = true
    let identity: Identity | undefined
    try {
      identity = await this.auth.manage('renew', this.record)
    } catch {
      if (rev === this.revision) {
        this.timer = setTimeout(() => void this.refresh(), this.retry)
        this.retry = Math.min(60000, this.retry * 2)
      }
      return
    } finally {
      if (rev === this.revision) this.refreshing = false
    }
    if (rev !== this.revision) return
    this.stop()
    if (!identity) {
      this.record = undefined
      this.lock('signedOut')
      this.store.remember()
      return
    }
    this.retry = 2000
    this.ready(identity)
    this.schedule(identity)
  }
  logout() {
    const record = this.record
    this.stop()
    this.record = undefined
    this.store.remember()
    if (record) void this.auth.manage('logout', record).catch(() => {})
  }
}
