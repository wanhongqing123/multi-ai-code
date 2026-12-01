import net from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import {
  addAicliStructuredOutputListener, addAicliToolEventListener,
  createAicliStructuredOutputBridge, type AicliToolEvent
} from '../../../electron/aicli/structuredOutputBridge.js'

function started(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 1, kind: 'tool_started', text: 'commandExecution', messageId: 'tool-1',
    threadId: 'thread-1', turnId: 'turn-1', itemId: 'call-1', toolType: 'commandExecution',
    sequence: 0, replyId: 'reply-1', taskId: 'task-1', truncated: false, originalBytes: 120,
    item: { type: 'commandExecution', id: 'call-1', command: 'printf marker',
      cwd: '/repo', status: 'inProgress', aggregatedOutput: null }, ...overrides
  }
}

async function connect(endpoint: string) {
  const url = new URL(endpoint)
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ host: '127.0.0.1', port: Number(url.port) }, () => resolve(s))
    s.once('error', reject)
  })
  let responses = ''
  socket.setEncoding('utf8')
  socket.on('data', data => { responses += data })
  return {
    socket,
    send: (value: unknown) => socket.write(JSON.stringify({ token: url.searchParams.get('token'),
      ...(value as object) }) + '\n'),
    acks: () => responses.split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
}

