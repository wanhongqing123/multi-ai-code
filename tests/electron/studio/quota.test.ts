import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuotaMonitor, readWeek } from '../../../electron/studio/quota'
import type { Json } from '../../../electron/studio/codex'

// Units match account/rateLimits/read from the pinned official App Server:
// window duration is minutes, reset timestamps are Unix seconds.
const week = { windowDurationMins: 10080, usedPercent: 71, resetsAt: 2_000_000_000 }
const short = { windowDurationMins: 300, usedPercent: 10 }
const bucket = { limitId: 'codex', primary: short, secondary: week }
const yieldToEvents = () => new Promise((resolve) => setTimeout(resolve, 0))
describe('weekly usage', () => {
  afterEach(() => vi.useRealTimers())
  it('uses either weekly window and preserves the backend reset time', () => {
    expect(readWeek(bucket)).toEqual({ remaining: 29, resetsAt: 2_000_000_000_000 })
    expect(readWeek({ primary: week, secondary: short })).toEqual(readWeek(bucket))
    expect(readWeek({ primary: { ...week, usedPercent: 0 } })?.remaining).toBe(100)
    expect(readWeek({ secondary: { ...week, usedPercent: 106 } })?.remaining).toBe(0)
  })
  it('does not display unknown limits, a short window or an elapsed window as weekly', () => {
    expect(readWeek({ primary: short })).toBeUndefined()
    expect(readWeek({ ...bucket, limitId: 'review' })).toBeUndefined()
    expect(readWeek({ primary: { ...week, usedPercent: null } })).toBeUndefined()
    expect(readWeek({ primary: { ...week, windowDurationMins: null } })).toBeUndefined()
    expect(readWeek(bucket, week.resetsAt * 1000)).toBeUndefined()
  })
  it('does not let slow requests overwrite pushes or a changed account', async () => {
    let finish!: (data: Json) => void
    const call = vi.fn(
      () =>
        new Promise<Json>((r) => {
          finish = r
        })
    )
    const monitor = new QuotaMonitor(() => {})
    monitor.reset({ call, close() {} })
    expect(call).toHaveBeenCalledWith('account/rateLimits/read', { excludeResetCreditDetails: true })
    monitor.push(bucket)
    monitor.push({ primary: short })
    monitor.push({ ...bucket, limitId: 'review' })
    finish({ rateLimits: { primary: { ...week, usedPercent: 10 } } })
    await yieldToEvents()
    expect(monitor.value?.remaining).toBe(29)
    const pending = monitor.refresh()
    monitor.reset()
    finish({ rateLimits: bucket })
    await pending
    expect(monitor.value).toBeUndefined()
  })
  it('prefers codex over a different default bucket and refreshes in the background', async () => {
    vi.useFakeTimers()
    const call = vi
      .fn()
      .mockResolvedValueOnce({ rateLimitsByLimitId: { codex: bucket }, rateLimits: { primary: short } })
      .mockRejectedValueOnce(Error('offline'))
    const monitor = new QuotaMonitor(() => {})
    monitor.reset({ call, close() {} })
    await vi.advanceTimersByTimeAsync(1)
    expect(monitor.value?.remaining).toBe(29)
    await vi.advanceTimersByTimeAsync(300000)
    expect(monitor.value).toBeUndefined()
    monitor.reset()
    await vi.advanceTimersByTimeAsync(300000)
    expect(call).toHaveBeenCalledTimes(2)
  })
})
