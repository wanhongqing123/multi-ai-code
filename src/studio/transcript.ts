import type { Item } from '../../electron/studio/types'

// Older builds persisted drafts as jobId/itemId, sometimes without a status
// when the first event was a delta. Only hide a draft followed by a completed
// reply in the same job. Preserve interrupted output and the raw history.
export function transcriptItems(items: Item[]): Item[] {
  const completed = new Set<string>()
  const hidden = new Set<Item>()
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind !== 'assistant') continue
    const separator = item.id.indexOf('/')
    if (separator < 1) continue
    const job = item.id.slice(0, separator)
    if (item.status === 'completed' && item.text.trim()) completed.add(job)
    else if ((item.status === 'inProgress' || item.status == null) && completed.has(job)) hidden.add(item)
  }
  return hidden.size ? items.filter((item) => !hidden.has(item)) : items
}
