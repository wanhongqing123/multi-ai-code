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

it('sends named files directly, confines generated images and keeps the manual picker', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-direct-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'demo')
  const home = join(root, 'codex')
  const data = Buffer.from('report')
  await mkdir(join(project, 'a'), { recursive: true })
  await writeFile(join(project, 'a/report.txt'), data)
  const choose = vi.fn(async () => undefined)
  const h = new Studio({
    device: 'pc', owner: 'owner', im: {
      transport: 'maiim', human: 'human', self: 'studio', peers: {}, expires: Date.now() + 60000
    }
  }, initial(), () => {}, () => {}, () => true, choose, undefined, home)
  const t = h.thread(h.create(project, 'design'))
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
  const ask = (name: string) => new Promise(resolve => h.receive('item/tool/call', {
    threadId: 'thread', turnId: 'turn', tool: 'studio_send_file', arguments: { name }
  }, resolve, 4))
  await expect(ask('a/report.txt')).resolves.toMatchObject({ success: true })
  expect(t.items.at(-1)).toMatchObject({
    kind: 'peer', status: '已发送', attachments: [{ kind: 'file', name: 'report.txt', size: data.length }]
  })
  expect(sendFile).toHaveBeenCalledWith(expect.objectContaining({
    frame: expect.objectContaining({ to: phone, kind: 'attachment' }),
    attachment: { kind: 'file', name: 'report.txt', size: data.length },
    data
  }))
  for (const invalid of ['', 'missing.png', '../a/report.txt', '/etc/hosts']) {
    await expect(ask(invalid)).resolves.toMatchObject({ success: false })
  }
  const name = 'generated_images/thread/exec-123.png'
  const path = join(home, name)
  const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex')
  await mkdir(join(home, 'generated_images/thread'), { recursive: true })
  await writeFile(path, png)
  const event = {
    threadId: 'thread', turnId: 'turn',
    item: { type: 'imageGeneration', id: 'image', savedPath: path, status: 'completed', result: 'private pixels' }
  }
  h.receive('item/completed', event)
  h.receive('item/completed', event)
  const images = t.items.filter(i => i.kind === 'assistant')
  expect(images).toHaveLength(1)
  expect(images[0].text).toBe('![生成的图片](' + name + ')')
  expect(JSON.stringify(images)).not.toContain('private pixels')
  expect(await h.resolveFile(t, replyTarget(t, images[0].id, name))).toBe(await realpath(path))
  // No send tool or desktop interaction is needed. A redundant same-turn
  // tool call must report the existing delivery without uploading again.
  await vi.waitFor(() => expect(images[0].generated?.delivery).toBe('accepted'))
  expect(sendFile).toHaveBeenCalledTimes(2)
  await expect(ask(path)).resolves.toMatchObject({ success: true })
  expect(sendFile).toHaveBeenLastCalledWith(expect.objectContaining({
    frame: expect.objectContaining({ to: phone }),
    attachment: { kind: 'image', name: 'exec-123.png', size: png.length }, data: png
  }))
  const other = join(home, 'generated_images/other')
  await mkdir(other)
  await writeFile(join(other, 'other.png'), png)
  await expect(ask(join(other, 'other.png'))).resolves.toMatchObject({ success: false })
  expect(choose).not.toHaveBeenCalled()
  // A separate send after editing the same filename must still be an
  // attachment. Obsolete HTML reports use exactly the same receipt.
  h.receive('item/completed', {
    threadId: 'thread', turnId: 'turn',
    item: { type: 'fileChange', id: 'patch', status: 'completed',
      changes: [{ path: 'a/report.txt', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+report' }] }
  })
  const legacy = 'remote-im-diff-demo-' + 'a'.repeat(64) + '.html'
  await writeFile(join(project, legacy), data)
  for (const name of ['a/report.txt', legacy]) {
    await expect(ask(name)).resolves.toMatchObject({ success: true })
    expect(t.items.at(-1)?.kind).toBe('peer')
    expect(t.items.at(-1)?.attachments).toEqual([{ kind: 'file', name: name.split('/').at(-1), size: data.length }])
  }
  expect(t.items.filter(i => i.kind === 'diff')).toHaveLength(1)
  await h.handle({ type: 'sharePhone', id: t.id })
  expect(choose).toHaveBeenCalledTimes(1)
  expect(sendFile).toHaveBeenCalledTimes(4)
})
