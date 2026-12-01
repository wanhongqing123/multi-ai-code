import { describe, expect, it, vi } from 'vitest'
import type { AicliToolEvent } from '../../../electron/aicli/toolEvents.js'
import {
  encodeRemoteImToolFrames, type RemoteImOutgoingToolEvent
} from '../../../electron/remote-im/toolForwarding.js'
import { createRemoteImToolDeliveryQueue } from '../../../src/remote-im/toolDelivery.js'
import type { TencentImRuntime } from '../../../src/remote-im/tencentImClient.js'

function outgoing(id: string, kind: AicliToolEvent['kind'] = 'tool_output_delta', text = 'output') {
  const base = {
    sessionId: 'session-1', provider: 'codex' as const, protocolVersion: 1 as const,
    messageId: id, threadId: 'thread-1', turnId: 'turn-1', itemId: 'call-1',
    toolType: 'commandExecution' as const, sequence: 1, taskId: 'task-1', replyId: 'reply-1'
  }
  const data: AicliToolEvent = kind === 'tool_output_delta'
    ? { ...base, kind, delta: text, outputKind: 'output' }
    : { ...base, kind, item: { id: 'call-1', type: 'commandExecution', aggregatedOutput: text },
      truncated: false, originalBytes: text.length }
  const event: RemoteImOutgoingToolEvent = {
    projectId: 'project-1', toUserId: 'phone-1', sourceSessionId: 'session-1', taskId: 'task-1',
    replyId: 'reply-1', securityGeneration: 1,
    runtimeIdentity: { connectionId: 'runtime-1', desktopUserId: 'desktop-1', sdkAppId: 123 },
    kind, frames: encodeRemoteImToolFrames(data, 'nonce')
  }
  return event
}

function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

describe('independent bounded tool SDK delivery queue', () => {
  it('sends whole transfers sequentially with current authority checks and no text fallback', async () => {
    const sendToolFrame = vi.fn(
      async (..._args: Parameters<NonNullable<TencentImRuntime['sendToolFrame']>>) => undefined
    )
    const sendText = vi.fn(async () => undefined)
    const runtime: TencentImRuntime = { disconnect: vi.fn(), sendText, sendToolFrame }
    const isCurrent = vi.fn(() => true)
    const queue = createRemoteImToolDeliveryQueue({ getRuntime: () => runtime, isCurrent,
      pause: async () => undefined })
    const first = outgoing('first', 'tool_output_delta', '中文😀'.repeat(3000))
    const last = outgoing('last', 'tool_completed')
    expect(queue.enqueue(first)).toBe(true); expect(queue.enqueue(last)).toBe(true)
    await queue.idle()
    expect(sendToolFrame.mock.calls.map(call => call[1])).toEqual([...first.frames, ...last.frames])
    expect(sendToolFrame.mock.calls.every(call => call[0] === 'phone-1')).toBe(true)
    expect(sendText).not.toHaveBeenCalled()
    expect(isCurrent.mock.calls.length).toBeGreaterThanOrEqual((first.frames.length + last.frames.length) * 2)
    queue.close()
  })

  it('discards in-flight remainder and queued old-account work instead of replaying on a new runtime', async () => {
    const waiting = gate()
    const sendOld = vi.fn(() => waiting.promise), sendNew = vi.fn(async () => undefined)
    const oldRuntime: TencentImRuntime = { disconnect: vi.fn(), sendText: vi.fn(), sendToolFrame: sendOld }
    const newRuntime: TencentImRuntime = { disconnect: vi.fn(), sendText: vi.fn(), sendToolFrame: sendNew }
    let runtime = oldRuntime, authorized = true
    const onFailure = vi.fn()
    const queue = createRemoteImToolDeliveryQueue({ getRuntime: () => runtime, isCurrent: () => authorized,
      onFailure, pause: async () => undefined })
    queue.enqueue(outgoing('partial', 'tool_output_delta', 'x'.repeat(16000)))
    queue.enqueue(outgoing('queued', 'tool_completed'))
    await vi.waitFor(() => expect(sendOld).toHaveBeenCalledTimes(1))
    runtime = newRuntime; authorized = false; waiting.release()
    await queue.idle()
    expect(sendOld).toHaveBeenCalledTimes(1); expect(sendNew).not.toHaveBeenCalled()
    expect(onFailure.mock.calls.every(call => call[1] === 'stale')).toBe(true)
    expect(onFailure).toHaveBeenCalledTimes(2)
    queue.close()
  })

  it('bounds stdout independently of ordinary sends and keeps lifecycle ahead of queued delta overflow', async () => {
    const waiting = gate(), onFailure = vi.fn()
    const sendToolFrame = vi.fn().mockImplementationOnce(() => waiting.promise)
      .mockResolvedValue(undefined)
    const sendText = vi.fn(async () => undefined)
    const runtime: TencentImRuntime = { disconnect: vi.fn(), sendText, sendToolFrame }
    const queue = createRemoteImToolDeliveryQueue({ getRuntime: () => runtime, isCurrent: () => true,
      onFailure, pause: async () => undefined })
    queue.enqueue(outgoing('active'))
    await vi.waitFor(() => expect(sendToolFrame).toHaveBeenCalledTimes(1))
    for (let i = 0; i < 32; i++) expect(queue.enqueue(outgoing(`delta-${i}`))).toBe(true)
    expect(queue.enqueue(outgoing('overflow'))).toBe(false)
    expect(queue.enqueue(outgoing('terminal', 'tool_completed'))).toBe(true)
    expect(queue.size().events).toBe(32); expect(queue.size().bytes).toBeLessThanOrEqual(2 * 1024 * 1024)
    await runtime.sendText('phone-1', 'ordinary reply remains independent')
    expect(sendText).toHaveBeenCalledTimes(1)
    waiting.release(); await queue.idle()
    const transferIds = sendToolFrame.mock.calls.map(call => JSON.parse(call[1]).transferId)
    expect(transferIds).toContain('terminal:nonce'); expect(transferIds).not.toContain('delta-0:nonce')
    expect(onFailure.mock.calls.map(call => call[1])).toEqual(['overflow', 'overflow'])
    queue.close()
  })

  it('does not retry a failed transfer or send queued work after effect cleanup', async () => {
    const sendToolFrame = vi.fn().mockRejectedValueOnce(new Error('SDK failure')).mockResolvedValue(undefined)
    const runtime: TencentImRuntime = { disconnect: vi.fn(), sendText: vi.fn(), sendToolFrame }
    const onFailure = vi.fn()
    const queue = createRemoteImToolDeliveryQueue({ getRuntime: () => runtime, isCurrent: () => true,
      onFailure, pause: async () => undefined })
    const broken = outgoing('broken', 'tool_output_delta', 'x'.repeat(16000))
    const following = outgoing('following', 'tool_completed')
    queue.enqueue(broken); queue.enqueue(following); await queue.idle()
    expect(sendToolFrame.mock.calls.map(call => call[1])).toEqual([broken.frames[0], ...following.frames])
    expect(onFailure).toHaveBeenCalledWith(broken, 'send-failed')
    queue.close(); expect(queue.enqueue(outgoing('late'))).toBe(false)
    expect(queue.size()).toEqual({ events: 0, bytes: 0 })
  })
})
