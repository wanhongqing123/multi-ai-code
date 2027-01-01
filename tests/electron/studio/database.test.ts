import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { StudioDatabase } from '../../../electron/studio/database'
import { Studio, initial } from '../../../electron/studio/studio'
import { encode, frame, phone } from '../../../electron/studio/protocol'
import type { Item } from '../../../electron/studio/types'
import type { Json } from '../../../electron/studio/codex'

// Exercise the real native binding and transaction boundary with disposable profiles.
const dirs: string[] = []
const dbs: Array<{ close(): void }> = []
function folder() {
  const path = mkdtempSync(join(tmpdir(), 'studio-db-'))
  dirs.push(path)
  return path
}
function start(path: string) {
  const db = new StudioDatabase(path)
  const calls: { method: string; params: Json }[] = []
  const h = new Studio(
    {
      owner: 'owner',
      device: 'd',
      im: {
        transport: 'maiim' as const,
        human: 'phone',
        self: 'demo',
        // Deliberately inject an extra field to test the persistence allowlist.
        ...{ token: 'never-persist-this' },
        expires: Date.now() + 100000,
        peers: {}
      }
    },
    db.load(),
    (s, w) => db.save(s, w),
    () => {},
    undefined, undefined, undefined, join(path, 'codex')
  )
  dbs.push({
    close: () => {
      h.close()
      db.close()
    }
  })
  h.attach({
    close() {},
    async call(method, params) {
      calls.push({ method, params })
      return method.startsWith('thread/')
        ? { thread: { id: params.threadId ?? 'native-' + calls.length } }
        : { turn: { id: 'turn-' + calls.length } }
    }
  })
  return { db, h, calls }
}
const flush = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => {
  while (dbs.length) dbs.pop()!.close()
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true })
  vi.restoreAllMocks()
})
function rows(root: string) {
  const db = new Database(join(root, 'maistudio.sqlite'), { readonly: true })
  try {
    return db.prepare('SELECT * FROM conversation ORDER BY created_at_ms,seq').all() as Json[]
  } finally {
    db.close()
  }
}
function finish(h: Studio, id: string, text: string) {
  const threadId = h.thread(id).threadId,
    turnId = h.data.active[id].turn
  h.receive('item/completed', {
    threadId,
    turnId,
    item: { type: 'agentMessage', id: 'reply', phase: 'final_answer', text }
  })
  h.receive('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
}

// A delayed relay request can arrive after the source has changed and the
// desktop has restarted. Read only the original, grant-bound snapshot.
it('keeps offline edits paired with their original detail through SQLite restart', async () => {
  const root = folder()
  const { h } = start(root)
  h.self.im!.grant_id = 'original'
  const session = h.create(root, 'files')
  const t = h.thread(session)
  await h.input(t, 'add')
  await flush()
  const changes = [{ path: 'first.txt', kind: { type: 'add' }, diff: 'earlier' }]
  h.receive('item/completed', {
    threadId: t.threadId, turnId: h.data.active[session].turn,
    item: { type: 'fileChange', id: 'first', status: 'completed', changes }
  })
  finish(h, session, 'ok')
  const step = JSON.parse(h.data.mail.pending[0].text)
  expect(step.parts[0].file.path).toBe('first.txt')
  expect(JSON.stringify(h.data.mail.pending)).not.toContain('earlier')
  dbs.pop()!.close()
  writeFileSync(join(root, 'first.txt'), 'now')
  const restored = start(root).h
  const target = { device: 'd', grant: 'original', session, turn: step.turnId, item: step.id }
  restored.self.im!.grant_id = 'original'
  expect(restored.readDetail(target)).toEqual({ content: 'earlier', truncated: false })
  restored.self.im!.grant_id = 'replacement'
  expect(restored.readDetail(target)).toBeUndefined()
  expect(restored.readDetail({ ...target, grant: 'replacement' })).toBeUndefined()
})

it('stores text, timestamps, attachments and sources without importing old history', async () => {
  const path = folder(),
    legacy = join(path, 'workspace.json')
  writeFileSync(legacy, 'not a Studio database')
  const { db, h } = start(path)
  expect(h.data).toEqual(initial())
  const id = h.create('/work/example', 'notes')
  const sketch = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC'
  await h.input(h.thread(id), 'diagram', { sketch })
  await flush()
  await h.input(h.thread(id), 'steer')
  const text = '正文'.repeat(40000)
  finish(h, id, text)
  const saved = rows(path)
  expect(saved.map((x) => x.text)).toEqual(['diagram', 'steer', text])
  expect(
    saved.every((x) => x.created_at_ms > 0 && x.job_id === saved[0].id && x.turn_id === saved[0].turn_id)
  ).toBe(true)
  expect(saved[0]).toMatchObject({ source: 'local', cwd: '/work/example', attachment_mime: 'image/png' })
  expect(saved[2]).toMatchObject({ source: 'codex', phase: 'final_answer' })
  expect(db.sketch(id, saved[0].id)).toBe(sketch)
  expect(() => db.sketch('another', saved[0].id)).toThrow()
  expect(readFileSync(legacy, 'utf8')).toBe('not a Studio database')
  expect(start(folder()).h.data.threads).toHaveLength(0)
  expect(JSON.stringify(db.load())).not.toContain('never-persist-this')
})

it('restores queued work, interrupts submitted work, and retains receipt deduplication', async () => {
  const path = folder(),
    { h } = start(path)
  const id = h.create('/repo', 'queue')
  const request = frame(phone, h.box.addr(id), 'input', 'from IM')
  h.box.receive('phone', encode(request))
  await flush()
  const sketch = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC'
  // Phone-origin turns now accept owner steers. A pending approval
  // keeps this request separate so restart still exercises queue recovery.
  h.receive('item/commandExecution/requestApproval', {
    threadId: h.thread(id).threadId, turnId: h.data.active[id].turn, command: 'pwd'
  }, () => {}, 1)
  await h.input(h.thread(id), 'queued', { sketch })
  dbs.pop()!.close()
  const restored = start(path)
  restored.h.box.receive('phone', encode(request))
  await flush()
  const turns = restored.calls.filter((x) => x.method === 'turn/start')
  expect(turns).toHaveLength(1)
  expect(turns[0].params.input).toEqual([
    { type: 'text', text: 'queued' },
    { type: 'image', url: sketch }
  ])
  expect(rows(path).map((x) => x.source)).toEqual(['im', 'local'])
  expect(rows(path)[0]).toMatchObject({ packet_id: request.id, peer_device: 'owner', direction: 'in' })
  expect(restored.h.thread(id).items.some((x) => x.kind === 'error')).toBe(true)
})

it('links both sides of a collaboration while preserving source message order and status', async () => {
  const path = folder(),
    { h } = start(path)
  const a = h.create('/repo', 'one'),
    b = h.create('/repo', 'two')
  const sent = await h.box.send(h.thread(a), h.box.addr(b), 'help')
  await flush()
  finish(h, b, 'done')
  const messages = rows(path)
  expect(messages).toHaveLength(4)
  expect(messages[0]).toMatchObject({
    session_id: a,
    packet_id: sent.messageId,
    peer_session: b,
    direction: 'out',
    status: '已完成'
  })
  expect(messages[1]).toMatchObject({
    session_id: b,
    packet_id: sent.messageId,
    peer_session: a,
    direction: 'in'
  })
  expect(messages[3]).toMatchObject({ session_id: a, reply_to: sent.messageId, text: 'done' })
})

it('rolls back metadata and messages together and permits retry after a failed transaction', () => {
  const path = folder(),
    { db, h } = start(path)
  const id = h.create('/repo', 'before')
  h.thread(id).name = 'after'
  const item: Item = { id: 'msg', kind: 'user', source: 'local', text: 'hello', timestamp: 1 }
  expect(() => db.save(h.data, new Map([[item, { sessionId: 'bad' }]]))).toThrow()
  expect(db.load().threads[0].name).toBe('before')
  db.save(h.data, new Map([[item, { sessionId: id }]]))
  expect(rows(path)[0]).toMatchObject({ session_name: 'after', text: 'hello' })
})

it('keeps an advanced schedule cursor and pending job atomic across restart and deletion', async () => {
  const path = folder(),
    { h } = start(path)
  const t = h.thread(h.create('/work', 'scheduled'))
  const task = h.schedule(t, {
    operation: 'create',
    days: [1, 2, 3, 4, 5, 6, 7],
    timeZone: 'Asia/Shanghai',
    time: '09:00',
    name: 'report',
    prompt: 'summarize'
  })
  await h.input(t, 'busy')
  await flush()
  h.tick(task.nextRun!)
  const next = task.nextRun
  dbs.pop()!.close()
  const { h: resumed, calls } = start(path)
  await flush()
  expect(calls.filter((x) => x.method === 'turn/start')).toHaveLength(1)
  const restored = resumed.thread(t.id)
  expect(restored.schedules?.[0].nextRun).toBe(next)
  finish(resumed, t.id, 'ready')
  const events = rows(path).filter((x) => x.schedule_id)
  expect(events.map((x) => x.text)).toEqual(['summarize', 'ready'])
  expect(events[0].job_id).toBe(events[1].job_id)
  dbs.pop()!.close()
  const last = start(path)
  last.h.schedule(last.h.thread(t.id), { operation: 'delete', scheduleId: task.id })
  expect(last.db.load().threads[0].schedules).toBeUndefined()
  expect(rows(path)).toHaveLength(3)
})

it('keeps ordered pictures distinct from a sketch when restoring a queued turn', async () => {
  const path = folder(),
    { h } = start(path),
    id = h.create('/repo', 'photos')
  const sketch = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC'
  const urls = [sketch + 'AAAA', sketch + 'AAAB']
  h.box.receive('phone', encode(frame(phone, h.box.addr(id), 'input', 'busy')))
  await flush()
  // Phone-origin turns now accept owner steers. A pending approval
  // keeps this request separate so restart still exercises queue recovery.
  h.receive('item/commandExecution/requestApproval', {
    threadId: h.thread(id).threadId, turnId: h.data.active[id].turn, command: 'pwd'
  }, () => {}, 1)
  await h.input(h.thread(id), '', {
    sketch,
    files: urls.map((url, i) => ({ url, kind: 'image', name: i + '.png' }))
  })
  const msg = h.thread(id).items.at(-1)!
  expect(JSON.stringify(msg)).not.toContain('base64')
  dbs.pop()!.close()
  const { db, calls } = start(path)
  await flush()
  expect(db.sketch(id, msg.id)).toBe(sketch)
  expect(db.picture(id, msg.id, 0)).toBe(urls[0])
  expect(db.picture(id, msg.id, 1)).toBe(urls[1])
  expect(() => db.picture('elsewhere', msg.id, 0)).toThrow()
  expect(calls.find((c) => c.method === 'turn/start')?.params.input).toEqual(
    [sketch, ...urls].map((url) => ({ type: 'image', url }))
  )
})

// The transport belongs to the queued envelope only. A fresh device grant
// can drain the same outbox without writing bearer credentials to SQLite.
it('restores a MaiIM outbox with stable frame IDs under a new device grant', async () => {
  const path = folder()
  const { h } = start(path)
  const im = {
    transport: 'maiim' as const, token: 'test-only-grant',
    human: 'phone', self: 'me', peers: {}, expires: Date.now() + 60000
  }
  h.self.im = im
  const id = h.create('/repo', 'native')
  const job = frame(phone, h.box.addr(id), 'input', 'offline reply')
  h.box.receive('phone', encode(job))
  await flush()
  finish(h, id, 'done')
  await flush()
  const pending = h.data.mail.pending
  expect(pending.map(p => p.kind)).toEqual(['receipt', 'result'])
  dbs.pop()!.close()
  const { h: restored } = start(path)
  expect(restored.data.mail.pending).toEqual(pending)
  expect(JSON.stringify(restored.data)).not.toContain(im.token)
  const renewed = { ...im, token: 'renewed' }
  restored.self.im = renewed
  const sent: Json[] = []
  restored.box.attach({close() {}, async send(_, wire) { sent.push(JSON.parse(wire)) }})
  restored.box.onlineChanged(true)
  await flush()
  expect(sent.filter(p => p.replyTo === job.id).map(p => p.id)).toEqual(pending.map(p => p.id))
  expect(sent.every(p => !Object.hasOwn(p, 'via'))).toBe(true)
  expect(restored.data.mail.pending).toEqual([])
})

it('rolls back the inbox reservation when SQLite rejects one delivery and runs its retry once', async () => {
  const { db, h, calls } = start(folder())
  const first = h.create('/repo', 'retry')
  const second = h.create('/repo', 'independent')
  const one = encode(frame(phone, h.box.addr(first), 'input', 'one'))
  const two = encode(frame(phone, h.box.addr(second), 'input', 'two'))
  vi.spyOn(db, 'save').mockImplementationOnce(() => { throw Error('temporary storage failure') })
  expect(() => h.box.receive('phone', one)).toThrow('temporary storage failure')
  h.box.receive('phone', two)
  await flush()
  expect(db.load().queues[first]).toHaveLength(0)
  expect(h.thread(first).items).toHaveLength(0)
  expect(Object.values(db.load().mail.seen)).toHaveLength(1)
  h.box.receive('phone', one)
  h.box.receive('phone', one)
  await flush()
  expect(h.thread(first).items).toHaveLength(1)
  expect(h.thread(second).items).toHaveLength(1)
  expect(calls.filter(c=>c.method==='turn/start')).toHaveLength(2)
})

// Long replies are one logical item per sequence. Reopening SQLite must
// preserve both the ordered parts and the one terminal marker, with no resend
// of the original task when the phone retries its input.
it('restores public commentary and a long final reply in order across an offline restart', async () => {
  const path = folder()
  const { h } = start(path)
  const id = h.create('/repo', 'offline')
  const input = frame(phone, h.box.addr(id), 'input', 'check')
  h.box.receive('phone', encode(input))
  await flush()
  const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
  const body = '中文🙂"\\\n'.repeat(1400)
  for (const [key, text] of [['first', 'hello'], ['long/item', body]]) {
    const phase = key === 'first' ? 'commentary' : 'partial_answer'
    const item = { type: 'agentMessage', id: key, phase, text }
    h.receive('item/completed', { ...ids, item })
    h.receive('item/completed', { ...ids, item })
  }
  finish(h, id, body + 'end')
  const pending = h.data.mail.pending
  const terminal = pending.at(-1)!
  expect(terminal).toMatchObject({ kind: 'result', replyTo: input.id, text: '已完成（长答复见分段消息）' })
  expect(terminal.id).toMatch(/^end-final-[0-9a-f]{64}$/)
  dbs.pop()!.close()
  const { h: restored, calls } = start(path)
  expect(restored.data.mail.pending).toEqual(pending)
  const sent: Json[] = []
  restored.box.attach({ close() {}, async send(_, wire) {
    expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(10000)
    sent.push(JSON.parse(wire))
  } })
  restored.box.onlineChanged(true)
  await flush()
  const frames = sent.filter(p => p.replyTo === input.id)
  expect(frames.map(p => p.id)).toEqual(pending.map(p => p.id))
  expect(frames[0].kind).toBe('receipt')
  const events = frames.slice(1, -1).map(p => JSON.parse(p.text))
  expect(events.map(e => e.seq)).toEqual(events.map(e => e.seq).sort())
  expect(events[0]).toMatchObject({ messageVersion: 1, seq: 1, parts: [{kind:'text', text:'hello'}] })
  expect(events[0].fragment).toBeUndefined()
  for (const seq of [2, 3]) {
    const parts = events.filter(e => e.seq === seq)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.map(p => p.parts[0].text).join('')).toBe(seq === 2 ? body : body + 'end')
    const itemId = seq === 2 ? parts[0].id : terminal.id.slice(4)
    parts.forEach((p, i) => expect(p).toMatchObject({ id:itemId, fragment:{index:i+1, count:parts.length} }))
  }
  restored.box.receive('phone', encode(input))
  await flush()
  expect(sent.at(-1)).toEqual(frames.at(-1))
  expect(calls).toEqual([])
})

