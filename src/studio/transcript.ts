import type { Item, Thread } from '../../electron/studio/types'

// IPC clones plain items on every update. Compare all own fields so a
// status-only change is visible. Nested metadata conservatively rerenders
// rather than serializing attachments or large command outputs.
export function sameItem(a: Item, b: Item) {
  if (a === b) return true
  const fields = Object.keys(a) as (keyof Item)[]
  return fields.length === Object.keys(b).length &&
    fields.every(key => Object.hasOwn(b, key) && a[key] === b[key])
}

// Use the stored instant and the viewer's local calendar. Old transcripts
// without a usable timestamp must never appear to have been answered now.
export function replyTime(timestamp?: number) {
  if (!timestamp || timestamp < 0) return
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return
  const weekday = '星期' + '日一二三四五六'[date.getDay()]
  const clock = date.getHours() + ':' + String(date.getMinutes()).padStart(2, '0')
  const day = date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日'
  return {
    label: weekday + ' ' + clock,
    title: day + ' ' + weekday + ' ' + clock + ':' + String(date.getSeconds()).padStart(2, '0'),
    iso: date.toISOString()
  }
}

// A transient wait between visible events, never a stored transcript item.
// A steer can follow a final answer in the same run. Parallel tools that
// started before the steer still own their existing activity indicators.
export function showThinking(t: Thread, retrying = false) {
  if (t.status !== 'running' || retrying || t.prompts.length || !t.run || t.run.durationMs != null) return false
  let answered = false
  for (const item of t.items) {
    if (item.jobId !== t.run.jobId) continue
    if (item.status === 'inProgress' && ['command', 'tool', 'diff'].includes(item.kind)) return false
    if (item.kind === 'user') answered = false
    if (item.kind === 'assistant' && !item.generated && (!item.phase || item.phase === 'final_answer'))
      answered = true
  }
  return !answered
}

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

// Never fold a user bubble, file diff or unrelated turn into an activity group.
// Assistant commentary separates adjacent runs. Keep the final reply outside.
export type TranscriptBlock = { kind: 'message'; item: Item } | { kind: 'activity'; items: Item[] }
export type TurnBlock = { id: string; durationMs?: number; blocks: TranscriptBlock[] }

export function transcriptTurns(items: Item[]): TurnBlock[] {
  const turns: TurnBlock[] = []
  let current: TurnBlock | undefined
  let job: string | undefined
  for (const item of transcriptItems(items)) {
    const activity = item.kind === 'command' || item.kind === 'tool'
    const owner = activity || item.kind === 'assistant' ? item.id.split('/', 1)[0] : undefined
    if (!current || !owner || owner !== job) {
      current = { id: item.id, blocks: [] }
      turns.push(current)
      job = owner
    }
    if (item.turnDurationMs != null) current.durationMs = item.turnDurationMs
    const last = current.blocks.at(-1)
    if (!activity) current.blocks.push({ kind: 'message', item })
    else if (last?.kind === 'activity' && last.items[0].step === item.step) last.items.push(item)
    else current.blocks.push({ kind: 'activity', items: [item] })
  }
  return turns
}

// Describe only the operations inside this disclosure. Unlike the live
// task total, this also works for history saved before job clocks existed.
export function foldedCalls(blocks: TranscriptBlock[]) {
  const calls = blocks.flatMap(block => block.kind === 'activity' ? block.items : [])
    .filter(item => item.status !== 'declined')
  if (!calls.length) return ''
  const action = calls.every(item => item.kind === 'command') ? 'Shell 执行' : '工具调用'
  return action + ' ' + calls.length + ' 次'
}

export function elapsed(ms: number) {
  if (ms < 1000) return '不到 1 秒'
  const seconds = Math.floor(ms / 1000)
  return [
    seconds >= 3600 && Math.floor(seconds / 3600) + ' 小时',
    Math.floor(seconds / 60) % 60 && (Math.floor(seconds / 60) % 60) + ' 分钟',
    seconds % 60 && (seconds % 60) + ' 秒'
  ]
    .filter(Boolean)
    .join(' ')
}

// Unknown or mixed shell operations stay commands so a compound command
// that also writes files is never summarized as merely a read or search.
export function activitySummary(items: Item[]) {
  let reads = 0,
    searches = 0,
    lists = 0,
    tools = 0,
    commands = 0,
    failed = 0,
    declined = 0,
    unconfirmed = 0,
    running = 0
  for (const item of items) {
    if (item.status === 'failed') failed++
    else if (item.status === 'declined') declined++
    else if (item.status === 'interrupted') unconfirmed++
    else if (item.status === 'inProgress') running++
    else if (item.kind === 'tool') tools++
    else if (!item.commandActions?.length || item.commandActions.some((a) => a.type === 'unknown'))
      commands++
    else
      for (const action of item.commandActions) {
        if (action.type === 'read') reads++
        if (action.type === 'search') searches++
        if (action.type === 'listFiles') lists++
      }
  }
  return [
    tools && '已调用 ' + tools + ' 个工具',
    reads && '已读取 ' + reads + ' 个文件',
    searches && '已搜索 ' + searches + ' 次',
    lists && '已列出文件 ' + lists + ' 次',
    commands && '已运行 ' + commands + ' 条命令',
    running && running + ' 项进行中',
    unconfirmed && unconfirmed + ' 项结果未确认',
    failed && failed + ' 项失败',
    declined && declined + ' 项已拒绝'
  ]
    .filter(Boolean)
    .join(' · ')
}
