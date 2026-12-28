import { describe, expect, it } from 'vitest'
import type { AicliJsonValue, AicliToolEvent } from '../../../electron/aicli/toolEvents.js'
import {
  completedToolStep, createRemoteImToolForwardingQueue, encodeRemoteImToolFrames,
  isRemoteImToolFrame, resolveRemoteImToolRoute,
  type RemoteImToolRoute, type RemoteImToolRouteContext
} from '../../../electron/remote-im/toolForwarding.js'

const event: AicliToolEvent = {
  sessionId: 'session-1', provider: 'codex', protocolVersion: 1, kind: 'tool_completed',
  messageId: 'codex-im-1', threadId: 'thread-1', turnId: 'turn-1', itemId: 'call-1',
  toolType: 'commandExecution', sequence: 2, replyId: 'reply-1', taskId: 'task-1',
  item: { id: 'call-1', type: 'commandExecution', command: 'printf hello', exitCode: 0 },
  truncated: false, originalBytes: 100
}

const config = { desktopUserId: 'desktop-1', sdkAppId: 123 }
const runtime = { ...config, connectionId: 'connection-1' }
const route: RemoteImToolRoute = {
  projectId: 'project-1', toUserId: 'phone-1', taskId: 'task-1', replyId: 'reply-1',
  securityGeneration: 7, config, autoReplyToIm: true
}
const context: RemoteImToolRouteContext = {
  securityGeneration: 7, sessionSecurityGeneration: 7, sessionProjectId: 'project-1',
  accountCurrent: true, sessionRevoked: false, isLocallyTakenOver: () => false,
  configForProject: () => config, runtimeForProject: () => runtime, isPeerAllowed: () => true
}