// The interrupted turn can be followed by a successful one. A restart
// must still retire stale activity without replaying its shell command.
it('closes unfinished command rows on recovery and keeps the failed sibling and partial output', async () => {
  const root = folder()
  const { h } = start(root)
  const id = h.create('/repo', 'restart')
  await h.input(h.thread(id), 'inspect')
  await flush()
  const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
  h.receive('item/completed', {
    ...ids, item: { id: 'one', type: 'commandExecution', status: 'failed', command: 'ps' }
  })
  h.receive('item/started', { ...ids, item: { id: 'two', type: 'commandExecution', command: 'ls' } })
  h.receive('item/commandExecution/outputDelta', { ...ids, itemId: 'two', delta: 'partial' })
  h.receive('turn/plan/updated', { ...ids, plan: [{ step: 'check', status: 'inProgress' }] })
  dbs.pop()!.close()
  const { h: restored, calls } = start(root)
  await flush()
  expect(calls).toHaveLength(0)
  const thread = restored.thread(id)
  expect(thread.status).toBe('interrupted')
  expect(thread.items.filter(i => i.kind === 'command')).toMatchObject([
    { status: 'failed' }, { status: 'interrupted', text: 'partial' }
  ])
  expect(thread.plan?.[0].status).not.toBe('inProgress')
  await restored.input(thread, 'another request')
  await flush()
  finish(restored, id, 'ok')
  dbs.pop()!.close()
  const { h: reopened } = start(root)
  expect(reopened.thread(id).status).toBe('completed')
  expect(reopened.thread(id).items.find(i => i.title === 'ls')?.status).toBe('interrupted')
})

