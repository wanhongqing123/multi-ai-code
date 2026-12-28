import type { WorkstationDirectory } from './workstation'
import type { WorkstationRoute } from './workstationFactory'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Login, LoginFailure } from './types'
// This credential grants only the approved installation access to the
// corresponding owner's Studio inbox. It never enters the renderer or SQLite.
export interface TencentGrant extends WorkstationDirectory {
  transport: 'tencent'
  sdkAppId: number
  sig: string
}
export interface MaiGrant extends WorkstationDirectory {
  transport: 'maiim'
  delivery_version?: number
  token: string
  nickname?: string
  avatar?: string
}
// Kept only by the main process. The IM SDK receives the short-lived grant alone.
export type Renewal = { owner: string; grant: string; token: string; self: string; human: string }
export interface Identity {
  renewal?: Renewal
  owner: string
  device: string
  im?: MaiGrant | TencentGrant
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
export function validRefresh(value: unknown): value is string {
  return typeof value === 'string' && /^msr1_[A-Za-z0-9_-]{43}$/.test(value)
}
export function validId(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    /^[a-zA-Z0-9_:@.-]{1,96}$/.test(s) &&
    !['.', '..', '__proto__', 'prototype', 'constructor'].includes(s)
  )
}
// Validate both the initial claim and subsequent directory snapshots. A
// transport ID may name exactly one sender within the active installation set.
export function validPeers(
  peers: unknown,
  device: string,
  self: string,
  human: string
): peers is Record<string, string> {
  if (!peers || Array.isArray(peers) || typeof peers !== 'object') return false
  const ids = new Set([human, self])
  for (const [key, id] of Object.entries(peers)) {
    if (!validId(key) || key === device || key === 'owner' || !validId(id) || ids.has(id)) return false
    ids.add(id)
  }
  return true
}

