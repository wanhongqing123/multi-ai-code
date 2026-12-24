import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Login } from './types'
export interface Identity {
  owner: string
  device: string
  // IM account IDs are separate from account and installation UUIDs.
  im?: {
    mock?: boolean
    sdkAppId: number
    self: string
    human: string
    peers: Record<string, string>
    sig: string
    expires: number
  }
}
export function installation(dir: string) {
  const path = join(dir, 'installation')
  try {
    const id = readFileSync(path, 'utf8')
    if (!/^[0-9a-f-]{36}$/.test(id)) throw Error('安装信息损坏')
    return id
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    const id = randomUUID()
    writeFileSync(path, id, { flag: 'wx', mode: 0o600 })
    return id
  }
}
export function validId(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    /^[a-zA-Z0-9_:@.-]{1,96}$/.test(s) &&
    !['.', '..', '__proto__', 'prototype', 'constructor'].includes(s)
  )
}
// A distinct endpoint is intentional. Old /desktop accepts unknown fields but
// would still revoke an existing MaiChat login in the same platform slot.
export class StudioLogin {
  private generation = 0
  private cancel?: () => void
  constructor(
    private origin: string | undefined,
    private id: string,
    private name: string,
    private update: (login: Login) => void,
    private ready: (identity: Identity) => void,
    private allowFixture = false,
    private request: (url: string, init: RequestInit) => Promise<Response> = fetch
  ) {
    if (origin) {
      const u = new URL(origin)
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
      // The MaiChat public gateway mounts v1 under /api. Bare origins are
      // used by the auth service and the loopback integration fixture.
      if (
        (origin !== u.origin && origin !== u.origin + '/api') ||
        !(u.protocol === 'https:' || (local && u.protocol === 'http:'))
      )
        throw Error('账号服务地址无效')
      this.allowFixture = local && allowFixture
    }
  }
  stop() {
    this.generation++
    this.cancel?.()
    this.cancel = undefined
  }
  private async post(method: string, body: unknown) {
    const res = await this.request(this.origin + '/v1/auth/studio/' + method, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    })
    if (res.status === 410) return { status: 410, data: {} }
    if (!res.ok) throw Error('登录请求失败')
    return { status: res.status, data: await res.json() }
  }
  async start() {
    this.stop()
    if (!this.origin) {
      this.update({ status: 'offline' })
      return
    }
    const gen = this.generation
    const verifier = randomBytes(32)
    const base = { app_id: 'maistudio', device_id: this.id }
    try {
      this.update({ status: 'pending' })
      const { data: r } = await this.post('request', {
        ...base,
        device_name: this.name,
        platform:
          process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
        code_challenge: createHash('sha256').update(verifier).digest('base64url')
      })
      if (
        !validId(r.request_id) ||
        !/^\d{6}$/.test(r.display_code) ||
        !Number.isFinite(r.expires_in) ||
        r.expires_in <= 0 ||
        typeof r.qr_png_base64 !== 'string' ||
        r.qr_png_base64.length > 32768 ||
        !r.qr_png_base64.startsWith('iVBORw0KGgo')
      )
        throw Error('二维码无效')
      const body = { ...base, request_id: r.request_id, verifier: verifier.toString('base64url') }
      const revoke = () => {
        void this.post('cancel', body).catch(() => {})
      }
      if (gen !== this.generation) {
        revoke()
        return
      }
      this.cancel = revoke
      const expires = Date.now() + Math.min(r.expires_in, 120) * 1000
      const png = 'data:image/png;base64,' + r.qr_png_base64
      this.update({ status: 'pending', png, code: r.display_code })
      while (gen === this.generation && Date.now() < expires) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        if (gen !== this.generation || Date.now() >= expires) break
        const { status, data } = await this.post('claim', body)
        if (gen !== this.generation) return
        if (status === 410 || Date.now() >= expires) break
        if (data.status === 'denied') {
          this.update({ status: 'denied' })
          return
        }
        if (status === 202 && ['scanned', 'pending'].includes(data.status)) {
          this.update({ status: data.status, png, code: r.display_code })
          continue
        }
        const im = data.im
        if (
          status !== 200 ||
          data.app_id !== base.app_id ||
          data.device_id !== this.id ||
          !validId(data.owner_id) ||
          !validId(im?.self) ||
          (im.mock !== undefined && im.mock !== false && !(this.allowFixture && im.mock === true)) ||
          !validId(im.human) ||
          im.self === im.human ||
          !Number.isSafeInteger(im.sdkAppId) ||
          im.sdkAppId <= 0 ||
          typeof im.sig !== 'string' ||
          !im.sig ||
          !Number.isSafeInteger(im.expires) ||
          im.expires <= Date.now() ||
          !im.peers ||
          Array.isArray(im.peers) ||
          typeof im.peers !== 'object' ||
          Object.entries(im.peers).some(
            ([key, v]) =>
              !validId(key) ||
              !validId(v) ||
              key === this.id ||
              key === 'owner' ||
              [im.human, im.self].includes(v)
          ) ||
          new Set(Object.values(im.peers)).size !== Object.keys(im.peers).length
        )
          throw Error('设备授权无效')
        this.cancel = undefined
        this.generation++
        this.ready({ owner: data.owner_id, device: this.id, im })
        return
      }
      if (gen === this.generation) this.update({ status: 'expired' })
    } catch {
      if (gen === this.generation) this.update({ status: 'failed' })
    }
  }
}
