import type { Json } from './codex'
import type { RetryStatus } from './types'

// Only normalize known App Server notifications. Details may contain request
// URLs. A silent first retry makes counting error events as attempts incorrect.
export function retryStatus(error: Json | undefined, previous?: RetryStatus): RetryStatus {
  const since = previous?.since ?? Date.now()
  const message = error?.message
  if (message === 'Reconnecting... waiting for network') {
    // Connection retries have no advertised limit. Count only explicit waits
    // in this phase, independently of the preceding bounded stream retries.
    const waits = previous?.phase === 'network' ? previous.waits + 1 : 1
    return { phase: 'network', since, waits }
  }
  const match = typeof message === 'string' && /^Reconnecting\.\.\. (\d{1,5})\/(\d{1,5})$/.exec(message)
  const busy = error?.codexErrorInfo === 'serverOverloaded'
  if (match) {
    const attempt = Number(match[1])
    const limit = Number(match[2])
    if (attempt > 0 && attempt <= limit)
      return { phase: busy ? 'busy' : 'stream', since, attempt, limit }
  }
  return { phase: 'unknown', since }
}
