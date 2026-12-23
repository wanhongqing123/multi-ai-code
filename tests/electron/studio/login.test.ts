import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StudioLogin, installation } from '../../../electron/studio/auth'

describe('MaiStudio application-scoped login', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  function fixture(approved: Record<string, unknown>, status = 200) {
    const update = vi.fn(),
      ready = vi.fn()
    const steps = [
      { request_id: 'qr-id', qr_png_base64: 'iVBORw0KGgo=', display_code: '123456', expires_in: 10 },
      { status: 'scanned' },
      approved
    ]
    const fetch = vi.fn(async (url: string, o: RequestInit) => {
      expect(url).toMatch(/^https:\/\/test.invalid\/v1\/auth\/studio\/(request|claim)$/)
      const data = steps.shift()
      return {
        ok: true,
        status: steps.length === 2 ? 200 : steps.length ? 202 : status,
        json: async () => data
      }
    })
    vi.stubGlobal('fetch', fetch)
    const api = new StudioLogin('https://test.invalid', 'B', 'Studio', update, ready)
    return { api, update, ready, fetch }
  }
  const grant = {
    app_id: 'maistudio',
    owner_id: 'whq',
    device_id: 'B',
    im: {
      sdkAppId: 1,
      self: 'im-B',
      human: 'im-A',
      peers: { C: 'im-C' },
      sig: 'test-only',
      expires: Date.now() + 900000
    }
  }
  it('binds the scan to one installation; credentials stay out of the renderer', async () => {
    const { api, update, ready, fetch } = fixture(grant)
    const flow = api.start()
    await vi.advanceTimersByTimeAsync(3000)
    await flow
    expect(ready).toHaveBeenCalledWith({ device: 'B', owner: 'whq', im: grant.im })
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'scanned' }))
    expect(JSON.stringify(update.mock.calls)).not.toContain('test-only')
    const [request, claim] = fetch.mock.calls.map(([, o]) => JSON.parse(String(o.body)))
    expect(request.code_challenge).toBe(
      createHash('sha256').update(Buffer.from(claim.verifier, 'base64url')).digest('base64url')
    )
    expect(request).toMatchObject({ app_id: 'maistudio', device_id: 'B' })
  })
  it.each([
    { ...grant, device_id: 'C' },
    { ...grant, app_id: 'maichat' },
    { ...grant, im: { ...grant.im, self: 'im-A' } },
    { ...grant, im: { ...grant.im, expires: 0 } },
    { access_token: 'legacy' }
  ])('rejects incompatible grants', async (data) => {
    const { api, update, ready } = fixture(data)
    const flow = api.start()
    await vi.advanceTimersByTimeAsync(3000)
    await flow
    expect(ready).not.toHaveBeenCalled()
    expect(update).toHaveBeenLastCalledWith({ status: 'failed' })
  })
  it.each([
    ['expired', 410],
    ['denied', 200]
  ] as const)('displays %s', async (status, code) => {
    const { api, update, ready } = fixture({ status }, code)
    const flow = api.start()
    await vi.advanceTimersByTimeAsync(3000)
    await flow
    expect(update).toHaveBeenLastCalledWith({ status })
    expect(ready).not.toHaveBeenCalled()
  })
  it('ignores late claim when local mode was selected', async () => {
    const { api, ready } = fixture(grant)
    const flow = api.start()
    await vi.advanceTimersByTimeAsync(1600)
    api.stop()
    await vi.advanceTimersByTimeAsync(3000)
    await flow
    expect(ready).not.toHaveBeenCalled()
  })
  it('distinguishes simultaneous installations on the same platform and reuses each ID', () => {
    const a = mkdtempSync(join(tmpdir(), 'studio-device-')),
      b = mkdtempSync(join(tmpdir(), 'studio-device-'))
    try {
      expect(installation(a)).toBe(installation(a))
      expect(installation(a)).not.toBe(installation(b))
    } finally {
      for (const dir of [a, b]) rmSync(dir, { recursive: true })
    }
  })
})