describe('tool events over the actual authenticated JSONL bridge', () => {
  it('delivers lifecycle/output/failure with original fields, separately from assistant text', async () => {
    const bridge = await createAicliStructuredOutputBridge('tools', 'codex')
    const events: AicliToolEvent[] = [], texts: string[] = []
    const removeThrowing = addAicliToolEventListener(() => { throw new Error('broken consumer') })
    const remove = addAicliToolEventListener(event => events.push(event))
    const removeText = addAicliStructuredOutputListener(event => texts.push(event.text))
    const client = await connect(bridge.endpoint)
    try {
      client.send({ kind: 'assistant_text', text: 'before' })
      client.send(started())
      client.send(started({ kind: 'tool_output_delta', messageId: 'tool-2', sequence: 1,
        delta: '中文😀\npartial output', outputKind: 'output', item: undefined }))
      const item = { type: 'commandExecution', id: 'call-1', command: 'printf marker', cwd: '/repo',
        status: 'failed', aggregatedOutput: '中文😀\npartial output', exitCode: 7, durationMs: 42 }
      client.send(started({ kind: 'tool_completed', messageId: 'tool-3', sequence: 2, item }))
      client.send({ kind: 'assistant_final', text: 'after' })
      await vi.waitFor(() => expect(events).toHaveLength(3))
      await vi.waitFor(() => expect(texts).toEqual(['before', 'after']))
      expect(events.map(e => [e.kind, e.sequence])).toEqual([
        ['tool_started', 0], ['tool_output_delta', 1], ['tool_completed', 2]
      ])
      expect(events[0]).toMatchObject({ sessionId: 'tools', provider: 'codex', threadId: 'thread-1',
        turnId: 'turn-1', itemId: 'call-1', taskId: 'task-1', replyId: 'reply-1' })
      expect(events[1]).toMatchObject({ delta: '中文😀\npartial output', outputKind: 'output' })
      expect(events[2]).toMatchObject({ item, truncated: false })
      await vi.waitFor(() => expect(client.acks()).toHaveLength(3))
    } finally {
      client.socket.destroy(); remove(); removeText(); removeThrowing(); await bridge.close()
    }
  })

  it('acks retransmissions across reconnects but emits each message only once', async () => {
    const bridge = await createAicliStructuredOutputBridge('retry', 'codex')
    const events: AicliToolEvent[] = []
    const remove = addAicliToolEventListener(e => events.push(e))
    const first = await connect(bridge.endpoint)
    let second: Awaited<ReturnType<typeof connect>> | undefined
    try {
      first.send(started())
      await vi.waitFor(() => expect(first.acks()).toHaveLength(1))
      first.socket.destroy()
      second = await connect(bridge.endpoint)
      second.send(started())
      second.send(started({ kind: 'tool_completed', messageId: 'tool-2', sequence: 1 }))
      await vi.waitFor(() => expect(second!.acks()).toHaveLength(2))
      expect(events.map(e => e.messageId)).toEqual(['tool-1', 'tool-2'])
    } finally { first.socket.destroy(); second?.socket.destroy(); remove(); await bridge.close() }
  })

  it('deduplicates an old unacked chunk after more than 4096 newer chunks of the same call', async () => {
    const bridge = await createAicliStructuredOutputBridge('long-output', 'codex')
    const events: AicliToolEvent[] = []
    const remove = addAicliToolEventListener(e => events.push(e))
    const client = await connect(bridge.endpoint)
    const output = (sequence: number, messageId = `chunk-${sequence}`) => started({
      kind: 'tool_output_delta', messageId, sequence, delta: `${sequence}\n`,
      outputKind: 'output', item: undefined
    })
    try {
      // Dropping the first ack does not prevent later chunks from being acked;
      // its retry can therefore outlive the recent-message-ID cache window.
      for (let sequence = 0; sequence <= 4096; sequence++) client.send(output(sequence))
      await vi.waitFor(() => expect(client.acks()).toHaveLength(4097), { timeout: 5000 })
      expect(events).toHaveLength(4097)
      client.send(output(0))
      client.send(output(0, 'same-sequence-new-id'))
      await vi.waitFor(() => expect(client.acks()).toHaveLength(4099), { timeout: 5000 })
      expect(events).toHaveLength(4097)
      expect(events.at(-1)).toMatchObject({ sequence: 4096 })
    } finally { client.socket.destroy(); remove(); await bridge.close() }
  })

  it('rejects changed tool identity and all late output after a completed snapshot', async () => {
    const bridge = await createAicliStructuredOutputBridge('tool-barrier', 'codex')
    const events: AicliToolEvent[] = []
    const remove = addAicliToolEventListener(e => events.push(e))
    const client = await connect(bridge.endpoint)
    const output = (sequence: number, overrides: Record<string, unknown> = {}) => started({
      kind: 'tool_output_delta', messageId: `delta-${sequence}`, sequence,
      delta: 'output', outputKind: 'output', item: undefined, ...overrides
    })
    try {
      client.send(started())
      client.send(output(1, { messageId: 'changed-type', toolType: 'mcpToolCall' }))
      // Rejecting the conflicting type must not advance this call's sequence.
      client.send(output(1))
      client.send(output(3))
      client.send(started({ kind: 'tool_completed', sequence: 4, messageId: 'complete' }))
      client.send(output(5))
      client.send(started({ kind: 'tool_completed', sequence: 6, messageId: 'late-complete' }))
      client.send(output(2))
      client.send(started({ sequence: 7, messageId: 'late-start' }))
      await vi.waitFor(() => expect(client.acks()).toHaveLength(9))
      expect(events.map(e => [e.kind, e.sequence])).toEqual([
        ['tool_started', 0], ['tool_output_delta', 1],
        ['tool_output_delta', 3], ['tool_completed', 4]
      ])
    } finally { client.socket.destroy(); remove(); await bridge.close() }
  })

  it('keeps sequence and receipt identity separate across calls, turns, threads and sessions', async () => {
    const first = await createAicliStructuredOutputBridge('scope-a', 'codex')
    const second = await createAicliStructuredOutputBridge('scope-b', 'codex')
    const events: AicliToolEvent[] = []
    const remove = addAicliToolEventListener(e => events.push(e))
    const a = await connect(first.endpoint), b = await connect(second.endpoint)
    try {
      a.send(started())
      a.send(started({ itemId: 'call-2', messageId: 'other-call',
        item: { type: 'commandExecution', id: 'call-2', command: 'second' } }))
      a.send(started({ turnId: 'turn-2', messageId: 'other-turn' }))
      a.send(started({ threadId: 'thread-2', messageId: 'other-thread' }))
      // The same kernel receipt ID is legitimate in another bridge/session.
      b.send(started())
      await vi.waitFor(() => expect(events).toHaveLength(5))
      expect(events.filter(e => e.sessionId === 'scope-a')).toHaveLength(4)
      expect(events.filter(e => e.sessionId === 'scope-b')).toHaveLength(1)
      expect(events.every(e => e.sequence === 0)).toBe(true)
      expect(events.filter(e => e.messageId === 'tool-1')).toHaveLength(2)
    } finally {
      a.socket.destroy(); b.socket.destroy(); remove(); await first.close(); await second.close()
    }
  })

  it('rejects bad identities/versions and oversized snapshots while still acknowledging receipts', async () => {
    const bridge = await createAicliStructuredOutputBridge('validation', 'codex')
    const events: AicliToolEvent[] = [], texts: string[] = []
    const remove = addAicliToolEventListener(e => events.push(e))
    const removeText = addAicliStructuredOutputListener(e => texts.push(e.text))
    const client = await connect(bridge.endpoint)
    const invalid = [
      { protocolVersion: 2 }, { threadId: '' }, { itemId: 'different' }, { toolType: 'unknown' },
      { sequence: -1 }, { sequence: 0.5 }, { originalBytes: -1 }, { truncated: 'false' },
      { item: { id: 'call-1', type: 'mcpToolCall' } },
      { kind: 'tool_output_delta', delta: '', outputKind: 'output' },
      { kind: 'tool_output_delta', delta: 'x', outputKind: 'unrecognized' },
      { item: { id: 'call-1', type: 'commandExecution', output: 'x'.repeat(513 * 1024) } }
    ]
    try {
      invalid.forEach((value, index) => client.send(started({ ...value, messageId: `invalid-${index}` })))
      client.send(started({ token: 'wrong-token', messageId: 'wrong-token' }))
      await vi.waitFor(() => expect(client.acks()).toHaveLength(invalid.length))
      expect(events).toEqual([]); expect(texts).toEqual([])
      client.send(started({ messageId: 'valid-after-invalid' }))
      await vi.waitFor(() => expect(events).toHaveLength(1))
    } finally { client.socket.destroy(); remove(); removeText(); await bridge.close() }
  })

  it('preserves MCP arguments/results and dynamic output without flattening to text', async () => {
    const bridge = await createAicliStructuredOutputBridge('structured-tools', 'codex')
    const events: AicliToolEvent[] = []
    const remove = addAicliToolEventListener(e => events.push(e))
    const client = await connect(bridge.endpoint)
    try {
      for (const type of ['mcpToolCall', 'dynamicToolCall'] as const) {
        const item = { type, id: type, tool: 'lookup', server: 'server',
          arguments: { query: '中文', count: 2 }, result: { content: [{ type: 'text', text: '42' }] },
          contentItems: [{ type: 'inputText', text: '42' }], success: true }
        client.send(started({ kind: 'tool_completed', itemId: type, toolType: type, item,
          messageId: type, truncated: true, originalBytes: 300000 }))
      }
      await vi.waitFor(() => expect(events).toHaveLength(2))
      expect(events[0]).toMatchObject({ item: { arguments: { query: '中文', count: 2 },
        result: { content: [{ type: 'text', text: '42' }] } }, truncated: true, originalBytes: 300000 })
      expect(events[1]).toMatchObject({ item: { contentItems: [{ type: 'inputText', text: '42' }] } })
    } finally { client.socket.destroy(); remove(); await bridge.close() }
  })
})
