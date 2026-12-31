import { frame, encode, phone } from '../../../electron/studio/protocol'
import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StudioDatabase } from '../../../electron/studio/database'
import { Studio, initial } from '../../../electron/studio/studio'
import type { AgentRuntime } from '../../../electron/studio/agent'
import type { AgentId } from '../../../electron/studio/types'

// Deliberately collide every upstream ID. Only Studio's business IDs are globally unique.
function runtime(id: AgentId) {
  return {
    id, close: vi.fn(),
    open: vi.fn(async () => ({ id: 'same' })),
    start: vi.fn(async () => 'turn'),
    interrupt: vi.fn(async () => {}),
    ...(id === 'codex' ? { steer: vi.fn(async () => {}) } : {})
  } satisfies AgentRuntime
}
const self = { owner: 'test', device: 'local' }

it('routes concurrent events, approval callbacks, queueing and disconnect by agent generation', async () => {
  const h = new Studio(self, initial(), () => {}, () => {})
  try {
    const a = runtime('codex'), b = runtime('antigravity')
    const first = h.attachAgent(a), second = h.attachAgent(b)
    const x = h.thread(h.create('.', 'old'))
    const y = h.thread(h.create('.', 'new', 'antigravity'))
    await Promise.all([h.input(x, 'one'), h.input(y, 'two')])
    await vi.waitFor(() => expect([h.data.active[x.id]?.turn, h.data.active[y.id]?.turn]).toEqual(['turn', 'turn']))
    await h.input(y, 'queue')
    expect(h.data.queues[y.id]).toHaveLength(1)
    const reply = vi.fn(), other = vi.fn()
    const params = { threadId: 'same', turnId: 'turn' }
    first('item/fileChange/requestApproval', params, reply, 1)
    second('item/fileChange/requestApproval', params, other, 1)
    expect(x.prompts).toHaveLength(1)
    expect(y.prompts).toHaveLength(1)
    first('serverRequest/resolved', { ...params, requestId: 1 })
    expect(x.prompts).toHaveLength(0)
    expect(y.prompts).toHaveLength(1)
    h.disconnect('offline', 'codex')
    expect(h.data.active[x.id]).toBeUndefined()
    expect(h.data.active[y.id].turn).toBe('turn')
    h.attachAgent(a)
    await h.input(x, 'resume')
    await vi.waitFor(() => expect(h.data.active[x.id]?.turn).toBe('turn'))
    first('turn/completed', { threadId: 'same', turn: { id: 'turn', status: 'completed' } })
    expect(h.data.active[x.id].turn).toBe('turn')
    await h.handle({ type: 'stop', id: y.id })
    expect(b.interrupt).toHaveBeenCalledOnce()
    expect(a.interrupt).not.toHaveBeenCalled()
  } finally { h.close() }
})

it('persists overlapping native IDs and never sends offline agent work to Codex', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agents-'))
  const db = new StudioDatabase(dir)
  const h = new Studio(self, db.load(), (s,w) => db.save(s,w), () => {})
  try {
    h.attachAgent(runtime('codex'))
    h.attachAgent(runtime('antigravity'))
    const x = h.thread(h.create('.', 'old'))
    const y = h.thread(h.create('.', 'new', 'antigravity'))
    x.threadId = y.threadId = 'same'
    delete x.agent
    h.close()
    const restored = new Studio(self, db.load(), () => {}, () => {})
    const codex = runtime('codex')
    restored.attachAgent(codex)
    try {
      expect(restored.thread(y.id)).toMatchObject({ agent:'antigravity', threadId:'same' })
      await restored.handle({ type: 'prepare', id: x.id })
      await expect(restored.input(restored.thread(y.id), 'private')).rejects.toThrow()
      expect(codex.open).toHaveBeenCalledOnce()
      expect(codex.start).not.toHaveBeenCalled()
    } finally { restored.close() }
  } finally { db.close(); rmSync(dir, {recursive:true, force:true}) }
})

it('queues offline phone delivery once and catches up its schedule only on the bound assistant', async () => {
  const h = new Studio({ ...self, im: {
    transport: 'maiim', human: 'A', self: 'device', expires: Date.now() + 60000, peers: {}
  } }, initial(), () => {}, () => {})
  try {
    const a = runtime('codex'), b = runtime('antigravity')
    h.attachAgent(a)
    h.attachAgent(b)
    h.box.attach({ close() {}, async send() {} })
    const t = h.thread(h.create('.', 'mobile', 'antigravity'))
    const task = h.schedule(t, { operation: 'create', name: 'daily', timeZone: 'Asia/Shanghai',
      days: [1, 2, 3, 4, 5, 6, 7], time: '08:00', prompt: 'daily-check' })
    h.disconnect('offline', b.id)
    const msg = encode(frame(phone, h.box.addr(t.id), 'input', 'hello'))
    h.box.receive('A', msg)
    h.box.receive('A', msg)
    task.nextRun = Date.now() - 1000
    const due = task.nextRun
    h.tick()
    expect(task.nextRun).toBe(due)
    expect(h.data.queues[t.id]).toHaveLength(1)
    const events = h.attachAgent(b)
    await vi.waitFor(() => expect(h.data.active[t.id]?.turn).toBe('turn'))
    expect(b.start).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('hello') }))
    events('turn/completed', { threadId: 'same', turn: { id: 'turn', status: 'completed' } })
    await vi.waitFor(() => expect(b.start).toHaveBeenCalledTimes(2))
    expect(h.data.active[t.id].scheduleId).toBe(task.id)
    expect(b.open).toHaveBeenCalledOnce()
    expect(a.open).not.toHaveBeenCalled()
    expect(a.start).not.toHaveBeenCalled()
  } finally { h.close() }
})

it('ignores stale model catalogs and preserves provider identity when forking', async () => {
  const h = new Studio(self, initial(), () => {}, () => {})
  const model = (id: string) => ({ id, label: id, efforts: ['low'], defaultEffort: 'low' })
  try {
    let release!: () => void
    h.attachAgent({ ...runtime('codex'), models: async () => [model('codex-only')] })
    h.attachAgent({ ...runtime('antigravity'), models: async () => {
      await new Promise<void>(resolve => { release = resolve })
      return [model('stale')]
    } })
    h.disconnect('offline', 'antigravity')
    const fork = vi.fn(async () => ({ id: 'forked', parent: 'same' }))
    h.attachAgent({ ...runtime('antigravity'), models: async () => [model('current')], fork })
    release()
    await new Promise(resolve => setImmediate(resolve))
    const t = h.thread(h.create('.', 'history', 'antigravity'))
    t.threadId = 'same'
    for (const id of ['stale', 'codex-only']) {
      await expect(h.handle({ type: 'configure', id: t.id, model: id, effort: 'low' })).rejects.toThrow()
    }
    await h.handle({ type: 'configure', id: t.id, model: 'current', effort: 'low' })
    t.items.push({ id: 'end', jobId: 'one', turnId: 'turn', source: 'antigravity', kind: 'assistant',
      status: 'completed', phase: 'final_answer', text: 'done' })
    const child = h.thread(await h.fork(t, 'end'))
    expect(child).toMatchObject({ agent: 'antigravity', threadId: 'forked', model: 'current' })
    expect(fork).toHaveBeenCalledWith('same', 'turn', '.', 'current')
  } finally { h.close() }
})
