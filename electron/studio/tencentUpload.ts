import { storageUrl } from './tencentFiles'

// Lite Chat's Node entry uses the browser XMLHttpRequest PUT path for COS.
// Supply just that surface when Electron main has no XHR. The SDK obtains
// the signed URL, sets headers and consumes the status and download URL.
class StoragePut {
  private url?: URL
  private headers = new Headers()
  status = 0
  statusText = ''
  responseText = ''
  private responseHeaders = ''
  onload?: () => void
  onerror?: () => void
  open(method: string, url: string) {
    if (method === 'PUT') this.url = storageUrl(url)
  }
  setRequestHeader(key: string, value: string) {
    this.headers.set(key, value)
  }
  getAllResponseHeaders() {
    return this.responseHeaders
  }
  async send(file: File) {
    try {
      if (!this.url) throw Error('不支持的上传地址')
      const response = await fetch(this.url, {
        method: 'PUT',
        body: file,
        headers: this.headers,
        redirect: 'error',
        signal: AbortSignal.timeout(90000)
      })
      this.status = response.status
      this.statusText = response.statusText
      response.headers.forEach((v, k) => {
        this.responseHeaders += k + ': ' + v + '\r\n'
      })
      await response.body?.cancel()
    } catch {
      this.onerror?.()
      return
    }
    this.onload?.()
  }
}

// Concurrent uploads share this adapter. Restore the host environment once
// the last send settles; never override a platform-provided implementation.
let uploads = 0
export async function withStoragePut<T>(send: () => Promise<T>) {
  const host = globalThis as { XMLHttpRequest?: unknown }
  if (host.XMLHttpRequest && host.XMLHttpRequest !== StoragePut) return send()
  host.XMLHttpRequest = StoragePut
  uploads++
  try {
    return await send()
  } finally {
    if (--uploads === 0 && host.XMLHttpRequest === StoragePut) delete host.XMLHttpRequest
  }
}
