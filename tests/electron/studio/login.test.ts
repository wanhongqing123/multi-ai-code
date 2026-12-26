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
  function fixture(approved: Record<string, unknown>, status = 200, origin = 'https://test.invalid') {
    const update = vi.fn(),
      ready = vi.fn()
    const steps = [
      {
        maiim_version: 1,
        request_id: 'qr-id',
        qr_png_base64: 'iVBORw0KGgo=',
        display_code: '123456',
        expires_in: 10
      },
      { status: 'scanned' },
      approved
    ]
    const fetch = vi.fn(async (url: string, o: RequestInit) => {
      expect(url.startsWith(origin + '/v1/auth/studio/')).toBe(true)
      const data = steps.shift()
      return {
        ok: true,
        status: steps.length === 2 ? 200 : steps.length ? 202 : status,
        json: async () => data
      }
    })
    vi.stubGlobal('fetch', fetch)
    const api = new StudioLogin(origin, 'B', 'Studio', update, ready)
    return { api, update, ready, fetch }
  }
  it('uses the supplied system transport without ambient cookies or redirects', async () => {
    const raw = vi.fn()
    vi.stubGlobal('fetch', raw)
    const post = vi.fn(async () => new Response(null, { status: 410 }))
    const login = new StudioLogin('https://test.invalid/api', 'B', 'Studio', vi.fn(), vi.fn(), post)
    await login.start()
    expect(post).toHaveBeenCalledWith(
      'https://test.invalid/api/v1/auth/studio/request',
      expect.objectContaining({ method: 'POST', credentials: 'omit', redirect: 'error' })
    )
    expect(raw).not.toHaveBeenCalled()
  })
  const grant = {
    app_id: 'maistudio',
    owner_id: 'whq',
    device_id: 'B',
    im: {
      transport: 'maiim',
      self: 'im-B',
      human: 'im-A',
      peers: { C: 'im-C' },
      token: 'test-only',
      expires: Date.now() + 900000
    }
  }
  // Simulate the real /claim sequence. No phone or remote IM account is used.
  function claimFlow(...results: (Response | Error)[]) {
    const update = vi.fn()
    const ready = vi.fn()
    const responses = [
      Response.json({
        maiim_version: 1,
        request_id: 'qr',
        display_code: '123456',
        qr_png_base64: 'iVBORw0KGgo=',
        expires_in: 120
      }),
      Response.json({ status: 'scanned' }, { status: 202 }),
      ...results
    ]
    const post = vi.fn(async (url: string, _init: RequestInit) => {
      if (url.endsWith('/cancel')) return Response.json({})
      const next = responses.shift()
      if (!next || next instanceof Error) throw next
      return next
    })
    const login = new StudioLogin('https://test.invalid/api', 'B', 'desktop', update, ready, post)
    return { login, update, ready, post }
  }

  const native = {
    transport: 'maiim',
    token: 'maiim-test-only',
    self: 'me',
    human: 'owner-id',
    expires: grant.im.expires,
    peers: { C: 'peer-id' }
  }

  it('omits both capability fields for Tencent and rejects mixed, mock and wrong-route grants', async () => {
    const legacy = {
      self: 'pc',
      human: 'owner',
      peers: {},
      expires: native.expires,
      sdkAppId: 17,
      sig: 'isolated'
    }
    for (const im of [
      legacy,
      native,
      { ...legacy, mock: true },
      { ...legacy, token: 'conflict' },
      { ...legacy, sig: '' }
    ]) {
      const { post, update, ready } = claimFlow(Response.json({ ...grant, im }))
      const api = new StudioLogin('https://test.invalid/api', 'B', 'desktop', update, ready, post, 'tencent')
      const flow = api.start()
      await vi.advanceTimersByTimeAsync(3000)
      await flow
      const request = JSON.parse(String(post.mock.calls[0][1].body))
      expect(request).not.toHaveProperty('maiim_version')
      expect(request).not.toHaveProperty('maiim_required')
      if (im === legacy)
        expect(ready).toHaveBeenCalledWith({
          owner: 'whq',
          device: 'B',
          im: { ...legacy, transport: 'tencent' }
        })
      else expect(ready).not.toHaveBeenCalled()
      expect(JSON.stringify(update.mock.calls)).not.toContain(legacy.sig)
    }
  })

  it('advertises MaiIM and keeps a native grant out of UI events', async () => {
    const { login, ready, update, post } = claimFlow(Response.json({ ...grant, im: native }))
    const flow = login.start()
    await vi.advanceTimersByTimeAsync(3000)
    await flow
    expect(JSON.parse(String(post.mock.calls[0][1].body))).toMatchObject({
      maiim_version: 1,
      maiim_required: true
    })
    expect(ready).toHaveBeenCalledWith({ owner: 'whq', device: 'B', im: native })
    expect(JSON.stringify(update.mock.calls)).not.toContain(native.token)
  })

  it.each([
    { ...native, token: '' },
    { ...native, delivery_version: 2, grants: {} },
    { ...native, grant_id: 'grant-a', grants: { unknown: 'other' } },
    { ...native, grant_id: 'grant-a', grants: { C: [] } },
    { ...native, token: 'invalid header' },
    { ...native, peers: { C: native.human } },
    { ...native, peers: { B: 'other' } },
    { ...native, peers: { C: 'same', D: 'same' } },
    { ...native, peers: { C: native.self } }
  ])('rejects malformed grants', async (im) => {
    const { login, ready, update } = claimFlow(Response.json({ ...grant, im }))
    const flow = login.start()
    await vi.advanceTimersByTimeAsync(3000)
    await flow
    expect(ready).not.toHaveBeenCalled()
    expect(update).toHaveBeenLastCalledWith({ status: 'failed', reason: 'invalid' })
  })

  it('never retries a claim when delivery is uncertain', async () => {
    const { login, update, ready, post } = claimFlow(new Error('network details'), Response.json(grant))
    const flow = login.start()
    await vi.advanceTimersByTimeAsync(20000)
    await flow
    expect(post).toHaveBeenCalledTimes(3)
    expect(update).toHaveBeenLastCalledWith({ status: 'failed', reason: 'network' })
    expect(ready).not.toHaveBeenCalled()
  })

  it('reports IM setup failure without exposing the response or reissuing the claim', async () => {
    const response = Response.json({ error: 'Studio IM unavailable', detail: 'private' }, { status: 503 })
    const { login, update, ready, post } = claimFlow(response)
    const flow = login.start()
    await vi.advanceTimersByTimeAsync(20000)
    await flow
    expect(post).toHaveBeenCalledTimes(3)
    expect(ready).not.toHaveBeenCalled()
    expect(update).toHaveBeenLastCalledWith({ status: 'failed', reason: 'im', httpStatus: 503 })
    expect(JSON.stringify(update.mock.calls)).not.toContain('private')
  })

  it.each([
    [403, 'authorization'],
    [409, 'service'],
    [429, 'rate'],
    [503, 'service']
  ] as const)('does not replay terminal or unrelated HTTP %s errors', async (status, reason) => {
    const { login, update, ready, post } = claimFlow(Response.json({ error: 'private' }, { status }))
    const flow = login.start()
    await vi.advanceTimersByTimeAsync(15000)
    await flow
    expect(post).toHaveBeenCalledTimes(3)
    expect(update).toHaveBeenLastCalledWith({ status: 'failed', reason, httpStatus: status })
    expect(ready).not.toHaveBeenCalled()
  })

  it('does not mistake malformed results for network failures or expose the response', async () => {
    const { login, update, ready, post } = claimFlow(new Response('private invalid JSON'))
    const flow = login.start()
    await vi.advanceTimersByTimeAsync(15000)
    await flow
    expect(post).toHaveBeenCalledTimes(3)
    expect(update).toHaveBeenLastCalledWith({ status: 'failed', reason: 'invalid' })
    expect(ready).not.toHaveBeenCalled()
  })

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
    expect(update).toHaveBeenLastCalledWith({ status: 'failed', reason: 'invalid' })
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
  it('stops an unsupported approval and never starts a different transport', async () => {
    for (const response of [
      Response.json({ errorCode: 'studio_maiim_required' }, { status: 409 }),
      Response.json({ ...grant, im: { ...grant.im, transport: undefined } })
    ]) {
      const { login, ready, update } = claimFlow(response)
      const flow = login.start()
      await vi.advanceTimersByTimeAsync(3000)
      await flow
      expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'failed', reason: 'upgrade' })
      )
      expect(ready).not.toHaveBeenCalled()
    }
  })
  it('cancels unsupported server requests before displaying a QR or polling', async () => {
    const post = vi.fn(async () =>
      Response.json({
        request_id: 'old',
        display_code: '123456',
        qr_png_base64: 'iVBORw0KGgo=',
        expires_in: 60
      })
    )
    const update = vi.fn()
    const login = new StudioLogin('https://test.invalid', 'B', 'studio', update, vi.fn(), post)
    await login.start()
    expect(update.mock.calls.map(([state]) => state.status)).toEqual(['pending', 'failed'])
    expect(update.mock.calls[1][0].reason).toBe('serviceVersion')
    expect(post).toHaveBeenLastCalledWith('https://test.invalid/v1/auth/studio/cancel', expect.anything())
  })
  it('supports the MaiChat /api gateway and restricts plain HTTP to loopback', async () => {
    for (const origin of ['https://test.invalid/api', 'http://127.0.0.1:19111']) {
      const { api, ready } = fixture(grant, 200, origin)
      const flow = api.start()
      await vi.advanceTimersByTimeAsync(3000)
      await flow
      expect(ready).toHaveBeenCalledOnce()
    }
    for (const url of [
      'https://test.invalid/api?test',
      'https://test.invalid/api/other',
      'http://test.invalid'
    ])
      expect(() => fixture(grant, 200, url)).toThrow()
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