// Avoid exposing response bodies, request IDs or transport error strings to the UI.
class LoginError extends Error {
  constructor(
    readonly reason: LoginFailure,
    readonly httpStatus?: number
  ) {
    super(reason)
  }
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
    private request: (url: string, init: RequestInit) => Promise<Response> = fetch,
    private readonly route: WorkstationRoute = 'maiim'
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
    }
  }
  stop() {
    this.generation++
    this.cancel?.()
    this.cancel = undefined
  }
  private async post(method: string, body: unknown, bearer?: string) {
    const signal = AbortSignal.timeout(10000)
    let res: Response
    try {
      res = await this.request(this.origin + '/v1/auth/studio/' + method, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
        body: JSON.stringify(body),
        signal
      })
    } catch {
      throw new LoginError(signal.aborted ? 'timeout' : 'network')
    }
    const status = res.status
    if (status === 410) return { status, data: {} }
    if (!res.ok) {
      if (status === 429) throw new LoginError('rate', status)
      if (status === 401 || status === 403) throw new LoginError('authorization', status)
      if (method === 'claim' && status === 409) {
        const failure = await res.json().catch(() => null)
        if (failure?.errorCode === 'studio_maiim_required') throw new LoginError('upgrade', status)
      }
      // Only classify the auth service's explicit device setup failure.
      // An unrelated gateway outage can also return HTTP 503.
      if (method === 'claim' && status === 503) {
        const failure = await res.json().catch(() => null)
        if (failure?.error === 'Studio IM unavailable') throw new LoginError('im', status)
      }
      throw new LoginError('service', status)
    }
    const data = await res.json().catch(() => {
      throw new LoginError(signal.aborted ? 'timeout' : 'invalid')
    })
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new LoginError('invalid')
    return { status, data }
  }
  // QR and renewal grants share exactly the same identity and roster checks.
  private validate(status: number, data: Record<string, any>): Identity {
    const im = data.im
    if (
      status !== 200 ||
      data.app_id !== 'maistudio' ||
      data.device_id !== this.id ||
      !validId(data.owner_id) ||
      !validId(im?.self) ||
      !validId(im.human) ||
      im.self === im.human ||
      !Number.isSafeInteger(im.expires) ||
      im.expires <= Date.now() ||
      !validPeers(im.peers, this.id, im.self, im.human)
    )
      throw new LoginError('invalid')
    // Legacy claims omit the transport. Do not infer a provider from a
    // partial response, and never pass fixture credentials to a live SDK.
    if (this.route === 'tencent') {
      if (
        im.transport !== undefined ||
        im.token !== undefined ||
        im.grants !== undefined ||
        im.grant_id !== undefined ||
        im.sig === 'mock-only' ||
        (im.mock !== undefined && im.mock !== false) ||
        !Number.isSafeInteger(im.sdkAppId) ||
        im.sdkAppId <= 0 ||
        typeof im.sig !== 'string' ||
        !/^[!-~]{1,4096}$/.test(im.sig)
      )
        throw new LoginError('invalid')
      im.transport = this.route
    } else {
      if (im.transport !== 'maiim') throw new LoginError('upgrade')
      if (im.sig !== undefined || im.sdkAppId !== undefined) throw new LoginError('invalid')
      if (typeof im.token !== 'string' || !/^[!-~]{1,4096}$/.test(im.token))
        throw new LoginError('invalid')
      // Only validate the shape here. The SDK authenticates the roster
      // and binds operations to the grant active at creation time.
      if (
        (im.grant_id !== undefined && !validId(im.grant_id)) ||
        (im.grants !== undefined &&
          (!im.grants ||
            typeof im.grants !== 'object' ||
            Array.isArray(im.grants) ||
            Object.entries(im.grants).some(
              ([id, grant]) => !Object.hasOwn(im.peers, id) || !validId(grant)
            ))) ||
        (im.delivery_version >= 2 && (!im.grant_id || !im.grants))
      )
        throw new LoginError('invalid')
    }
    return { owner: data.owner_id, device: this.id, im }
  }

  async manage(method: 'renew' | 'logout', record: Renewal): Promise<Identity | undefined> {
    if (!this.origin || this.route !== 'maiim' || !validRefresh(record.token)) return
    try {
      const { status, data } = await this.post(method, {
        app_id: 'maistudio', device_id: this.id, owner_id: record.owner, grant_id: record.grant
      }, record.token)
      if (method === 'logout' || status === 410) return
      const identity = this.validate(status, data)
      const im = identity.im!
      if (data.keep_login !== true || identity.owner !== record.owner || im.grant_id !== record.grant ||
          im.human !== record.human || im.self !== record.self) return
      return { ...identity, renewal: record }
    } catch (error) {
      // Never retry a revoked or replaced grant. Network and server failures
      // must not discard an otherwise valid installation credential.
      if (error instanceof LoginError && [400, 401, 403, 409].includes(error.httpStatus ?? 0)) return
      throw error
    }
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
        ...(this.route === 'maiim' ? { maiim_version: 1, maiim_required: true, keep_login: true } : {}),
        platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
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
        throw new LoginError('invalid')
      const body = {
        ...base,
        request_id: r.request_id,
        verifier: verifier.toString('base64url')
      }
      const revoke = () => {
        void this.post('cancel', body).catch(() => {})
      }
      if (gen !== this.generation) {
        revoke()
        return
      }
      // An older service may ignore capability fields. Cancel before showing
      // its QR, so a scan cannot enroll the installation on another network.
      if (this.route === 'maiim' && r.maiim_version !== 1) {
        revoke()
        throw new LoginError('serviceVersion')
      }
      this.cancel = revoke
      const expires = Date.now() + Math.min(r.expires_in, 120) * 1000
      const png = 'data:image/png;base64,' + r.qr_png_base64
      this.update({ status: 'pending', png, code: r.display_code })
      // Poll pending scans only. A failed claim may have consumed the grant.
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
        const identity = this.validate(status, data)
        if (this.route === 'maiim' && r.keep_login === true && data.keep_login === true && data.refresh_token) {
          const im = identity.im!
          if (!im.grant_id || !validRefresh(data.refresh_token)) throw new LoginError('invalid')
          identity.renewal = {
            owner: identity.owner, grant: im.grant_id, self: im.self, human: im.human, token: data.refresh_token
          }
        }
        this.cancel = undefined
        this.generation++
        this.ready(identity)
        return
      }
      if (gen === this.generation) this.update({ status: 'expired' })
    } catch (error) {
      if (gen !== this.generation) return
      const { reason, httpStatus } = error instanceof LoginError ? error : new LoginError('invalid')
      this.update({ status: 'failed', reason, httpStatus })
    }
  }
}
