// Voice travels on the existing authenticated IM control socket. Give Codex
// a bounded local recording, never the temporary signed URL or a text path.
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { wrapAdts } from './aac.js'
import type { RemoteImIncomingAudioMessage } from './types.js'
import type { AicliUserMessageAttachment } from '../aicli/structuredOutputBridge.js'

const maxBytes = 20 * 1024 * 1024

function audioFormat(data: Buffer) {
  const tag = (at: number, text: string) => data.toString('latin1', at, at + text.length) === text
  if (data.length >= 16) {
    if (tag(4, 'ftyp')) return ['m4a', 'audio/mp4']
    if (tag(0, 'RIFF') && tag(8, 'WAVE')) return ['wav', 'audio/wav']
    if (tag(0, 'OggS')) return ['ogg', 'audio/ogg']
    if (data.readUInt32BE(0) === 0x1a45dfa3) return ['webm', 'audio/webm']
    if (tag(0, 'ID3') || (data[0] === 255 && (data[1] & 224) === 224)) return ['mp3', 'audio/mpeg']
  }
  throw Error('录音格式不支持，请发送 M4A、WAV、MP3、WebM 或 Ogg 语音')
}

export async function cacheRemoteImAudio(
  root: string,
  message: RemoteImIncomingAudioMessage,
  request: (url: string, init: RequestInit) => Promise<Response>
): Promise<AicliUserMessageAttachment> {
  const { sizeBytes, durationSeconds } = message
  if (sizeBytes != null && (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > maxBytes))
    throw Error('语音文件大小无效，最大 20 MB')
  if (
    durationSeconds != null &&
    (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 1200)
  )
    throw Error('语音时长无效，最长 20 分钟')
  const url = URL.canParse(message.audioUrl) ? new URL(message.audioUrl) : null
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    // lite-chat's rich-media endpoint can also serve TIMSoundElem. Keep
    // this exact host separate from the existing Tencent suffix list.
    (url.hostname !== 'rich.my-imcloud.com' &&
      !/\.(myqcloud\.com|qcloud\.com|tencentcos\.cn|tencentcloudapi\.com|tencentcloud\.com)$/.test(url.hostname))
  )
    throw Error('语音下载地址无效')

  const raw = await (async () => {
    try {
      const response = await request(url.href, {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(45000)
      })
      if (!response.body) throw Error()
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let length = 0
      try {
        if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) throw Error()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          length += value.byteLength
          if (length > maxBytes) throw Error()
          chunks.push(value)
        }
      } finally {
        await reader.cancel()
      }
      if (!length || (sizeBytes && length !== sizeBytes)) throw Error()
      return Buffer.concat(chunks, length)
    } catch {
      // Network errors can include signed query parameters.
      throw Error('语音下载失败或文件不完整，请重新发送')
    }
  })()
  // Distinguish ADTS from the MPEG audio sync prefix before MP3 detection.
  const data = raw[0] === 255 && (raw[1] & 246) === 240 ? wrapAdts(raw) : raw
  const [ext, mimeType] = audioFormat(data)
  // User-controlled paths and remote file names must never determine the cache key.
  const dir = join(root, 'remote-im', 'voice')
  const localPath = join(dir, randomUUID() + '.' + ext)
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(localPath, data, { flag: 'wx', mode: 0o600 })
  } catch {
    throw Error('无法保存语音')
  }
  return { type: 'audio', localPath, mimeType }
}
