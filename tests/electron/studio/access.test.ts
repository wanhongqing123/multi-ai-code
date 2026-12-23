import { describe, expect, it, vi } from 'vitest'
import { CodexAccess } from '../../../electron/studio/access'
import { Studio, initial } from '../../../electron/studio/studio'
import type { Json } from '../../../electron/studio/codex'

const signedOut = { account: null, requiresOpenaiAuth: true }
const authorized = { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const login = { authUrl: 'https://auth.openai.com/authorize', loginId: 'login' }
function fixture() {
  const call = vi.fn<(method: string, params: Json) => Promise<Json>>().mockResolvedValue(signedOut)
  const open = vi.fn(async () => {})
  const publish = vi.fn()
  const gate = new CodexAccess({ call, close() {} }, publish, open)
  return { call, open, publish, gate }
}
describe('startup account check', () => {
  it('rejects local input before attachment and never persists a phantom queue entry', async () => {
    const s = new Studio(
      { owner: 'test', device: 'dev' },
      initial(),
      () => {},
      () => {}
    )
    const t = s.thread(s.create('/workspace', 'session'))
    await expect(s.input(t, '你好')).rejects.toThrow('Codex')
    expect(t.items).toEqual([])
    expect(s.data.queues[t.id]).toEqual([])
  })
  it.each([authorized, { account: null, requiresOpenaiAuth: false }])(
    'admits usable providers only after account/read',
    async (r) => {
      const { gate, call } = fixture()
      call.mockResolvedValueOnce(r)
      const boot = gate.start()
      expect(gate.phase).toBe('checking')
      await boot
      expect(gate.phase).toBe('ready')
    }
  )
  it('checks the account again on login and locks on logout', async () => {
    const { gate, call, open } = fixture()
    await gate.start()
    expect(gate.phase).toBe('required')
    call.mockResolvedValueOnce(login)
    await Promise.all([gate.login(), gate.login()])
    expect(open).toHaveBeenCalledTimes(1)
    expect(gate.phase).toBe('authorizing')
    gate.notify('account/login/completed', { loginId: 'old', success: true })
    expect(gate.phase).toBe('authorizing')
    gate.notify('account/login/completed', { loginId: 'login', success: true })
    await tick()
    expect(gate.phase).toBe('required')
    call.mockResolvedValueOnce(authorized)
    gate.notify('account/updated', { authMode: 'chatgpt' })
    await tick()
    expect(gate.phase).toBe('ready')
    gate.notify('account/updated', { authMode: null })
    expect(gate.phase).toBe('checking')
    await tick()
    expect(gate.phase).toBe('required')
  })
  it('does not grant access from a stale response or a late browser launch', async () => {
    const { gate, call, open } = fixture()
    call.mockResolvedValueOnce(authorized)
    const boot = gate.start()
    gate.notify('account/updated', { authMode: null })
    await boot
    await tick()
    expect(gate.phase).toBe('required')
    call.mockResolvedValueOnce(login)
    const result = gate.login()
    gate.close()
    await result
    expect(open).not.toHaveBeenCalled()
  })
  it('can cancel and retry without opening an untrusted URL', async () => {
    const { gate, call, open } = fixture()
    await gate.start()
    call.mockResolvedValueOnce({ ...login, authUrl: 'https://other.invalid/' })
    await gate.login()
    expect(open).not.toHaveBeenCalled()
    expect(gate.phase).toBe('required')
    expect(call).toHaveBeenCalledWith('account/login/cancel', { loginId: 'login' })
    call.mockResolvedValueOnce(login)
    await gate.login()
    await gate.cancel()
    expect(gate.phase).toBe('required')
  })
})