// Simulate the historical database after the old app recovered the turn
// but left the tool in progress. A live disconnect should behave the same.
it('repairs historical pending tools even after the active job has been removed', async () => {
  const root = folder()
  const { h } = start(root)
  const id = h.create('/repo', 'old')
  await h.input(h.thread(id), 'inspect')
  await flush()
  const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
  h.receive('item/started', { ...ids, item: { id: 't', type: 'mcpToolCall', tool: 'inspect' } })
  h.disconnect('offline')
  const tool = h.thread(id).items.find(i => i.kind === 'tool')!
  expect(tool.status).toBe('interrupted')
  dbs.pop()!.close()
  const legacy = new Database(join(root, 'maistudio.sqlite'))
  legacy.prepare("UPDATE messages SET status='inProgress' WHERE id=?").run(tool.id)
  legacy.close()
  const { h: restored } = start(root)
  expect(restored.thread(id).items.find(i => i.id === tool.id)?.status).toBe('interrupted')
  expect(restored.thread(id).items.filter(i => i.kind === 'error')).toHaveLength(1)
})

// The task clock follows the active job, not the last bubble or a sum
// of possibly overlapping command durations.
it('keeps a single task clock through tool replay, steering, completion and restart', async () => {
  const path = folder()
  const { h } = start(path)
  const id = h.create('/repo', 'job')
  const t = h.thread(id)
  expect(t.run).toBeUndefined()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10000)
  await h.input(t, 'inspect')
  await flush()
  const job = h.data.active[id]
  const ids = { threadId: t.threadId, turnId: job.turn }
  expect(t.run).toEqual({ jobId: job.id, startedAt: 10000 })
  clock.mockReturnValue(11000)
  const item = { id: 'one', type: 'commandExecution', command: 'ls' }
  h.receive('item/started', { ...ids, item })
  h.receive('item/started', { ...ids, item })
  clock.mockReturnValue(12000)
  h.receive('item/commandExecution/outputDelta', { ...ids, itemId: 'one', delta: 'a' })
  await h.input(t, 'more')
  expect(t.run?.jobId).toBe(job.id)
  const completed = { ...item, status: 'completed', durationMs: 3000 }
  h.receive('item/completed', { ...ids, item: completed })
  h.receive('item/completed', { ...ids, item: completed })
  expect(t.items.filter(i => i.kind === 'command')).toHaveLength(1)
  clock.mockReturnValue(15000)
  finish(h, id, 'ok')
  expect(t.run).toEqual({ jobId: job.id, startedAt: 10000, durationMs: 5000 })
  dbs.pop()!.close()
  clock.mockReturnValue(30000)
  const { h: restored } = start(path)
  expect(restored.thread(id).run).toEqual(t.run)
  await restored.input(restored.thread(id), 'next')
  await flush()
  expect(restored.thread(id).run?.jobId).not.toBe(job.id)
  expect(restored.thread(id).run?.durationMs).toBeUndefined()
})

