// The service authorizes a file ID. Only direct, short-lived object storage
// requests carry bytes. Neither a chat frame nor an SDK supplies a URL here.
import { validMedia, type MediaDescriptor } from '../remote-im/attachment'
import { readSized } from './phoneFiles'

function objectUrl(value: unknown, origin: string) {
  if (typeof value !== 'string') throw Error('附件地址无效')
  const url = new URL(value)
  const local =
    url.protocol === 'http:' &&
    url.origin === new URL(origin).origin &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  const oss =
    url.protocol === 'https:' && !url.port && /^[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)
  if ((!local && !oss) || url.username || url.password || url.hash) throw Error('附件地址无效')
  return url
}

export function mediaStore(
  origin: string,
  signal: AbortSignal,
  request: (url: string, init: RequestInit) => Promise<Response>
) {
  // Never forward account headers, accept redirects, or log signed storage URLs.
  async function transfer(url: unknown, init: RequestInit) {
    const response = await request(objectUrl(url, origin).href, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(60000)])
    })
    if (!response.ok) throw Error('原件传输失败')
    return response
  }
  return {
    async put(ticket: { upload_url: unknown; upload_headers: unknown }, bytes: Buffer) {
      const headers = new Headers()
      const allowed: Record<string, string> = {
        'content-type': 'application/octet-stream',
        'content-length': String(bytes.length),
        'x-oss-forbid-overwrite': 'true'
      }
      if (!ticket.upload_headers || typeof ticket.upload_headers !== 'object') throw Error('上传授权无效')
      for (const [key, value] of Object.entries(ticket.upload_headers)) {
        if (allowed[key.toLowerCase()] !== value || typeof value !== 'string') throw Error('上传授权无效')
        headers.set(key, value)
      }
      // A fixed-size body sets Content-Length even on Electron's net.fetch.
      headers.delete('content-length')
      await transfer(ticket.upload_url, {
        method: 'PUT',
        headers,
        body: new Uint8Array(bytes)
      })
    },
    async get(url: unknown, descriptor: MediaDescriptor) {
      if (!validMedia(descriptor)) throw Error('原件信息不符')
      return readSized(await transfer(url, { method: 'GET' }), descriptor.size)
    }
  }
}
