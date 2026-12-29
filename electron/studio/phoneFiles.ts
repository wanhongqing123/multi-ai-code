import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { imageMime, studioMediaLimit, validMedia, type MediaDescriptor } from '../remote-im/attachment'
import { audioMime } from './audio'
import { audioInput, imageInput, readRegular } from './attachments'
import { frame, phone, type Address } from './protocol'
import type { Picked } from './types'

// Only commit the complete body advertised by the authorized object ticket.
export async function readSized(response: Response, size: number): Promise<Buffer> {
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

export type IncomingFile = { wire: string; load: () => Promise<Picked> }
export type OutgoingFile = Awaited<ReturnType<typeof outgoingFile>>

// Keep attachment persistence independent of signed download URLs.
export function incomingMedia(
  wire: string,
  descriptor: MediaDescriptor,
  root: string,
  fetchData: () => Promise<Buffer>
): IncomingFile {
  if (!validMedia(descriptor)) throw Error('附件信息无效')
  const { kind, name, size } = descriptor
  // Mailbox authenticates the sender, route and request ID before calling load.
  return {
    wire,
    async load() {
      const data = await fetchData()
      if (data.length !== size) throw Error('附件长度无效')
      if (kind === 'image') return imageInput(name, data)
      // Both workstation providers already carry original audio as a file.
      // Decode only after the mailbox has verified the sender and target.
      if (audioMime(name)) return audioInput(name, data)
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
// Explicit picker paths are read once. When confirming a proposed file,
// keep the exact bytes shown for confirmation even if the path changes.
export type Selection = string | { path: string; data: Buffer }
export async function outgoingFile(from: Address, selected: Selection, replyTo?: string) {
  const data = typeof selected === 'string' ? await readRegular(selected) : selected.data
  const name = basename(typeof selected === 'string' ? selected : selected.path)
  const attachment: MediaDescriptor = { kind: imageMime(name) ? 'image' : 'file', name, size: data.length }
  if (!validMedia(attachment) || data.length > studioMediaLimit) throw Error('请检查文件名和大小')
  if (attachment.kind === 'image') imageInput(name, data)
  const message = { ...frame(from, phone, 'result', '来自 MaiStudio', replyTo), kind: 'attachment' as const }
  return { frame: message, attachment, data }
}
