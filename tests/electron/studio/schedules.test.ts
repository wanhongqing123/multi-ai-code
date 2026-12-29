import { expect, it } from 'vitest'
import { nextOccurrence, scheduleLabel } from '../../../electron/studio/scheduleTime'
import { Studio, initial } from '../../../electron/studio/studio'
import type { Json } from '../../../electron/studio/codex'

const spec = {
  name: 'test',
  prompt: 'do the check',
  time: '09:00',
  timeZone: 'Asia/Shanghai',
  days: [1, 2, 3, 4, 5, 6, 7]
}
function setup() {
  const calls: { method: string; params: Json }[] = []
  const h = new Studio(
    { owner: 'me', device: 'local' },
    initial(),
    () => {},
    () => {}
  )
  h.attach({
    close() {},
    async call(method, params) {
      calls.push({ method, params })
      return method === 'thread/start'
        ? { thread: { id: 'test' } }
        : { turn: { id: 'turn-' + calls.length } }
    }
  })
  const t = h.thread(h.create('/test', 'check'))
  const done = () =>
    h.receive('turn/completed', {
      threadId: t.threadId,
      turn: { id: h.data.active[t.id].turn, status: 'completed' }
    })
  const tool = (args: Json) => {
    const replies: Json[] = []
    h.receive(
      'item/tool/call',
      { tool: 'studio_schedule', arguments: args, threadId: t.threadId, turnId: h.data.active[t.id].turn },
      (r) => replies.push(r as Json),
      42
    )
    return replies
  }
  return { h, t, calls, done, tool }
}
const flush = () => new Promise((r) => setTimeout(r, 0))

it('uses the configured local calendar, with no double-run during DST fall-back', () => {
  expect(scheduleLabel(spec)).toBe('每天 09:00')
  expect(nextOccurrence(spec, Date.parse('2026-12-23T01:00Z'))).toBe(Date.parse('2026-12-24T01:00Z'))
  expect(nextOccurrence({ ...spec, days: [1, 2, 3, 4, 5] }, Date.parse('2026-12-25T01:00Z'))).toBe(
    Date.parse('2026-12-28T01:00Z')
  )
  const ny = { ...spec, timeZone: 'America/New_York', time: '01:30' }
  expect(nextOccurrence(ny, Date.parse('2026-11-01T04:00Z'))).toBe(Date.parse('2026-11-01T05:30Z'))
  expect(nextOccurrence(ny, Date.parse('2026-11-01T05:31Z'))).toBe(Date.parse('2026-11-02T06:30Z'))
  expect(nextOccurrence({ ...ny, time: '02:30' }, Date.parse('2026-03-08T05:00Z'))).toBe(
    Date.parse('2026-03-09T06:30Z')
  )
})

it('shares validation, scopes tasks to a session and never enables an edited paused task', () => {
  const { h, t } = setup()
  for (const bad of [
    { name: '' },
    { prompt: '' },
    { time: '27:00' },
    { timeZone: 'unknown' },
    { days: [] },
    { days: [8] }
  ])
    expect(() => h.schedule(t, { operation: 'create', ...spec, ...bad })).toThrow()
  const { id: scheduleId } = h.schedule(t, { operation: 'create', ...spec })
  const other = h.thread(h.create('/test', 'other'))
  expect(() => h.schedule(other, { operation: 'delete', scheduleId })).toThrow()
  h.schedule(t, { operation: 'pause', scheduleId })
  const updated = h.schedule(t, { operation: 'update', scheduleId, ...spec, time: '20:00' })
  expect(updated.nextRun).toBeNull()
  expect(scheduleLabel(updated)).toBe('每天 20:00')
  h.tick(Date.now() + 10 * 86400000)
  expect(h.data.active[t.id]).toBeUndefined()
  h.close()
})

it('coalesces missed occurrences and uses the session mode when the queued schedule runs', async () => {
  const { h, t, calls, done, tool } = setup()
  const task = h.schedule(t, { operation: 'create', ...spec })
  const now = task.nextRun! + 3 * 86400000
  h.approvals.set(t.id, 'full')
  await h.input(t, 'interactive')
  await flush()
  h.tick(now)
  h.tick(now)
  expect(h.data.queues[t.id]).toHaveLength(1)
  expect(task.nextRun).toBeGreaterThan(now)
  expect(task.lastStatus).toBe('queued')
  expect(h.approvalFor(t.id)).toEqual({ mode: 'full' })
  done()
  await flush()
  expect(h.approvalFor(t.id)).toEqual({ mode: 'full', source: 'schedule' })
  expect(calls.at(-1)).toMatchObject({
    method: 'turn/start',
    params: {
      sandboxPolicy: { type: 'dangerFullAccess' },
      approvalPolicy: 'never',
      input: [{ type: 'text', text: spec.prompt }]
    }
  })
  expect(tool({ operation: 'create', ...spec })[0].success).toBe(false)
  h.tick(task.nextRun!)
  expect(h.data.queues[t.id]).toHaveLength(0)
  // Owner corrections may steer without inheriting control of the scheduler.
  await h.input(t, 'follow up')
  expect(h.data.queues[t.id]).toHaveLength(0)
  expect(calls.at(-1)).toMatchObject({
    method: 'turn/steer', params: { expectedTurnId: h.data.active[t.id].turn }
  })
  expect(tool({ operation: 'create', ...spec })[0].success).toBe(false)
  done()
  await flush()
  expect(task.lastStatus).toBe('completed')
  expect(h.approvalFor(t.id)).toEqual({ mode: 'full' })
  expect(t.items.filter((m) => m.source === 'schedule')).toHaveLength(1)
  h.close()
})

it('applies a model proposal only after the local approval for that request', async () => {
  const { h, t, tool } = setup()
  await h.input(t, 'schedule')
  await flush()
  const replies = tool({ operation: 'create', ...spec })
  expect(t.schedules).toBeUndefined()
  expect(t.prompts[0].approval?.reason).toContain('每天 09:00')
  const answer = (allow: boolean) =>
    h.handle({ type: 'reply', id: t.id, prompt: t.prompts[0].id, allow, answers: {} })
  await answer(false)
  expect(replies[0].success).toBe(false)
  expect(t.schedules).toBeUndefined()
  const accepted = tool({ operation: 'create', ...spec })
  await answer(true)
  expect(accepted[0].success).toBe(true)
  expect(t.schedules).toHaveLength(1)
  expect(t.items.filter((m) => m.kind === 'schedule')).toHaveLength(1)
  h.close()
})
