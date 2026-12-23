import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { imageMime, studioMediaLimit, validMedia, type MediaDescriptor } from '../remote-im/attachment'
import { imageInput, readRegular } from './attachments'
import { frame, phone, type Address } from './protocol'
import type { Picked } from './types'

// URLs are supplied by Tencent's native file element, never by message text
// or cloud metadata. No redirects, cookies, authorization headers or logging.
export function storageUrl(value: string) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/\.(myqcloud\.com|qcloud\.com|tencentcos\.cn|tencentcloudapi\.com|tencentcloud\.com)$/.test(url.hostname)
  )
    throw Error('附件地址无效')
  return url
}
export async function downloadFile(url: string, size: number): Promise<Buffer> {
  const response = await fetch(storageUrl(url), {
    signal: AbortSignal.timeout(60000),
    redirect: 'error',
    credentials: 'omit'
  })
  if (!response.ok || !response.body) throw Error('下载失败')
  const data = Buffer.alloc(size)
  let offset = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > size) throw Error('附件过大')
      data.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel()
  }
  if (offset !== size) throw Error('附件长度不符')
  return data
}

export type NativeFile = { fileName: string; fileSize: number; fileUrl: string }
export type IncomingFile = { wire: string; load: () => Promise<Picked> }

export function incomingFile(
  metadata: string,
  native: NativeFile,
  root: string,
  download = downloadFile
): IncomingFile | undefined {
  if (typeof metadata !== 'string' || Buffer.byteLength(metadata) > 1000) return
  let m
  try {
    m = JSON.parse(metadata)
  } catch {
    return
  }
  if (
    m?.namespace !== 'multi-ai-code' ||
    m.version !== 2 ||
    m.origin !== 'human' ||
    m.studio?.kind !== 'input' ||
    !validMedia(m.attachment) ||
    !native ||
    native.fileName !== m.attachment.name ||
    native.fileSize !== m.attachment.size ||
    typeof native.fileUrl !== 'string'
  )
    return
  const { kind, name, size } = m.attachment
  // Mailbox authenticates the sender, route and request ID before calling load.
  return {
    wire: JSON.stringify(m.studio),
    async load() {
      const data = await download(native.fileUrl, size)
      if (data.length !== size) throw Error('附件长度无效')
      if (kind === 'image') return imageInput(name, data)
      const folder = join(root, 'inbox')
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const path = join(await mkdtemp(join(folder, 'item-')), name)
      await writeFile(path, data, { flag: 'wx', mode: 0o600 })
      return { kind, path, name, size }
    }
  }
}

// This function receives a path chosen in a host-owned file picker. There is
// no send-by-path IPC and the model never grants permission to read a file.
export async function outgoingFile(from: Address, path: string, replyTo?: string) {
  const data = await readRegular(path)
  const name = basename(path)
  const attachment: MediaDescriptor = { kind: imageMime(name) ? 'image' : 'file', name, size: data.length }
  if (!validMedia(attachment) || data.length > studioMediaLimit) throw Error('请检查文件名和大小')
  if (attachment.kind === 'image') imageInput(name, data)
  const studio = { ...frame(from, phone, 'result', '来自 MaiStudio', replyTo), kind: 'attachment' }
  const metadata = JSON.stringify({
    namespace: 'multi-ai-code',
    version: 2,
    origin: 'machine',
    attachment,
    studio
  })
  if (Buffer.byteLength(metadata) > 1000) throw Error('附件信息过长')
  return { metadata, data, name, id: studio.id }
}