// Desktop copies are one-way output, including while the phone and transport
// are both offline. Reconnecting drains the original packets without a task.
it('persists only new public desktop answers and replays their IDs after restart', async () => {
  const path = folder()
  const { h } = start(path)
  const id = h.create('/private', 'desktop')
  await h.input(h.thread(id), 'PRIVATE input')
  await flush()
  const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
  const emit = (item: Json) => h.receive('item/completed', { ...ids, item })
  emit({ type: 'commandExecution', id: 'cmd', command: 'PRIVATE cmd', aggregatedOutput: 'PRIVATE output' })
  emit({ type: 'reasoning', id: 'reason', text: 'PRIVATE reason' })
  emit({ type: 'agentMessage', id: 'bad', phase: 'commentary', text: 'PRIVATE failed', status: 'failed' })
  emit({ type: 'agentMessage', id: 'hidden', text: 'PRIVATE hidden', moderation: { display: { mode: 'hide' } } })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'x', delta: 'PRIVATE delta' })
  for (const phase of ['commentary','partial_answer']) {
    const item = { type: 'agentMessage', id: phase, phase, text: phase + ' answer' }
    emit(item)
    emit(item)
  }
  const long = '回答🌳'.repeat(1500)
  finish(h, id, long)
  const pending = structuredClone(h.data.mail.pending)
  expect(pending.at(-1)?.id).toMatch(/^end-final-[a-f0-9]{64}$/)
  expect(pending[0].replyTo).toMatch(/^desktop-[0-9a-f-]{36}$/)
  expect(pending.every(p => p.replyTo === pending[0].replyTo && p.from.session === id)).toBe(true)
  expect(JSON.stringify(pending)).not.toContain('PRIVATE')
  expect(h.data.mail.seen).toEqual({})
  const steps = pending.slice(0,-1).map(p => JSON.parse(p.text))
  expect(steps.slice(0,2).map(s => s.seq)).toEqual([1,2])
  expect(steps.every(s => s.parts.length === 1 && s.parts[0].kind === 'text')).toBe(true)
  expect(steps.filter(s => s.seq === 3).map(s => s.parts[0].text).join('')).toEqual(long)
  dbs.pop()!.close()
  const { h: restored, calls } = start(path)
  const sent: Json[] = []
  restored.box.attach({close() {}, async send(_, wire) { sent.push(JSON.parse(wire)) }})
  restored.box.onlineChanged(true)
  await flush()
  expect(sent.filter(p => p.replyTo).map(p => p.id)).toEqual(pending.map(p => p.id))
  expect(calls).toHaveLength(0)
  expect(restored.data.mail.pending).toEqual([])
  dbs.pop()!.close()
  expect(start(path).h.data.mail.pending).toEqual([])
})

