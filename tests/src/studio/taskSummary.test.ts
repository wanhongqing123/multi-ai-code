import { expect, it } from 'vitest'
import type { Item, Thread } from '../../../electron/studio/types'
import { foldedCalls, showThinking, transcriptTurns } from '../../../src/studio/transcript'
import { taskProgress } from '../../../src/studio/taskSummary'

const thread = (): Thread => ({
  id: 'one', name: 'session', cwd: '/repo', project: 'repo', updated: 1000,
  task: 'inspect', prompts: [], items: [], status: 'running',
  run: { jobId: 'active', startedAt: 1000 }
})
const item = (id: string, kind: Item['kind'], status = 'completed'): Item => ({
  id: 'active/' + id, kind, jobId: 'active', timestamp: 3000, status, text: 'private output'
})

it('shows a wait hint between operations, scoped to the current job and latest input', () => {
  const t = thread()
  t.items = [{ ...item('old', 'command', 'inProgress'), jobId: 'old' }, item('input', 'user')]
  expect(showThinking(t)).toBe(true)
  t.items.push({ ...item('progress', 'assistant'), phase: 'commentary' })
  expect(showThinking(t)).toBe(true)
  const command = item('cmd', 'command', 'inProgress')
  t.items.push(command, { ...item('queued', 'user'), jobId: 'next' })
  expect(showThinking(t)).toBe(false)
  command.status = 'completed'
  expect(showThinking(t)).toBe(true)
  t.items.push({ ...item('answer', 'assistant'), phase: 'final_answer' })
  expect(showThinking(t)).toBe(false)
  t.items.push(item('steer', 'user'))
  expect(showThinking(t)).toBe(true)
})

it('keeps thinking out of retry, decision and terminal states', () => {
  const t = thread()
  expect(showThinking(t, true)).toBe(false)
  for (const status of ['idle', 'starting', 'approval', 'question', 'completed', 'failed', 'interrupted'] as const)
    expect(showThinking({ ...t, status })).toBe(false)
  t.prompts.push({ id: 'a', label: 'confirm' })
  expect(showThinking(t)).toBe(false)
})

it('isolates tool counts by job and counts a compound command only once', () => {
  const t = thread()
  t.items = [
    { ...item('old', 'command'), jobId: 'old' },
    item('a', 'plan'), item('b', 'assistant'), item('c', 'tool', 'failed'),
    item('d', 'diff'), item('e', 'command', 'declined'),
    { ...item('f', 'command', 'inProgress'), commandActions: [{ type: 'listFiles' }, { type: 'search' }] },
    { ...item('queued', 'user'), jobId: 'next' }
  ]
  const progress = taskProgress(t)
  expect(progress).toMatchObject({ count: 3, failed: 1, label: '正在执行 Shell', since: 3000, startedAt: 1000 })
  expect(JSON.stringify(progress)).not.toContain('private')
  t.run = { jobId: 'next', startedAt: 7000 }
  expect(taskProgress(t)).toMatchObject({ count: 0, failed: 0, startedAt: 7000 })
})

it('shows the active plan step and distinguishes parallel work from a single tool clock', () => {
  const t = thread()
  t.plan = [{ step: 'inspect', status: 'completed' }, { step: 'verify', status: 'inProgress' }]
  expect(taskProgress(t)?.label).toBe('2/2 verify')
  t.items.push(item('a', 'tool', 'inProgress'), item('b', 'diff', 'inProgress'))
  expect(taskProgress(t)).toMatchObject({ label: '并行执行 2 项', step: '2/2 verify', since: undefined })
  t.items[0].status = 'completed'
  expect(taskProgress(t)).toMatchObject({ count: 2, step: '2/2 verify', label: '正在修改文件', since: 3000 })
  expect(taskProgress(t, true)).toMatchObject({ label: '正在重试', step: '', since: undefined })
  t.status = 'approval'
  expect(taskProgress(t)).toMatchObject({ label: '等待审批', step: '', since: undefined })
  t.status = 'question'
  expect(taskProgress(t)?.label).toBe('等待回复')
})

it('does not manufacture timers for legacy or recovered sessions', () => {
  const t = thread()
  t.status = 'interrupted'
  t.run!.durationMs = 0
  expect(taskProgress(t)).toMatchObject({ label: '已中断', durationMs: 0, since: undefined })
  delete t.run
  expect(taskProgress(t)).toBeUndefined()
})

it('lists the Shell count on a folded turn even for older history', () => {
  const rows = [item('one', 'command'), item('note', 'assistant'), item('two', 'command')]
  const summary = () => foldedCalls(transcriptTurns(rows)[0].blocks)
  expect(summary()).toBe('Shell 执行 2 次')
  rows.push(item('declined', 'command', 'declined'), item('search', 'tool'))
  expect(summary()).toBe('工具调用 3 次')
})
