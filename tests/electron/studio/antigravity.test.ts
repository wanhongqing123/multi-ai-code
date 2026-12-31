import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { Antigravity, agentEnv } from '../../../electron/studio/antigravity'
import { Studio, initial } from '../../../electron/studio/studio'
import type { Json } from '../../../electron/studio/codex'

vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(), spawn: vi.fn()
}))

// Only replace the stdio peer. Use the real ACP reader, session bindings,
// approval path and persistence model. No user browser or credentials.
function fixture() {
  const packets: Json[] = []
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), kill: vi.fn()
  })
  const send = (message: Json) => child.stdout.write(JSON.stringify(message) + '\n')
  let authorized = false
  child.stdin.on('data', data => {
    const p = JSON.parse(data.toString())
    const { id, method } = p
    packets.push(p)
    if (method === 'initialize') {
      send({ id, result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] } })
    }
    if (method === 'authenticate') {
      authorized = true
      send({ id, result: {} })
    }
    if (method === 'session/list') send(authorized ? { id, result: { sessions: [] } } : { id, error: { code: -32000 } })
    if (method === 'session/new') send({ id, result: { sessionId: 's1' } })
    if (method === 'session/load') {
      send({ method: 'session/update', params: { sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replay' } } } })
      send({ id, result: {} })
    }
  })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>)
  const lost = vi.fn()
  const agent = new Antigravity('agy', 'profile', lost)
  const update = (update: Json) => send({ method: 'session/update', params: { sessionId: 's1', update } })
  return { agent, packets, send, update, child, lost }
}

it('probes without opening a browser and rechecks after explicit OAuth', async () => {
  const { agent, packets, child, lost } = fixture()
  try {
    expect(agentEnv('profile')).toMatchObject({ HOME: 'profile', USERPROFILE: 'profile' })
    expect(agentEnv('profile')).not.toHaveProperty('GOOGLE_API_KEY')
    expect(await agent.check()).toBe(false)
    expect(packets.map(p => p.method)).toEqual(['initialize', 'session/list'])
    await agent.login()
    expect(packets.at(-2)?.params).toEqual({ methodId: 'oauth-personal' })
    expect(packets.at(-1)?.method).toBe('session/list')
    child.emit('exit')
    expect(lost).toHaveBeenCalledOnce()
  } finally { agent.close() }
})

it('keeps thoughts private and commits text, tool results and diffs to the correct chat', async () => {
  const { agent, packets, send, update } = fixture()
  const h = new Studio({ owner: 'test', device: 'local' }, initial(), () => {}, () => {})
  try {
    agent.events = h.attachAgent(agent)
    const t = h.thread(h.create(process.cwd(), 'ACP', 'antigravity'))
    await h.input(t, 'test')
    await vi.waitFor(() => expect(h.data.active[t.id]?.turn).toBeTruthy())
    const prompt = packets.at(-1)!
    expect(prompt.params).toEqual({ sessionId: 's1', prompt: [{ type: 'text', text: 'test' }] })
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hidden' } })
    send({ id: 10, method: 'session/request_permission', params: { sessionId: 's1',
      toolCall: { title: 'write' }, options: [
        { kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }
      ] } })
    await vi.waitFor(() => expect(t.prompts).toHaveLength(1))
    await h.handle({ type: 'reply', id: t.id, prompt: t.prompts[0].id, allow: true })
    expect(packets.at(-1)?.result.outcome).toEqual({ outcome: 'selected', optionId: 'once' })
    update({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'edit', content: [
      { type: 'diff', path: 'sample.ts', oldText: 'before\n', newText: 'after\n' }
    ] })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed' })
    for (const text of ['a', 'b']) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    send({ id: prompt.id, result: { stopReason: 'end_turn' } })
    await vi.waitFor(() => expect(t.status).toBe('completed'))
    expect(t.items.at(-1)?.text).toBe('ab')
    expect(t.items.find(i => i.kind === 'diff')?.text).toContain('-before\n+after')
    expect(JSON.stringify(t.items)).not.toContain('hidden')
  } finally { h.close() }
})

it('ignores load replay, rejects persistent-only grants and cancels by active turn', async () => {
  const { agent, packets, send } = fixture()
  try {
    const events = agent.events = vi.fn()
    await agent.open({ cwd: '.', threadId: 's1' })
    expect(events).not.toHaveBeenCalled()
    const id = await agent.start({ threadId: 's1', text: 'test', messageId: 'm1',
      mode: 'ask', fast: false, planning: false })
    send({ id: 9, method: 'session/request_permission', params: { sessionId: 's1',
      options: [{ kind: 'allow_always', optionId: 'always' }] } })
    await vi.waitFor(() => expect(packets.at(-1)?.result?.outcome).toEqual({ outcome: 'cancelled' }))
    await agent.interrupt('s1', 'old')
    expect(packets.at(-1)?.method).not.toBe('session/cancel')
    await agent.interrupt('s1', id)
    expect(packets.at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 's1' } })
  } finally { agent.close() }
})