// One Codex turn can emit another final after a local steer. The history
// service accepts one terminal result per desktop reply group, even offline.
it.each(['second', '长回复'.repeat(1000)])('keeps consecutive desktop finals distinct through replay %#', async text => {
  const path = folder()
  const { h, calls } = start(path)
  const t = h.thread(h.create('/repo', 'desktop'))
  await h.input(t, 'PRIVATE start')
  await flush()
  const ids = { threadId: t.threadId, turnId: h.data.active[t.id].turn }
  const emit = (id: string, phase: string, text: string) =>
    h.receive('item/completed', { ...ids, item: { id, type: 'agentMessage', phase, text } })
  emit('intro', 'commentary', 'one')
  emit('first', 'final_answer', 'first')
  await h.input(t, 'PRIVATE correction')
  emit('first', 'final_answer', 'first')
  emit('follow', 'commentary', 'two')
  finish(h, t.id, text)
  expect(calls.filter(c => c.method === 'turn/start')).toHaveLength(1)
  expect(calls.filter(c => c.method === 'turn/steer')).toHaveLength(1)
  const queued = structuredClone(h.data.mail.pending)
  const results = queued.filter(p => p.kind === 'result')
  expect(results).toHaveLength(2)
  expect(results[0].replyTo).not.toBe(results[1].replyTo)
  expect(queued.slice(0, 2).every(p => p.replyTo === results[0].replyTo)).toBe(true)
  expect(queued.slice(2).every(p => p.replyTo === results[1].replyTo)).toBe(true)
  expect(JSON.stringify(queued)).not.toContain('PRIVATE')
  dbs.pop()!.close()

  // Only the relay responds. There is no phone client or read receipt.
  const restored = start(path)
  const sent: Json[] = []
  restored.h.box.attach({ close() {}, async send(_, wire) { sent.push(JSON.parse(wire)) } })
  restored.h.box.onlineChanged(true)
  await flush()
  const keys = (p: Json) => [p.id, p.replyTo]
  expect(sent.filter(p => p.replyTo).map(keys)).toEqual(queued.map(keys))
  expect(restored.h.data.mail.pending).toEqual([])
  expect(restored.h.thread(t.id).items.filter(i => i.kind === 'error')).toEqual([])
  expect(restored.calls).toEqual([])
})

