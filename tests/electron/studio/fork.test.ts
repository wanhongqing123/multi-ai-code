import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { StudioDatabase } from '../../../electron/studio/database'
import { Studio, initial } from '../../../electron/studio/studio'
import { forkPoints } from '../../../electron/studio/fork'
import type { Item } from '../../../electron/studio/types'
import type { Json } from '../../../electron/studio/codex'

const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})
function start(db?: StudioDatabase, home?: string) {
  const studio = new Studio({ owner: 'tester', device: 'local' }, db?.load() ?? initial(),
    (s, w) => db?.save(s, w), () => {}, undefined, undefined, undefined, home)
  cleanup.push(() => studio.close())
  let serial = 0
  const call = vi.fn(async (method: string, params: Json): Promise<Json> => {
    if (method === 'thread/fork') return { thread: { id: 'child-' + ++serial, forkedFromId: params.threadId } }
    if (method.startsWith('thread/')) return { thread: { id: params.threadId ?? 'source' } }
    return { turn: { id: 'turn-' + ++serial } }
  })
  studio.attach({ call, close() {} })
  return { studio, call }
}

const answer = (id: string, turnId: string): Item => ({
  id, jobId: turnId, turnId, source: 'codex', kind: 'assistant', text: id, status: 'completed', phase: 'final_answer'
})

it('uses an inclusive native turn once and restores only the copied media and history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-fork-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const db = new StudioDatabase(root)
  cleanup.push(() => db.close())
  const { studio, call } = start(db)
  const t = studio.thread(studio.create(root, '检查构建'))
  const sketch = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC'
  await studio.input(t, 'earlier', { sketch, files: [{ kind: 'image', name: 'drawing.png', url: sketch }] })
  await vi.waitFor(() => expect(studio.data.active[t.id]?.turn).toBeTruthy())
  const turnId = studio.data.active[t.id].turn!
  const at = { threadId: t.threadId, turnId }
  const input = t.items[0].id
  studio.receive('item/completed', { ...at, item: { type: 'agentMessage', id: 'a', text: 'first' } })
  expect(forkPoints(t).size).toBe(0)
  studio.receive('turn/completed', { threadId: t.threadId, turn: { id: turnId, status: 'completed' } })
  const anchor = t.items.at(-1)!
  await studio.input(t, 'later')
  await vi.waitFor(() => expect(studio.data.active[t.id]?.turn).toBeTruthy())
  studio.approvals.set(t.id, 'full')
  const count = call.mock.calls.length
  const id = await studio.fork(t, anchor.id)
  const branch = studio.thread(id)
  expect(call.mock.calls.slice(count)).toEqual([['thread/fork', expect.objectContaining({
    threadId: 'source', lastTurnId: turnId, excludeTurns: true, approvalPolicy: 'on-request'
  })]])
  expect(branch.items.map(item => item.text)).toEqual(['earlier', 'first'])
  expect(branch.items[0]).not.toBe(t.items[0])
  expect(branch.prompts).toEqual([])
  expect(branch.schedules).toBeUndefined()
  expect(studio.data.queues[id]).toEqual([])
  expect(studio.approvalFor(id).mode).toBe('ask')
  expect(db.sketch(id, input)).toBe(sketch)
  expect(db.picture(id, input, 0)).toBe(sketch)
  expect(db.load().threads.find(row => row.id === id)?.threadId).toBe(branch.threadId)
  expect(t.items.at(-1)?.text).toBe('later')
  expect(studio.data.active[t.id]).toBeDefined()
  expect(studio.data.active[id]).toBeUndefined()
  await studio.input(branch, 'child only')
  await vi.waitFor(() => expect(call).toHaveBeenLastCalledWith('turn/start',
    expect.objectContaining({ threadId: branch.threadId, approvalPolicy: 'on-request' })))
})