describe('tool custom-message wire encoding', () => {
  it('uses public tool states without forwarding details into the display model', () => {
    for (const [status,state] of [['declined','declined'],['interrupted','canceled'],['completed','error']]) {
      const input = { ...event, item: { ...event.item, status, exitCode: 7, command: 'private' } }
      const step = completedToolStep(input)!
      expect(step).toMatchObject({messageVersion:1, sessionId:'session-1', turnId:'turn-1', id:'call-1',
        parts:[{kind:'tool', tool:'commandExecution', state, exitCode:7}]})
      expect(JSON.stringify(step)).not.toContain('private')
      const wire = JSON.parse(encodeRemoteImToolFrames(input, 'nonce')[0])
      const packet = JSON.parse(Buffer.from(wire.data, 'base64').toString())
      expect(packet.item.status).toBe(status)
      expect(packet.conversation).toEqual({ns:'mai.conversation',v:1,kind:'tool',
        sessionId:'session-1',turnId:'turn-1',id:'call-1',state})
    }
  })

  it('preserves the original structured event across raw-byte chunks including split UTF-8 codepoints', () => {
    const original = { ...event, item: { ...event.item, aggregatedOutput: '😀中文💻\0\n'.repeat(6000) } }
    const frames = encodeRemoteImToolFrames(original, 'nonce-1')
    expect(frames.length).toBeGreaterThan(1)
    expect(frames.length).toBeLessThanOrEqual(128)
    const parsed = frames.map(frame => JSON.parse(frame))
    expect(parsed.every((frame, index) => frame.namespace === 'multi-ai-code-tool' && frame.version === 1 &&
      frame.partIndex === index && frame.partCount === frames.length &&
      frame.transferId === 'codex-im-1:nonce-1' && frame.sourceSessionId === 'session-1')).toBe(true)
    expect(frames.every(frame => Buffer.byteLength(frame) <= 8192 && isRemoteImToolFrame(frame))).toBe(true)
    const parts = parsed.map(frame => Buffer.from(frame.data, 'base64'))
    expect(parts.every(part => part.length <= 5120)).toBe(true)
    const {conversation,...native} = JSON.parse(Buffer.concat(parts).toString('utf8'))
    expect(native).toEqual(original)
    expect(conversation).toMatchObject({ns:'mai.conversation',v:1,kind:'tool',id:original.itemId})
    expect(JSON.parse(encodeRemoteImToolFrames(original, 'nonce-2')[0]).transferId)
      .not.toEqual(parsed[0].transferId)
  })

  it('refuses oversized objects, oversized frame metadata and malformed transfer envelopes', () => {
    expect(() => encodeRemoteImToolFrames({ ...event,
      item: { ...event.item, aggregatedOutput: 'x'.repeat(512 * 1024) } }, 'nonce')).toThrow()
    expect(() => encodeRemoteImToolFrames({ ...event, messageId: 'x'.repeat(8192) }, 'nonce')).toThrow()
    const valid = JSON.parse(encodeRemoteImToolFrames(event, 'nonce')[0])
    for (const change of [
      { version: 2 }, { namespace: 'other' }, { partCount: 129 }, { partIndex: -1 },
      { partIndex: valid.partCount }, { partCount: 0 }, { partIndex: 0.5 },
      { data: '' }, { data: '####' }, { data: Buffer.alloc(5121).toString('base64') },
      { transferId: '' }, { sourceSessionId: '' }
    ]) expect(isRemoteImToolFrame(JSON.stringify({ ...valid, ...change }))).toBe(false)
  })

  it('uses the portable receiver identity and canonical Base64 rules at both sender boundaries', () => {
    const valid = JSON.parse(encodeRemoteImToolFrames(event, 'nonce')[0])
    for (const key of ['transferId', 'sourceSessionId']) {
      for (const value of [' ', '\t\r\n', 'x'.repeat(257), '😀'.repeat(64) + 'x', '\ud800']) {
        expect(isRemoteImToolFrame(JSON.stringify({ ...valid, [key]: value }))).toBe(false)
      }
      expect(isRemoteImToolFrame(JSON.stringify({ ...valid, [key]: 'x'.repeat(256) }))).toBe(true)
      expect(isRemoteImToolFrame(JSON.stringify({ ...valid, [key]: '😀'.repeat(64) }))).toBe(true)
    }
    // Canonical payloads differ only in unused pad bits from the rejected forms.
    for (const [canonical, alternate] of [['Zg==', 'Zh=='], ['Zm8=', 'Zm9=']]) {
      expect(Buffer.from(canonical, 'base64')).toEqual(Buffer.from(alternate, 'base64'))
      expect(isRemoteImToolFrame(JSON.stringify({ ...valid, data: canonical }))).toBe(true)
      expect(isRemoteImToolFrame(JSON.stringify({ ...valid, data: alternate }))).toBe(false)
    }
    for (const key of ['messageId', 'sessionId', 'threadId', 'turnId', 'itemId', 'replyId', 'taskId'] as const) {
      for (const value of [' ', 'x'.repeat(257), '😀'.repeat(64) + 'x', '\ud800']) {
        expect(() => encodeRemoteImToolFrames({ ...event, [key]: value }, 'nonce')).toThrow()
      }
    }
    // The individual IDs fit, but appending the nonce would exceed the receiver's
    // transfer ID limit; reject before emitting the first frame.
    expect(() => encodeRemoteImToolFrames({ ...event, messageId: 'x'.repeat(251) }, 'nonce')).toThrow()
    expect(() => encodeRemoteImToolFrames(event, ' ')).toThrow()
  })

  it('bounds structural JSON depth while ignoring brackets, quotes and escapes inside strings', () => {
    const nested = (levels: number, arrays: boolean): AicliJsonValue => {
      let value: AicliJsonValue = 'leaf'
      for (let i = 0; i < levels; i++) value = arrays ? [value] : { child: value }
      return value
    }
    // Event and item are the first two containers: 62 more gives depth 64.
    for (const arrays of [false, true]) {
      const inside = { ...event, item: { ...event.item, arguments: nested(62, arrays) } }
      expect(encodeRemoteImToolFrames(inside, 'depth-64').length).toBeGreaterThan(0)
      const outside = { ...event, item: { ...event.item, arguments: nested(63, arrays) } }
      expect(() => encodeRemoteImToolFrames(outside, 'depth-65')).toThrow(/64-level JSON nesting/)
    }
    const text = String.raw`[[[{{{ }}}]]] "quoted" \ backslash \" `.repeat(2000)
    const original = { ...event, item: { ...event.item, aggregatedOutput: text } }
    const frames = encodeRemoteImToolFrames(original, 'literal-brackets')
    const bytes = Buffer.concat(frames.map(frame => Buffer.from(JSON.parse(frame).data, 'base64')))
    const {conversation,...restored} = JSON.parse(bytes.toString('utf8'))
    expect(restored).toEqual(original)
    expect(conversation.kind).toBe('tool')
  })
})

