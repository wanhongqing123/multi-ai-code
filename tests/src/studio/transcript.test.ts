import { expect, it } from 'vitest'
import type { Item } from '../../../electron/studio/types'
import {
  activitySummary, elapsed, replyTime, sameItem, transcriptItems, transcriptTurns
} from '../../../src/studio/transcript'

const reply = (id: string, status?: string, text = 'same'): Item => ({
  kind: 'assistant',
  id,
  status,
  text
})

// Construct local dates so the weekday and the UTC instant are checked in
// the same timezone as the renderer, including Sunday and midnight.
it('labels reply times with a local weekday and clock and keeps the full instant', () => {
  const date = new Date(2026, 11, 28, 20, 4, 3)
  expect(replyTime(date.getTime())).toEqual({
    label: '星期一 20:04', title: '2026年12月28日 星期一 20:04:03', iso: date.toISOString()
  })
  expect(replyTime(new Date(2027, 0, 3, 0, 5).getTime())?.label).toBe('星期日 0:05')
  for (const value of [undefined, 0, -1, NaN, Infinity, 1e20]) expect(replyTime(value)).toBeUndefined()
})

it('reuses cloned text rows without hiding status, content or attachment updates', () => {
  const row = reply('job/msg', 'inProgress')
  expect(sameItem(row, structuredClone(row))).toBe(true)
  expect(sameItem(row, { ...row, status: 'completed' })).toBe(false)
  expect(sameItem(row, { ...row, text: 'new' })).toBe(false)
  expect(sameItem(row, { ...row, generated: { name: 'image.png' } })).toBe(false)
  const image = { ...row, generated: { name: 'image.png' } }
  expect(sameItem(image, { ...row, generated: { name: 'image.png', delivery: 'accepted' } })).toBe(false)
})

it('hides only superseded legacy drafts without editing the stored conversation', () => {
  const interrupted = reply('job1/m1', 'inProgress')
  const progress = reply('job2/m2', 'completed')
  const draft = reply('job2/m3', 'inProgress', 'abandoned')
  const deltaOnly = reply('job2/m4')
  const command: Item = { id: 'job2/c', kind: 'command', status: 'inProgress', text: 'output' }
  const final = reply('job2/m5', 'completed')
  const items = [interrupted, progress, draft, deltaOnly, command, final]
  const initial = structuredClone(items)
  expect(transcriptItems(items)).toEqual([interrupted, progress, command, final])
  expect(items).toEqual(initial)
})

it('does not collapse completed messages, empty replacements or unrelated IDs', () => {
  const items = [
    reply('older', 'inProgress'),
    reply('job/m1', 'completed'),
    reply('job/m2', 'completed'),
    reply('job/m3', 'inProgress'),
    reply('job/m4', 'completed', ''),
    reply('job2/m5', 'completed')
  ]
  expect(transcriptItems(items)).toBe(items)
})

// Plan and commentary boundaries must survive grouping, including old history
// with no timing data, so summaries never merge separate turns or hide answers.
it('groups adjacent commands by plan and turn, leaving commentary and diffs in order', () => {
  const cmd = (id: string, step?: string): Item => ({ kind: 'command', id, step, text: '' })
  const turns = transcriptTurns([
    { ...cmd('a/1', 'Review'), turnDurationMs: 142000 },
    cmd('a/2', 'Review'),
    cmd('a/3', 'Test'),
    reply('a/comment', 'completed'),
    cmd('a/4'),
    reply('a/final', 'completed'),
    cmd('b/1'),
    { kind: 'diff', id: 'b/patch', text: '' },
    cmd('b/2')
  ])
  expect(turns[0].blocks.map((b) => (b.kind === 'message' ? b.item.id : b.items.length))).toEqual([
    2,
    1,
    'a/comment',
    1,
    'a/final'
  ])
  expect(turns.slice(1).map((t) => t.id)).toEqual(['b/1', 'b/patch', 'b/2'])
  expect(turns[0].durationMs).toBe(142000)
  expect(turns[1].durationMs).toBeUndefined()
  expect(elapsed(142000)).toBe('2 分钟 22 秒')
  expect(elapsed(30)).toBe('不到 1 秒')
})

it('summarizes parsed actions without counting failed or pending commands as successes', () => {
  const command: Item = { kind: 'command', id: 'a/1', text: '', status: 'completed' }
  expect(
    activitySummary([
      {
        ...command,
        commandActions: [
          { type: 'read', name: 'demo', path: 'demo' },
          { type: 'search' },
          { type: 'listFiles' }
        ]
      },
      { ...command, commandActions: [{ type: 'read', name: 'other', path: 'other' }, { type: 'unknown' }] },
      { ...command, kind: 'tool' },
      { ...command, status: 'inProgress' },
      { ...command, status: 'failed' },
      { ...command, status: 'declined' }
    ])
  ).toBe(
    '已调用 1 个工具 · 已读取 1 个文件 · 已搜索 1 次 · 已列出文件 1 次 · 已运行 1 条命令 · 1 项进行中 · 1 项失败 · 1 项已拒绝'
  )
})

it('does not count interrupted activity as successful or running', () => {
  const command: Item = { kind: 'command', id: 'a/1', text: '', status: 'failed' }
  expect(activitySummary([command, { ...command, id: 'a/2', status: 'interrupted' }])).toBe(
    '1 项结果未确认 · 1 项失败'
  )
})
