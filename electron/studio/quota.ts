import type { Json, Server } from './codex'
import type { WeeklyQuota } from './types'

// The primary and secondary windows can trade places. Follow the pinned
// Codex TUI's ±5% tolerance and never substitute a short window or credits.
export function readWeek(bucket: Json | undefined, now = Date.now()): WeeklyQuota | undefined {
  if (!bucket || (bucket.limitId != null && bucket.limitId !== 'codex')) return
  for (const w of [bucket.primary, bucket.secondary]) {
    if (!Number.isFinite(w?.windowDurationMins) || Math.abs(w.windowDurationMins - 10080) > 504) continue
    if (!Number.isFinite(w.usedPercent) || w.usedPercent < 0) continue
    const resetsAt = Number.isSafeInteger(w.resetsAt) ? w.resetsAt * 1000 : undefined
    if (resetsAt !== undefined && resetsAt <= now) continue
    return { remaining: Math.max(0, 100 - w.usedPercent), resetsAt }
  }
}

// Keep account usage out of conversation storage. New push events, account
// switches and disconnects all invalidate an older in-flight background read.
export class QuotaMonitor {
  value?: WeeklyQuota
  private epoch = 0
  private busy = false
  private client?: Server
  private timer?: NodeJS.Timeout
  constructor(private update: () => void) {}
  reset(client?: Server) {
    this.epoch++
    this.client = client
    this.value = undefined
    this.busy = false
    clearInterval(this.timer)
    if (client) {
      this.timer = setInterval(() => void this.refresh(), 300_000)
      this.timer.unref()
      void this.refresh()
    }
  }
  push(bucket: Json) {
    if (!this.client || !bucket || (bucket.limitId != null && bucket.limitId !== 'codex')) return
    const next = readWeek(bucket)
    // A partial, short-window-only push must not overwrite a weekly read.
    if (!next) return
    this.epoch++
    this.busy = false
    this.value = next
    this.update()
  }
  async refresh() {
    if (!this.client || this.busy) return
    this.busy = true
    const epoch = ++this.epoch
    try {
      const r = await this.client.call('account/rateLimits/read', { excludeResetCreditDetails: true })
      if (epoch !== this.epoch) return
      this.value = readWeek(r.rateLimitsByLimitId?.codex ?? r.rateLimits)
    } catch {
      if (epoch === this.epoch) this.value = undefined
    } finally {
      if (epoch === this.epoch) {
        this.busy = false
        this.update()
      }
    }
  }
}