describe('strict tool-event authority and route selection', () => {
  it('keeps async forwarding bounded, ordered and pinned to its admission generation', async () => {
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const delivered: { sequence: number; generation: number }[] = []
    const queue = createRemoteImToolForwardingQueue({
      deliver: async (value, generation) => {
        if (value.sequence === 0) await barrier
        delivered.push({ sequence: value.sequence, generation })
      }
    })
    queue.enqueue({ ...event, sequence: 0 }, 7)
    const delta = (sequence: number): AicliToolEvent => ({
      ...event, kind: 'tool_output_delta', sequence, delta: 'partial', outputKind: 'output'
    })
    for (let i = 1; i <= 32; i++) expect(queue.enqueue(delta(i), 7)).toBe(true)
    expect(queue.enqueue(delta(33), 7)).toBe(false)
    expect(queue.enqueue({ ...event, sequence: 34 }, 8)).toBe(true)
    release(); await queue.idle()
    expect(delivered[0]).toEqual({ sequence: 0, generation: 7 })
    expect(delivered.some(value => value.sequence === 1)).toBe(false)
    expect(delivered.at(-1)).toEqual({ sequence: 34, generation: 8 })
    expect(delivered).toHaveLength(33)
  })
  it('selects only the already-bound exact task/reply, with no sole-route fallback', () => {
    expect(resolveRemoteImToolRoute(event, [route], context)).toEqual({ state: route, runtimeIdentity: runtime })
    for (const ids of [{}, { taskId: 'task-1' }, { replyId: 'reply-1' },
      { taskId: 'task-old', replyId: 'reply-1' }, { taskId: 'task-1', replyId: 'reply-old' }]) {
      expect(resolveRemoteImToolRoute(ids, [route], context)).toBeUndefined()
    }
    expect(resolveRemoteImToolRoute(event, [route, { ...route }], context)).toBeUndefined()
  })

  it('rejects account transitions, stale generations/runtime/owners and revoked or local tasks', () => {
    const invalidContexts: Partial<RemoteImToolRouteContext>[] = [
      { accountCurrent: false }, { sessionRevoked: true }, { securityGeneration: 8 },
      { sessionSecurityGeneration: undefined }, { sessionSecurityGeneration: 6 },
      { sessionProjectId: 'another-project' }, { isLocallyTakenOver: () => true },
      { isPeerAllowed: () => false }, { runtimeForProject: () => null },
      { runtimeForProject: () => ({ ...runtime, connectionId: '' }) },
      { runtimeForProject: () => ({ ...runtime, sdkAppId: 999 }) },
      { runtimeForProject: () => ({ ...runtime, desktopUserId: 'another-account' }) },
      { configForProject: () => ({ ...config, desktopUserId: 'another-account' }) }
    ]
    for (const changed of invalidContexts) {
      expect(resolveRemoteImToolRoute(event, [route], { ...context, ...changed })).toBeUndefined()
    }
    for (const changed of [{ securityGeneration: 6 }, { autoReplyToIm: false }, { authorityRevoked: true },
      { config: { ...config, desktopUserId: 'old-owner' } }, { config: { ...config, sdkAppId: 999 } }]) {
      expect(resolveRemoteImToolRoute(event, [{ ...route, ...changed }], context)).toBeUndefined()
    }
  })
})