it('rejects a stale cutoff, a second click, or a failed fork without creating a local shell', async () => {
  const { studio, call } = start()
  const t = studio.thread(studio.create('/work', 'original'))
  t.threadId = 'parent'
  t.items.push(answer('early', '1'), answer('last', '1'), { ...answer('note', '2'), phase: 'commentary' })
  expect([...forkPoints(t)]).toEqual(['last'])
  await expect(studio.fork(t, 'early')).rejects.toThrow()
  expect(call).not.toHaveBeenCalled()
  call.mockRejectedValueOnce(Error('missing turn'))
  const rejected = studio.fork(t, 'last')
  await expect(studio.fork(t, 'last')).rejects.toThrow('正在创建')
  await expect(rejected).rejects.toThrow('missing turn')
  call.mockResolvedValueOnce({ thread: { id: 'parent' } })
  await expect(studio.fork(t, 'last')).rejects.toThrow('标识')
  expect(studio.data.threads).toEqual([t])
  expect(studio.thread(await studio.fork(t, 'last')).items.map(i => i.id)).toEqual(['early', 'last'])
})

it('offers the same completed cutoff to the local tool without inheriting queued work', async () => {
  const { studio } = start()
  const t = studio.thread(studio.create('/work', 'original'))
  t.threadId = 'parent'
  t.items.push({ ...answer('queued', 'other'), kind: 'user' }, answer('last', '1'))
  await studio.input(t, 'fork the last reply')
  await vi.waitFor(() => expect(studio.data.active[t.id]?.turn).toBeTruthy())
  const tool = (args: Json) => new Promise<Json>(resolve => studio.receive('item/tool/call', {
    threadId: t.threadId, turnId: studio.data.active[t.id].turn, tool: 'studio_session_fork', arguments: args
  }, value => resolve(value as Json), 1))
  const list = await tool({ operation: 'list' })
  expect(JSON.parse(list.contentItems[0].text)).toEqual([{ message: 'last', text: 'last' }])
  const created = await tool({ operation: 'create', message: 'last' })
  const child = studio.thread(JSON.parse(created.contentItems[0].text).id)
  expect(child.items.map(i => i.id)).toEqual(['last'])
  expect(child.threadId).not.toEqual(t.threadId)
})


it('restores voice and inherited generation references without sharing the rest of the parent directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-inherit-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const db = new StudioDatabase(root)
  cleanup.push(() => db.close())
  const home = join(root, 'profile')
  const { studio } = start(db, home)
  const t = studio.thread(studio.create(join(root, 'project'), 'parent'))
  t.threadId = 'native'
  const path = 'generated_images/native/first.png'
  const privatePath = 'generated_images/native/later.png'
  mkdirSync(join(home, 'generated_images/native'), { recursive: true })
  for (const name of [path, privatePath]) writeFileSync(join(home, name), 'fixture')
  const user: Item = {
    id: 'user', kind: 'user', text: '', source: 'local', turnId: '1',
    attachments: [{ kind: 'audio', name: 'voice.wav', size: 3 }]
  }
  const audio = 'data:audio/wav;base64,YWJj'
  const first = { ...answer('a', '1'), generated: { name: path } }
  const later = { ...answer('b', '2'), generated: { name: privatePath } }
  t.items.push(user, first, later)
  t.items.forEach((item, index) => { item.timestamp = 1000 + index })
  db.save(studio.data, new Map(t.items.map(i => [i, { sessionId: t.id, audio: i === user ? [audio] : [] }])))
  const id = await studio.fork(t, first.id)
  const restored = start(db, home).studio
  const child = restored.thread(id)
  expect(db.audio(id, user.id, 0)).toBe(audio)
  expect(await restored.resolveFile(child, path)).toBe(realpathSync(join(home, path)))
  await expect(restored.resolveFile(child, privatePath)).rejects.toThrow()
})

it('restricts tip-only forks to the latest complete answer even after an unsuccessful later prompt', () => {
  const { studio } = start()
  const t = studio.thread(studio.create('/work', 'tip'))
  t.threadId = 'parent'
  t.items.push(answer('first', '1'), answer('second', '2'))
  expect([...forkPoints(t, true)]).toEqual(['second'])
  expect([...forkPoints(t)]).toEqual(['second', 'first'])
  t.status = 'interrupted'
  expect(forkPoints(t, true).size).toBe(0)
  t.status = 'idle'
  t.items.push({ ...answer('new', '3'), kind: 'user' })
  expect(forkPoints(t, true).size).toBe(0)
})