// Crash recovery must close every phone request without replaying any
// accepted steer, even if the turn began on the desktop.
it('restores a mixed turn as interrupted and deduplicates every phone correction', async () => {
  const path = folder()
  const { h, calls } = start(path)
  const t = h.thread(h.create('/repo', 'mixed'))
  await h.input(t, 'start')
  await flush()
  const wires = ['correct', 'again'].map(text => encode(frame(phone, h.box.addr(t.id), 'input', text)))
  for (const wire of wires) h.box.receive('phone', wire)
  await flush()
  expect(calls.filter(c => c.method === 'turn/steer')).toHaveLength(2)
  dbs.pop()!.close()
  const restored = start(path)
  for (const wire of wires) restored.h.box.receive('phone', wire)
  await flush()
  expect(restored.calls).toEqual([])
  expect(Object.values(restored.h.data.mail.seen).map(p => p.kind)).toEqual(['error', 'error'])
})

// Cover the original warning through the real mailbox, database and SDK.
// Synthetic 409s model a server refusal without touching a live account.
it('does not automatically upload paths from Markdown or unattended turns', async () => {
  const path = folder()
  const { h } = start(path)
  const id = h.create(path, 'private')
  const t = h.thread(id)
  await h.input(t, 'look')
  await flush()
  const job = h.data.active[id]
  const original = join(path, 'codex', 'generated_images', t.threadId!, 'exec-output.png')
  const event = {
    threadId: t.threadId, turnId: job.turn,
    item: { type: 'imageGeneration', id: 'first', savedPath: original, status: 'completed' }
  }
  job.scheduleId = 'scheduled'
  h.receive('item/completed', event)
  job.scheduleId = undefined
  job.origin = frame({ device: 'peer', session: 'delegated' }, h.box.addr(id), 'input', 'task')
  h.receive('item/completed', { ...event, item: { ...event.item, id: 'second' } })
  job.origin = undefined
  finish(h, id, '![not an upload](private.png)')
  expect(h.data.mail.pending.map(packet => packet.kind)).toEqual(['result'])
})

it('links a rejected desktop final to the local warning without recording its contents', async () => {
  const { openDeliveryLog, flushDeliveryLog } = await import('../../../electron/studio/deliveryLog')
  const { connectMaiIm } = await import('../../../electron/studio/maiim')
  const path = folder()
  openDeliveryLog(path, '7.1.1')
  const { h } = start(path)
  const t = h.thread(h.create('/repo', 'desktop'))
  await h.input(t, 'private-start')
  await flush()
  finish(h, t.id, 'private-answer')
  const im = { transport: 'maiim' as const, token: 'private-token', self: 'demo', human: 'phone',
    peers: {}, expires: Date.now() + 60000 }
  h.box.attach(connectMaiIm('http://127.0.0.1:19111', 'd', im, path, {
    online: ready => h.box.onlineChanged(ready), expired() {}, profile() {}, receive() {}, roster() {}
  }, async (url, init) => {
    if (url.endsWith('/poll')) return Response.json({ messages: [], more: false })
    if (url.endsWith('/roster')) return Response.json({ ...im, devices: [] })
    const body = JSON.parse(String(init.body))
    if (body.frame.kind === 'result') return new Response(null, { status: 409 })
    return Response.json({ ok: true, id: 'hint' })
  }))
  await vi.waitFor(() => expect(h.data.mail.pending).toEqual([]))
  expect(t.items.some(item => item.text === '回复未能同步至 MaiChat，请在本机查看')).toBe(true)
  h.box.detach()
  flushDeliveryLog()
  const raw = readFileSync(join(path, 'logs', 'delivery.jsonl'), 'utf8')
  expect(raw).not.toMatch(/private-|never-persist-this/)
  const rows = raw.trim().split('\n').map(line => JSON.parse(line))
  const group = rows.find(row => row.event === 'final').group
  const events = rows.filter(row => row.group === group && row.kind === 'result')
  expect(events.map(row => row.event)).toEqual([
    'queued', 'attempt', 'completion', 'sdk_failed', 'rejected', 'local_warning'
  ])
  expect(events[3]).toMatchObject({ status: 409, code: 'conflict' })
  expect(new Set(events.map(row => row.frame)).size).toBe(1)
})

