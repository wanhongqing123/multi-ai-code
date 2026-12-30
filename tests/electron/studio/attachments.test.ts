import { afterEach, expect, it, vi } from 'vitest'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pickLocal } from '../../../electron/studio/attachments'
import { prepareExtras } from '../../../electron/studio/additions'
import { incomingMedia, outgoingFile, readSized } from '../../../electron/studio/phoneFiles'
import { frame, phone } from '../../../electron/studio/protocol'
import { initial, Studio } from '../../../electron/studio/studio'

const dirs: string[] = []
async function folder() {
  const path = await mkdtemp(join(tmpdir(), 'studio-media-'))
  dirs.push(path)
  return path
}
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC', 'base64')
it('uses native image inputs, preserves local paths and rejects forged file URLs', async () => {
  const dir = await folder(),
    path = join(dir, '图 1.png'),
    note = join(dir, 'note.pdf')
  await writeFile(path, png)
  await writeFile(note, 'document')
  const files = await pickLocal([path, note, dir])
  const { parts, attachments } = prepareExtras({ files })
  expect(parts[0]).toEqual({ type: 'image', url: 'data:image/png;base64,' + png.toString('base64') })
  expect(parts[1].text).toContain(JSON.stringify(note))
  expect(attachments?.map((x) => x.kind)).toEqual(['image', 'file', 'folder'])
  expect(JSON.stringify(attachments)).not.toContain('base64')
  expect(() => prepareExtras({ files: [{ ...files[0], url: 'file:///tmp/a' }] })).toThrow()
  expect(() => prepareExtras({ files: Array(13).fill(files[0]) })).toThrow()
})

it.each(['查看文件', ''])('downloads a verified document only once with caption %j', async (caption) => {
  const root = await folder(),
    download = vi.fn(async () => Buffer.from('abc'))
  const self = {
    owner: 'owner',
    device: 'mac',
    im: {
      transport: 'maiim' as const,
      human: 'human',
      self: 'studio',
      token: 'test',
      expires: Date.now() + 60000,
      peers: {}
    }
  }
  const h = new Studio(
    self,
    initial(),
    () => {},
    () => {}
  )
  const id = h.create(root, 'target')
  const p = frame(phone, h.box.addr(id), 'input', caption)
  const attachment = { name: '笔记.md', size: 3, kind: 'file' as const }
  const wire = JSON.stringify(p)
  expect(() => incomingMedia(wire, { ...attachment, name: '../file' }, root, download)).toThrow()
  const file = incomingMedia(wire, attachment, root, download)
  await h.box.receive('unknown', file.wire, file)
  const missing = frame(phone, h.box.addr('missing'), 'input', 'test')
  const absent = incomingMedia(JSON.stringify(missing), attachment, root, download)
  await h.box.receive('human', absent.wire, absent)
  expect(download).not.toHaveBeenCalled()
  await Promise.all([h.box.receive('human', file.wire, file), h.box.receive('human', file.wire, file)])
  expect(download).toHaveBeenCalledTimes(1)
  const items = h.thread(id).items
  expect(items).toHaveLength(1)
  expect(items[0].text).toBe(caption)
  expect(await readFile(items[0].attachments![0].path!, 'utf8')).toBe('abc')
  h.close()
})

it('confines the upload to the phone and the file selected by the desktop user', async () => {
  const dir = await folder(),
    path = join(dir, 'image.png')
  await writeFile(path, png)
  const file = await outgoingFile({ device: 'mac', session: 'thread' }, path, 'reply')
  expect(file.frame).toMatchObject({ kind: 'attachment', to: phone, replyTo: 'reply' })
  expect(file.attachment).toEqual({ name: 'image.png', size: png.length, kind: 'image' })
  expect(JSON.stringify(file.frame)).not.toContain(dir)
  expect(file.data).toEqual(png)
})

it('bounds original downloads and rejects truncated bytes', async () => {
  await expect(readSized(new Response('abc'), 2)).rejects.toThrow()
  await expect(readSized(new Response('abc'), 4)).rejects.toThrow()
  expect(await readSized(new Response('abc'), 3)).toEqual(Buffer.from('abc'))
})

