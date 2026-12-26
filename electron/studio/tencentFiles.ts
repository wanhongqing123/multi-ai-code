import { validMedia } from '../remote-im/attachment'
import { incomingMedia, readSized, type IncomingFile } from './phoneFiles'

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
  return readSized(response, size)
}

export type NativeFile = { fileName: string; fileSize: number; fileUrl: string }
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
  return incomingMedia(JSON.stringify(m.studio), m.attachment, root, () =>
    download(native.fileUrl, m.attachment.size)
  )
}