it('retains the same delivery tag across a lost reply, restart and successful retry', async () => {
  const { openDeliveryLog, flushDeliveryLog } = await import('../../../electron/studio/deliveryLog')
  const path = folder()
  openDeliveryLog(path, '7.1.1')
  const { h } = start(path)
  const t = h.thread(h.create('/repo', 'desktop'))
  await h.input(t, 'private-start')
  await flush()
  finish(h, t.id, 'private-answer')
  h.box.attach({ close() {}, async send(_, wire) {
    if (JSON.parse(wire).kind === 'result') throw Error('private-network-error')
  } })
  h.box.onlineChanged(true)
  await flush()
  expect(h.data.mail.pending).toHaveLength(1)
  dbs.pop()!.close()
  openDeliveryLog(path, '7.1.1')
  const restored = start(path).h
  restored.box.attach({ close() {}, async send() {} })
  restored.box.onlineChanged(true)
  await flush()
  expect(restored.data.mail.pending).toEqual([])
  flushDeliveryLog()
  const raw = readFileSync(join(path, 'logs', 'delivery.jsonl'), 'utf8')
  expect(raw).not.toContain('private-')
  const events = raw.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'result')
  expect(events.map(e => e.event)).toEqual(['queued', 'attempt', 'retry', 'attempt', 'accepted'])
  expect(events[2].retry_ms).toBe(10000)
  expect(new Set(events.map(e => e.frame)).size).toBe(1)
})

// Generated images share the durable message outbox. A lost relay response
// must never change the attachment ID or turn the local path into a text reply.
it.each(['retry', 'deleted', 'reauthorized'])('recovers a queued generated image after %s', async scenario => {
  const path = folder()
  const { openDeliveryLog, flushDeliveryLog } = await import('../../../electron/studio/deliveryLog')
  openDeliveryLog(path, '7.1.1')
  const { h } = start(path)
  const id = h.create(path, 'draw')
  const t = h.thread(id)
  await h.input(t, '画一张图')
  await flush()
  const dir = join(path, 'codex', 'generated_images', t.threadId!)
  mkdirSync(dir, { recursive: true })
  const savedPath = join(dir, 'exec-image.png')
  const bytes = Buffer.from('89504e470d0a1a0a0000000d', 'hex')
  writeFileSync(savedPath, bytes)
  const done = {
    threadId: t.threadId, turnId: h.data.active[id].turn,
    item: { id: 'native-image', type: 'imageGeneration', status: 'completed', savedPath }
  }
  h.receive('item/completed', done)
  h.receive('item/completed', done)
  finish(h, id, '图片完成')
  const pending = h.data.mail.pending
  expect(pending.map(p => p.kind)).toEqual(['attachment', 'result'])
  expect(JSON.stringify(pending)).not.toContain(savedPath)
  const sent: string[] = []
  const attach = (host: Studio, fail: boolean) => {
    host.box.attach({
      close() {},
      async send(_, wire) {
        const item = JSON.parse(wire)
        if (item.kind !== 'changed') sent.push(item.id)
        expect(item.kind).not.toBe('attachment')
      },
      async sendFile(file) {
        sent.push(file.frame.id)
        expect(file.data).toEqual(bytes)
        expect(file.frame.replyTo).toBeUndefined()
        expect(file.frame.to).toEqual(phone)
        expect(JSON.stringify(file.frame)).not.toContain('generated_images')
        if (fail) throw Error('lost receipt')
      }
    })
    host.box.onlineChanged(true)
  }
  if (scenario === 'retry') {
    attach(h, true)
    await vi.waitFor(() => expect(sent).toEqual([pending[0].id]))
  }
  dbs.pop()!.close()
  if (scenario === 'deleted') rmSync(savedPath)
  const { h: restored, calls } = start(path)
  if (scenario === 'reauthorized') restored.self.im!.grant_id = 'different'
  expect(restored.data.mail.pending).toEqual(pending)
  attach(restored, false)
  await vi.waitFor(() => expect(restored.data.mail.pending).toEqual([]))
  expect(calls).toHaveLength(0)
  expect(sent).toEqual(scenario === 'retry'
    ? [pending[0].id, pending[0].id, pending[1].id] : scenario === 'deleted' ? [pending[1].id] : [])
  dbs.pop()!.close()
  const again = start(path).h
  expect(again.data.mail.pending).toEqual([])
  const image = again.thread(id).items.find(i => i.generated)
  expect(image?.generated?.delivery).toBe(scenario === 'retry' ? 'accepted' : 'failed')
  flushDeliveryLog()
  const log = readFileSync(join(path, 'logs', 'delivery.jsonl'), 'utf8')
  expect(log).not.toMatch(/generated_images|exec-image|private pixels/)
  const entries = log.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'attachment')
  expect(entries.at(-1).event).toBe(scenario === 'retry' ? 'accepted' : 'rejected')
  expect(new Set(entries.map(e => e.frame)).size).toBe(1)
})