it('keeps a temporary media failure out of seen and accepts its later redelivery once', async () => {
  const h = new Studio(
    {
      owner: 'owner',
      device: 'pc',
      im: {
        transport: 'maiim',
        self: 'pc-im',
        human: 'phone',
        peers: {},
        expires: Date.now() + 60000
      }
    },
    initial(),
    () => {},
    () => {}
  )
  const target = h.create(await folder(), 'files')
  const wire = JSON.stringify(frame(phone, h.box.addr(target), 'input', ''))
  const load = vi
    .fn()
    .mockRejectedValueOnce(Error('download 503'))
    .mockResolvedValue({
      kind: 'image',
      name: 'a.png',
      size: png.length,
      url: 'data:image/png;base64,' + png.toString('base64')
    })
  const file = { wire, load }
  await expect(h.box.receive('phone', wire, file)).rejects.toThrow()
  expect(h.data.mail.seen).toEqual({})
  expect(h.data.mail.pending).toHaveLength(0)
  expect(h.thread(target).items).toHaveLength(0)
  await h.box.receive('phone', wire, file)
  await h.box.receive('phone', wire, file)
  expect(load).toHaveBeenCalledTimes(2)
  expect(h.thread(target).items).toHaveLength(1)
  h.close()
})

// The v1 exception belongs to the validated transport envelope, not the
// JSON frame. Bad inputs must not consume the ID or fetch any bytes.
it('requires an exact empty string and a matching phone attachment', async () => {
  const dir = await folder()
  const im = { transport: 'test', self: 'pc', human: 'phone', peers: { peer: 'other' }, expires: Date.now() + 60000 }
  const h = new Studio({ owner: 'owner', device: 'pc', im }, initial(), () => {}, () => {})
  const target = h.create(dir, 'inbox')
  const input = frame(phone, h.box.addr(target), 'input', '')
  const attachment = { kind: 'image' as const, name: 'image.png', size: png.length }
  const load = vi.fn(async () => png)
  const wire = JSON.stringify(input)
  try {
    await h.box.receive('phone', wire)
    await h.box.receive('phone', JSON.stringify({ ...input, attachment }))
    await h.box.receive('phone', wire, incomingMedia(wire + ' ', attachment, dir, load))
    for (const text of [undefined, null, 0, false, ' \n', '字'.repeat(2667)]) {
      const invalid = JSON.stringify({ ...input, text })
      await h.box.receive('phone', invalid, incomingMedia(invalid, attachment, dir, load))
    }
    const peer = JSON.stringify({ ...input, from: { device: 'peer', session: 'a' } })
    await h.box.receive('other', peer, incomingMedia(peer, attachment, dir, load))
    const list = JSON.stringify(frame(phone, h.box.addr('catalog'), 'list', ''))
    await h.box.receive('phone', list, incomingMedia(list, attachment, dir, load))
    expect(load).not.toHaveBeenCalled()
    expect(h.data.mail.seen).toEqual({})
    expect(h.data.mail.pending).toHaveLength(0)
    expect(h.thread(target).items).toHaveLength(0)
    await h.box.receive('phone', wire, incomingMedia(wire, attachment, dir, load))
    expect(load).toHaveBeenCalledOnce()
    expect(h.thread(target).items[0]).toMatchObject({ source: 'im', text: '', attachments: [attachment] })
  } finally {
    h.close()
  }
})

it('delivers a new text input in the same session before a slow file settles', async () => {
  const h = new Studio({
    owner: 'owner', device: 'pc',
    im: { transport: 'maiim', self: 'pc-im', human: 'phone', peers: {}, expires: Date.now() + 60000 }
  }, initial(), () => {}, () => {})
  const target = h.create(await folder(), 'same room')
  const wire = JSON.stringify(frame(phone, h.box.addr(target), 'input', ''))
  let fail!: (error: Error) => void
  const load = vi.fn(() => new Promise<never>((_, reject) => { fail = reject }))
  const pending = h.box.receive('phone', wire, { wire, load })
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  const text = JSON.stringify(frame(phone, h.box.addr(target), 'input', 'new text'))
  const next = h.box.receive('phone', text)
  try {
    expect(h.thread(target).items.map(item => item.text)).toEqual(['new text'])
  } finally {
    fail(Error('temporary file failure'))
    await expect(pending).rejects.toThrow()
    await next
    h.close()
  }
})
