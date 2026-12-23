import { afterEach, expect, it, vi } from 'vitest'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { File as NodeFile } from 'node:buffer'
import { pickLocal } from '../../../electron/studio/attachments'
import { prepareExtras } from '../../../electron/studio/additions'
import { incomingFile, outgoingFile, storageUrl, downloadFile } from '../../../electron/studio/phoneFiles'
import { withStoragePut } from '../../../electron/studio/tencentUpload'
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
const url = 'https://fixture.myqcloud.com/photo'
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

it('accepts only verified file metadata and never downloads duplicate inputs or files for other sessions', async () => {
  const root = await folder(),
    download = vi.fn(async () => Buffer.from('abc'))
  const self = {
    owner: 'owner',
    device: 'mac',
    im: { sdkAppId: 1, human: 'human', self: 'studio', sig: 'test', expires: Date.now() + 60000, peers: {} }
  }
  const h = new Studio(
    self,
    initial(),
    () => {},
    () => {}
  )
  const id = h.create(root, 'target')
  const p = frame(phone, h.box.addr(id), 'input', '查看文件')
  const attachment = { name: '笔记.md', size: 3, kind: 'file' }
  const native = { fileName: attachment.name, fileSize: 3, fileUrl: url }
  const envelope = { namespace: 'multi-ai-code', version: 2, origin: 'human', attachment, studio: p }
  const incoming = (value: unknown) => incomingFile(JSON.stringify(value), native, root, download)
  expect(incoming({ ...envelope, attachment: { ...attachment, size: 7 } })).toBeUndefined()
  expect(incoming({ ...envelope, origin: 'machine' })).toBeUndefined()
  expect(incoming({ ...envelope, attachment: { ...attachment, name: '../file' } })).toBeUndefined()
  const file = incoming(envelope)!
  await h.box.receive('unknown', file.wire, file)
  const absent = incoming({ ...envelope, studio: frame(phone, h.box.addr('missing'), 'input', 'test') })!
  await h.box.receive('human', absent.wire, absent)
  expect(download).not.toHaveBeenCalled()
  await Promise.all([h.box.receive('human', file.wire, file), h.box.receive('human', file.wire, file)])
  expect(download).toHaveBeenCalledTimes(1)
  const items = h.thread(id).items
  expect(items).toHaveLength(1)
  expect(await readFile(items[0].attachments![0].path!, 'utf8')).toBe('abc')
  expect(JSON.stringify(h.data)).not.toContain(url)
  h.close()
})

it('confines the upload to the phone and the file selected by the desktop user', async () => {
  const dir = await folder(),
    path = join(dir, 'image.png')
  await writeFile(path, png)
  const file = await outgoingFile({ device: 'mac', session: 'thread' }, path, 'reply')
  expect(JSON.parse(file.metadata)).toMatchObject({
    origin: 'machine',
    studio: { kind: 'attachment', to: phone, replyTo: 'reply' },
    attachment: { name: 'image.png', size: png.length, kind: 'image' }
  })
  expect(file.metadata).not.toContain(dir)
  expect(file.data).toEqual(png)
})

it('bounds downloads and uploads only to a Tencent HTTPS destination', async () => {
  for (const address of ['http://localhost', 'https://example.com', 'https://a.qcloud.com@example.com/'])
    expect(() => storageUrl(address)).toThrow()
  const request = vi.fn(async () => new Response('abc'))
  vi.stubGlobal('fetch', request)
  await expect(downloadFile(url, 2)).rejects.toThrow()
  await expect(downloadFile(url, 4)).rejects.toThrow()
  expect(await downloadFile(url, 3)).toEqual(Buffer.from('abc'))
  await withStoragePut(
    () =>
      new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.open('PUT', url)
        xhr.onload = () => resolve()
        xhr.onerror = () => reject(Error('upload failed'))
        xhr.send(new NodeFile([new Uint8Array(png)], 'photo.png') as unknown as File)
      })
  )
  expect(request).toHaveBeenLastCalledWith(
    new URL(url),
    expect.objectContaining({ method: 'PUT', redirect: 'error' })
  )
})
