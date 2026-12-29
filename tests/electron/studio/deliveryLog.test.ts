import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deliveryLog, flushDeliveryLog, openDeliveryLog } from '../../../electron/studio/deliveryLog'
import { MaiImSession } from '../../../electron/studio/maiimSession'

const dir = mkdtempSync(join(tmpdir(), 'studio-log-'))
const file = join(dir, 'logs', 'delivery.jsonl')
afterEach(() => {
  flushDeliveryLog()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('links the timed out request to the write and bounds on-disk history without wire data', async () => {
  vi.useFakeTimers()
  openDeliveryLog(dir, '7.1.1')
  let open!: (type: number, data: string) => void
  const session = new MaiImSession({
    sessionOpen(_url, _token, _ca, _proxy, callback) { open = callback; return {} },
    sessionClose() {}, sessionSend: () => true
  }, { url: 'private-url', ca: 'private-ca', proxy: async () => null }, 'private-token', () => {})
  await session.start()
  open(1, 'private-wire')
  const result = session.post('send', { frame: { id: 'message', text: 'private-text', kind: 'private-kind' } })
  await vi.advanceTimersByTimeAsync(15001)
  expect(await result).toEqual({ status: 0 })
  session.close()
  deliveryLog('sdk_failed', { code: 'private-code', op: 'private-op' })
  flushDeliveryLog()
  const lines = readFileSync(file, 'utf8')
  expect(lines).not.toMatch(/private-|"message"/)
  const rows = lines.trim().split('\n').map(line => JSON.parse(line))
  const attempt = rows.find(row => row.event === 'request')
  expect(attempt.frame).toBe('546401b5d2a8d2a4')
  expect(attempt.request).toHaveLength(16)
  expect(rows).toContainEqual(expect.objectContaining({ event: 'timeout', request: attempt.request, ms: 15000 }))
  writeFileSync(file, Buffer.alloc(2 * 1024 * 1024))
  deliveryLog('closed')
  flushDeliveryLog()
  expect(readFileSync(file + '.1').length).toBe(2 * 1024 * 1024)
  expect(JSON.parse(readFileSync(file, 'utf8')).event).toBe('closed')
})
