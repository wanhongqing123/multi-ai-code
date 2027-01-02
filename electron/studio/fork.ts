import { agentOf } from './types'
import type { Item, Thread } from './types'

// The native boundary is an inclusive turn, not a message offset. A steer
// can produce multiple final answers within a turn. Only expose the last,
// and never fork a running turn just because an answer has already arrived.
export function forkPoints(t: Thread, tipOnly = false) {
  const points = new Set<string>()
  if (!t.threadId) return points
  // ACP has no historical cutoff. A failed or incomplete later prompt
  // must not allow its context to leak into an earlier visible branch.
  if (tipOnly && t.status !== 'completed' && t.status !== 'idle') return points
  const seen = new Set<string>()
  const current = t.run && t.run.durationMs == null ? t.run.jobId : undefined
  for (let i = t.items.length - 1; i >= 0; --i) {
    const item = t.items[i]
    if (tipOnly && (item.kind === 'user' || (item.kind === 'assistant' && !item.turnId))) break
    if (!item.turnId || seen.has(item.turnId)) continue
    if (item.kind !== 'assistant' && item.kind !== 'user') continue
    seen.add(item.turnId)
    if (item.kind === 'assistant' && item.source === agentOf(t) && item.status === 'completed' &&
        (!current || item.jobId !== current) && (!item.phase || item.phase === 'final_answer'))
      points.add(item.id)
    if (tipOnly) break
  }
  return points
}

// A queued user message can appear above the preceding turn's answer.
// Match the turns that produced visible history through the cutoff. Local
// schedules, pending deliveries and unsubmitted drafts are not conversation.
export function forkHistory(items: Item[], anchor: Item) {
  const prefix = items.slice(0, items.indexOf(anchor) + 1)
  const turns = new Set(prefix.filter(i => i.kind !== 'user' && i.turnId).map(i => i.turnId))
  return prefix.filter(i => i.turnId && turns.has(i.turnId) && i.kind !== 'schedule' && i.kind !== 'peer')
    .map(item => {
      const copy = structuredClone(item)
      delete copy.link
      // The original grant's detail locator belongs to the parent session.
      delete copy.fileRef
      delete copy.scheduleId
      delete copy.scheduledFor
      if (copy.generated) delete copy.generated.delivery
      return copy
    })
}

export function forkName(source: Thread, threads: Thread[]) {
  const names = new Set(threads.filter(t => t.cwd === source.cwd).map(t => t.name))
  for (let n = 1; ; ++n) {
    const suffix = n === 1 ? ' · 分支' : ' · 分支 ' + n
    const name = source.name.slice(0, 64 - suffix.length) + suffix
    if (!names.has(name)) return name
  }
}
