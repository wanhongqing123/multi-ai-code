import { expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { canOpenDocument, replyTarget, workspaceFile } from '../../../electron/studio/replyFiles'
import { initial, Studio } from '../../../electron/studio/studio'
import { phone } from '../../../electron/studio/protocol'

// Saved Markdown is the source of truth. An IPC caller cannot substitute
// a path from a different message, a peer, or a fenced example.
it('binds a local image or document to the completed assistant item', () => {
  const host = new Studio({ device: 'pc', owner: 'owner' }, initial(), () => {}, () => {})
  const t = host.thread(host.create('/test', 'example'))
  t.items.push({
    id: 'answer', source: 'codex', kind: 'assistant', status: 'completed',
    text: '![图](.cache/design.png) [文档](中文%20说明.md#L4) `[test](fake.png)`'
  })
  expect(replyTarget(t, 'answer', '.cache/design.png')).toBe('.cache/design.png')
  expect(replyTarget(t, 'answer', encodeURI('中文 说明.md#L4'))).toBe('中文 说明.md')
  expect(() => replyTarget(t, 'other', '.cache/design.png')).toThrow()
  expect(() => replyTarget(t, 'answer', 'fake.png')).toThrow()
  expect(() => replyTarget(t, 'answer', '.env')).toThrow()
  const item = t.items.at(-1)!
  item.status = 'inProgress'
  expect(() => replyTarget(t, 'answer', '.cache/design.png')).toThrow()
  item.status = 'completed'
  item.kind = 'peer'
  expect(() => replyTarget(t, 'answer', '.cache/design.png')).toThrow()
})

it('resolves existing project files only, including on history replay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reply-'))
  try {
    const project = join(root, 'demo')
    await mkdir(project)
    const path = join(project, 'design.png')
    await writeFile(path, 'test')
    await writeFile(join(root, 'outside.png'), 'outside')
    expect(await workspaceFile(project, path)).toBe(await realpath(path))
    expect(await workspaceFile(project, './design.png')).toBe(await realpath(path))
    const host = new Studio({ device: 'pc', owner: 'owner' }, initial(), () => {}, () => {})
    const t = host.thread(host.create(project, 'local'))
    const url = pathToFileURL(path).href
    t.items.push({ id: 'file', source: 'codex', kind: 'assistant', status: 'completed', text: '[图](' + url + ')' })
    expect(await workspaceFile(project, replyTarget(t, 'file', url))).toBe(await realpath(path))
    await symlink(root, join(project, 'link'), 'junction')
    for (const bad of [
      'link/outside.png', '../outside.png', 'missing', '.', '//server/share', 'https://example.invalid',
      'file:///tmp/a', 'a:stream', 'CON.png', join(root, 'outside.png')
    ]) {
      await expect(workspaceFile(project, bad)).rejects.toThrow()
    }
    expect(canOpenDocument('readme.md')).toBe(true)
    expect(canOpenDocument('image.png.command')).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('preserves the suggested subdirectory and shares only the confirmed bytes with the owner', async () => {
  const data = Buffer.from('approved')
  const choose = vi.fn(async (): Promise<{ path: string; data: Buffer } | undefined> =>
    ({ path: '/demo/a/report.txt', data }))
  const h = new Studio({
    device: 'pc', owner: 'owner', im: {
      transport: 'maiim', human: 'human', self: 'studio', peers: {}, expires: Date.now() + 60000
    }
  }, initial(), () => {}, () => {}, () => true, choose)
  const t = h.thread(h.create('/demo', 'design'))
  h.attach({
    close() {},
    async call(method) {
      return method.startsWith('thread/') ? { thread: { id: 'thread' } } : { turn: { id: 'turn' } }
    }
  })
  const sendFile = vi.fn(async () => {})
  h.box.attach({ close() {}, async send() {}, sendFile })
  h.box.onlineChanged(true)
  await h.input(t, '发送报告')
  await vi.waitFor(() => expect(h.data.active[t.id]?.turn).toBe('turn'))
  const ask = () => new Promise(resolve => h.receive('item/tool/call', {
    threadId: 'thread', turnId: 'turn', tool: 'studio_send_file', arguments: { name: 'a/report.txt' }
  }, resolve, 4))
  await expect(ask()).resolves.toMatchObject({ success: true })
  expect(choose).toHaveBeenCalledWith(t, 'a/report.txt')
  expect(sendFile).toHaveBeenCalledWith(expect.objectContaining({
    frame: expect.objectContaining({ to: phone, kind: 'attachment' }),
    attachment: { kind: 'file', name: 'report.txt', size: data.length },
    data
  }))
  choose.mockResolvedValueOnce(undefined)
  await expect(ask()).resolves.toMatchObject({ success: false })
  expect(sendFile).toHaveBeenCalledTimes(1)
})
