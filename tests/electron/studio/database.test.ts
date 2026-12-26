import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    () => {}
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