// An offline notification is a durable desktop reply, not a new owner
// request. Recovery must reuse every ID and never execute the prompt again.
it('replays one long Markdown notification with its original IDs after restart', async () => {
  const path = folder()
  const { h } = start(path)
  const t = h.thread(h.create('/workspace', 'notice'))
  await h.input(t, 'private request')
  await flush()
  const text = '## 构建成功 🌳\n'.repeat(800)
  const receipt = await h.sendMessage(t, text)
  expect(receipt.status).toBe('queued')
  finish(h, t.id, text)
  const pending = h.data.mail.pending
  expect(pending.length).toBeGreaterThan(2)
  expect(pending.at(-1)?.id).toBe(receipt.messageId)
  expect(pending.filter(p => p.kind === 'result')).toHaveLength(1)
  dbs.pop()!.close()
  const restored = start(path)
  const sent: Json[] = []
  restored.h.box.attach({ close() {}, async send(_, wire) {
    const packet = JSON.parse(wire)
    if (packet.replyTo) sent.push(packet)
  } })
  restored.h.box.onlineChanged(true)
  await flush()
  expect(sent.map(p => p.id)).toEqual(pending.map(p => p.id))
  expect(sent.slice(0, -1).map(p => JSON.parse(p.text).parts[0].text).join('')).toBe(text)
  expect(restored.calls).toHaveLength(0)
})

// A failed SQLite transaction must not resurface as a ghost notification
// when another turn later persists the same workspace.
it('discards the unsaved batch while preserving earlier queued notifications', async () => {
  const path = folder()
  const { db, h } = start(path)
  const t = h.thread(h.create('/workspace', 'notice'))
  const first = await h.sendMessage(t, 'saved')
  vi.spyOn(db, 'save').mockImplementationOnce(() => { throw Error('disk full') })
  await expect(h.sendMessage(t, 'unsaved'.repeat(2000))).rejects.toThrow('disk full')
  h.create('/other', 'forces a commit')
  dbs.pop()!.close()
  expect(start(path).h.data.mail.pending).toMatchObject([{ id: first.messageId, text: 'saved' }])
})

// A long outage can outlive the short credential while Codex is still
// producing output. Only the original grant may drain these local records.
it.each(['original', 'replacement'])('handles offline expiry before %s grant reconnects', async grant => {
  const { h, calls } = start(folder())
  const im = h.self.im!
  im.grant_id = 'original'
  const id = h.create('/repo', 'offline')
  const sent: Json[] = []
  const transport = { close() {}, async send(_: string, wire: string) { sent.push(JSON.parse(wire)) } }
  h.box.attach(transport)
  h.box.onlineChanged(true)
  await h.input(h.thread(id), 'edit')
  await flush()
  im.expires = Date.now() - 1
  h.receive('item/completed', {
    threadId: h.thread(id).threadId, turnId: h.data.active[id].turn,
    item: { type: 'fileChange', id: 'file', status: 'completed',
      changes: [{ path: '/repo/test.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' }] }
  })
  h.box.detach()
  finish(h, id, 'done')
  await flush()
  const queued = h.data.mail.pending
  expect(queued.map(p => p.kind)).toEqual(['progress', 'result'])
  expect(queued.every(p => p.sourceGrant === 'original')).toBe(true)
  expect(sent.filter(p => p.replyTo)).toEqual([])
  const expected = grant === 'original' ? queued.map(p => p.id) : []
  im.grant_id = grant
  im.expires = Date.now() + 60000
  h.box.attach(transport)
  h.box.onlineChanged(true)
  await flush()
  expect(sent.filter(p => p.replyTo).map(p => p.id)).toEqual(expected)
  expect(h.data.mail.pending).toEqual([])
  expect(calls.filter(c => c.method === 'turn/start')).toHaveLength(1)
})
