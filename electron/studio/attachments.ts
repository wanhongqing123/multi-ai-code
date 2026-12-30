import { audioMime, InvalidAudio } from './audio'
import { open, stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { imageMime, studioMediaLimit, studioLimit } from '../remote-im/attachment'
import type { Attachment, Picked } from './types'
import type { Json } from './codex'

// Local documents remain references. Only an explicit native picker, a
// browser File or a verified IM download can provide inline media bytes.
export async function readRegular(path: string) {
  const handle = await open(path, 'r')
  try {
    const meta = await handle.stat()
    const name = basename(path)
    const limit = studioLimit(imageMime(name) ? 'image' : 'file', name)
    if (!meta.isFile() || !meta.size || meta.size > limit)
      throw Error('请选择非空附件。图片和语音上限 28 MB，文件和短视频上限 100 MB')
    const data = Buffer.alloc(meta.size)
    let offset = 0
    while (offset < meta.size) {
      const { bytesRead } = await handle.read(data, offset, meta.size - offset, offset)
      if (!bytesRead) throw Error('文件已变更，请重新选择')
      offset += bytesRead
    }
    return data
  } finally {
    await handle.close()
  }
}

export function imageInput(name: string, data: Buffer): Picked {
  const mime = imageMime(name)
  const magic = data.subarray(0, 12)
  const valid =
    (mime === 'image/png' && magic.toString('hex').startsWith('89504e470d0a1a0a')) ||
    (mime === 'image/jpeg' && magic.toString('hex').startsWith('ffd8ff')) ||
    (mime === 'image/gif' && /^GIF8[79]a/.test(magic.toString('ascii'))) ||
    (mime === 'image/webp' && /^RIFF[\s\S]{4}WEBP/.test(magic.toString('ascii')))
  if (!valid || data.length > studioMediaLimit) throw Error('图片格式或大小无效')
  return {
    name,
    size: data.length,
    kind: 'image',
    url: 'data:' + mime + ';base64,' + data.toString('base64')
  }
}

// Reject obviously mislabeled files before committing a message. Codex
// probes the codec and duration when preparing the actual model request.
export function audioInput(name: string, data: Buffer): Picked {
  const mime = audioMime(name)
  const tag = (offset: number, value: string) =>
    data.toString('latin1', offset, offset + value.length) === value
  const valid =
    (mime === 'audio/wav' && tag(0, 'RIFF') && tag(8, 'WAVE')) ||
    (mime === 'audio/mpeg' && (tag(0, 'ID3') || (data[0] === 255 && (data[1] & 224) === 224))) ||
    (mime === 'audio/mp4' && tag(4, 'ftyp')) ||
    (mime === 'audio/ogg' && tag(0, 'OggS')) ||
    (mime === 'audio/webm' && data.subarray(0, 4).toString('hex') === '1a45dfa3')
  if (!valid || data.length < 16 || data.length > studioMediaLimit) throw new InvalidAudio()
  return {
    kind: 'audio',
    name,
    size: data.length,
    url: 'data:' + mime + ';base64,' + data.toString('base64')
  }
}

export async function pickLocal(paths: string[]) {
  if (paths.length > 12) throw Error('每条消息最多添加 12 个附件')
  const files: Picked[] = []
  let total = 0
  for (const path of paths) {
    const name = basename(path)
    const info = await stat(path)
    if (info.isDirectory()) files.push({ kind: 'folder', name: name || path, path })
    else if (!info.isFile()) throw Error('请选择普通文件或文件夹')
    else if (imageMime(name) || audioMime(name)) {
      if ((total += info.size) > studioMediaLimit) throw Error('图片和语音总大小不能超过 28 MB')
      const data = await readRegular(path)
      files.push(audioMime(name) ? audioInput(name, data) : imageInput(name, data))
    } else files.push({ kind: 'file', path, name, size: info.size })
  }
  return files
}

// Called for both turn/start and turn/steer. No renderer-provided path is
// ever opened by the host here. Codex resolves references under its own policy.
export function addMedia(files: Picked[], parts: Json[]) {
  if (!Array.isArray(files) || files.length > 12) throw Error('每条消息最多添加 12 个附件')
  const attachments: Attachment[] = []
  const references: string[] = []
  let total = 0
  for (const f of files) {
    if (!f || typeof f.name !== 'string' || !f.name || f.name.length > 512) throw Error('附件名称无效')
    if (f.kind === 'audio') {
      if (typeof f.url !== 'string' || f.url.length > 28000000 || !audioMime(f.name)) throw new InvalidAudio()
      const data = Buffer.from(f.url.slice(f.url.indexOf(',') + 1), 'base64')
      if ((total += data.length) > studioMediaLimit) throw Error('图片和语音总大小不能超过 28 MB')
      if (audioInput(f.name, data).url !== f.url) throw new InvalidAudio()
      parts.push({ type: 'audio', url: f.url })
      attachments.push({ kind: 'audio', name: f.name, size: data.length })
    } else if (f.kind === 'image') {
      if (typeof f.url !== 'string' || f.url.length > 28000000) throw Error('图片过大')
      const data = Buffer.from(f.url.slice(f.url.indexOf(',') + 1), 'base64')
      if ((total += data.length) > studioMediaLimit) throw Error('图片和语音总大小不能超过 28 MB')
      if (imageInput(f.name, data).url !== f.url) throw Error('图片格式无效')
      parts.push({ type: 'image', url: f.url })
      attachments.push({ kind: 'image', name: f.name, size: data.length })
    } else {
      if (
        (f.kind !== 'file' && f.kind !== 'folder') ||
        typeof f.path !== 'string' ||
        !isAbsolute(f.path) ||
        f.path.length > 4096 ||
        f.path.includes('\0')
      )
        throw Error('文件引用无效')
      references.push('@' + JSON.stringify(f.path))
      attachments.push({
        kind: f.kind,
        name: basename(f.path) || f.path,
        path: f.path,
        size: Number.isSafeInteger(f.size) ? f.size : undefined
      })
    }
  }
  if (references.length) parts.push({ type: 'text', text: references.join('\n') })
  return attachments
}
