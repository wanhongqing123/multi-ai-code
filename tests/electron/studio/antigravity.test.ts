import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encode, frame, phone } from '../../../electron/studio/protocol'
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
function fixture(version = '1.6.6', audio = true) {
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
      send({ id, result: { protocolVersion: 1, agentInfo: { version },
        agentCapabilities: { sessionCapabilities: { fork: {} },
          mcpCapabilities: { http: true }, promptCapabilities: { audio } },
        authMethods: [{ id: 'oauth-personal' }] } })
    }
    if (method === 'authenticate') {
      authorized = true
      send({ id, result: {} })
    }
    if (method === 'session/list') send(authorized ? { id, result: { sessions: [] } } : { id, error: { code: -32000 } })
    const configOptions = [
      { id: 'model', currentValue: 'm', options: [{ value: 'm', name: 'Gemini Test' }, { value: 'b', name: 'B' }] },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
      { id: 'mode', currentValue: 'default', options: ['default', 'plan'].map(value => ({ value, name: value })) }
    ]
    if (method === 'session/new') send({ id, result: { sessionId: 's1', configOptions } })
    if (method === 'session/fork') send({ id, result: { sessionId: 's2', configOptions } })
    if (method === 'session/set_config_option') {
      configOptions.find(x => x.id === p.params.configId)!.currentValue = p.params.value
      if (p.params.value === 'b') configOptions.splice(1, 1)
      send({ id, result: { configOptions } })
    }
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
    expect(t.modelLabel).toBe('Gemini Test')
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

// Exercise the actual local MCP transport and Studio routing. Only the ACP
// peer and the final phone delivery are simulated. No real account is used.
function rpc(server: Json) {
  const headers = Object.fromEntries(server.headers.map((h: Json) => [h.name, h.value]))
  let id = 0
  return async (method: string, params: Json = {}, extra = {}) => {
    const res = await fetch(server.url, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
    })
    if (!res.ok) return { status: res.status }
    return await res.json() as Json
  }
}

it('routes ACP communication through the same session, owner and workspace as native tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-acp-'))
  const { agent, packets, send, update } = fixture()
  const h = new Studio({ owner: 'test', device: 'mac', im: {
    transport: 'maiim', human: 'owner', self: 'studio', peers: {}, expires: Date.now() + 60000
  } }, initial(), () => {}, () => {})
  try {
    await agent.check()
    await agent.login()
    agent.events = h.attachAgent(agent)
    const out: Json[] = []
    const sendFile = vi.fn(async () => {})
    h.box.attach({ close() {}, async send(_, body) { out.push(JSON.parse(body)) }, sendFile })
    h.box.onlineChanged(true)
    const t = h.thread(h.create(root, 'ACP', 'antigravity'))
    // Deliberately reuse the same native ID across different providers.
    h.attach({ close() {}, async call(method) {
      return method.startsWith('thread/') ? { thread: { id: 's1' } } : { turn: { id: 'peer-turn' } }
    } })
    const other = h.create(root, 'Codex')
    const input = frame(phone, h.box.addr(t.id), 'input', '发送消息和文件')
    h.box.receive('owner', encode(input))
    await vi.waitFor(() => expect(packets.at(-1)?.method).toBe('session/prompt'))
    const prompt = packets.at(-1)!
    const servers = packets.find(x => x.method === 'session/new')!.params.mcpServers
    expect(servers).toHaveLength(1)
    const request = rpc(servers[0])
    expect((await request('initialize', { protocolVersion: '2025-06-18' })).result.capabilities.tools).toBeDefined()
    const list = (await request('tools/list')).result.tools
    expect(list.map((tool: Json) => tool.name).sort()).toEqual([
      'studio_send_file', 'studio_send_message', 'studio_session_inbox', 'studio_session_list', 'studio_session_send'
    ])
    const call = async (name: string, args = {}) => (await request('tools/call', { name, arguments: args })).result
    const text = '**构建成功**'
    expect((await call('studio_send_message', { text, device: 'other' })).isError).toBe(true)
    for (let i = 0; i < 2; i++) {
      const reply = await call('studio_send_message', { text })
      expect(reply.isError).toBe(false)
      expect(JSON.parse(reply.content[0].text)).toMatchObject({ status: 'accepted', duplicate: !!i })
    }
    expect(out.filter(x => x.text === text)).toEqual([expect.objectContaining({ from: h.box.addr(t.id), to: phone })])
    await writeFile(join(root, 'report.txt'), 'hello')
    expect((await call('studio_send_file', { name: '../outside' })).isError).toBe(true)
    expect((await call('studio_send_file', { name: 'report.txt' })).isError).toBe(false)
    expect(sendFile).toHaveBeenCalledOnce()
    const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex')
    await writeFile(join(root, 'image.png'), png)
    expect((await call('studio_send_file', { name: 'image.png' })).isError).toBe(false)
    expect(sendFile).toHaveBeenLastCalledWith(expect.objectContaining({
      attachment: expect.objectContaining({ kind: 'image', name: 'image.png' }), data: png
    }))
    expect(JSON.parse((await call('studio_session_list')).content[0].text)).toMatchObject([{ id: other }])
    expect((await call('studio_session_send', { device: 'mac', id: other, text: '检查' })).isError).toBe(false)
    expect(h.thread(other).items.at(-1)?.text).toBe('检查')
    await vi.waitFor(() => expect(h.data.active[other]?.turn).toBe('peer-turn'))
    h.receive('item/completed', { threadId: 's1', turnId: 'peer-turn',
      item: { type: 'agentMessage', id: 'answer', text: '检查通过' } })
    h.receive('turn/completed', { threadId: 's1', turn: { id: 'peer-turn', status: 'completed' } })
    const inbox = await call('studio_session_inbox')
    expect(inbox.isError).toBe(false)
    expect(JSON.parse(inbox.content[0].text).at(-1)).toMatchObject({ text: '检查通过' })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已处理' } })
    send({ id: prompt.id, result: { stopReason: 'end_turn' } })
    await vi.waitFor(() => expect(out.some(x => x.replyTo === input.id && x.text === '已处理')).toBe(true))
    expect((await call('studio_send_message', { text: 'late' })).isError).toBe(true)
  } finally {
    h.close()
    agent.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('binds new and restored sessions separately and retires their calls on interruption and close', async () => {
  const { agent, packets } = fixture()
  const calls: Json[] = []
  try {
    await agent.check()
    await agent.login()
    agent.events = (method, params, reply) => {
      if (method !== 'item/tool/call') return
      calls.push(params)
      reply?.({ success: true, contentItems: [{ type: 'inputText', text: params.threadId }] })
    }
    await Promise.all([agent.open({ cwd: '.' }), agent.open({ cwd: '.', threadId: 'restored' })])
    const server = (method: string) => packets.find(p => p.method === method)!.params.mcpServers[0]
    const first = server('session/new')
    const second = server('session/load')
    const request = rpc(first)
    const restored = rpc(second)
    const list = { name: 'studio_session_list' }
    expect((await request('tools/call', list)).result.isError).toBe(true)
    expect((await request('tools/list', {}, { Authorization: '' })).status).toBe(403)
    expect((await request('tools/list', {}, { Origin: 'https://example.invalid' })).status).toBe(403)
    const start = (threadId: string) => agent.start({ threadId, messageId: 'msg', text: 'test',
      mode: 'ask', fast: false, planning: false })
    const [a, b] = await Promise.all([start('s1'), start('restored')])
    expect((await request('tools/call', { name: 'studio_schedule' })).result.isError).toBe(true)
    expect((await request('tools/call', list)).result.content[0].text).toBe('s1')
    await agent.interrupt('s1', a)
    expect((await request('tools/call', list)).result.isError).toBe(true)
    expect((await restored('tools/call', list)).result.content[0].text).toBe('restored')
    expect(calls).toMatchObject([{ threadId: 's1', turnId: a }, { threadId: 'restored', turnId: b }])
    agent.close()
    await expect(restored('tools/list')).rejects.toThrow()
  } finally { agent.close() }
})

// ACP may keep every prompt open until the shared turn ends. A queued peer
// must neither block later owner prompts nor start before all responses arrive.
it.each([true, false])('steers startup, phone and desktop prompts in order (first reply early=%s)', async early => {
  const { agent, packets, send, update } = fixture()
  const h = new Studio({ owner: 'test', device: 'mac', im: {
    transport: 'maiim', human: 'owner', self: 'studio', peers: { C: 'peer' }, expires: Date.now() + 60000
  } }, initial(), () => {}, () => {})
  try {
    await agent.check()
    await agent.login()
    agent.events = h.attachAgent(agent)
    const out: Json[] = []
    h.box.attach({ close() {}, async send(_, body) { out.push(JSON.parse(body)) } })
    h.box.onlineChanged(true)
    const t = h.thread(h.create(process.cwd(), 'ACP', 'antigravity'))
    const to = h.box.addr(t.id)
    const phoneInput = frame(phone, to, 'input', 'mobile')
    const prompts = () => packets.filter(p => p.method === 'session/prompt')
    const start = h.input(t, 'initial')
    h.box.receive('peer', encode(frame({ device: 'C', session: 'other' }, to, 'input', 'later')))
    h.box.receive('owner', encode(phoneInput))
    h.box.receive('owner', encode(phoneInput))
    await start
    await vi.waitFor(() => expect(h.data.active[t.id]?.turn).toBeTruthy())
    const turn = h.data.active[t.id].turn
    await h.input(t, 'desktop')
    expect(prompts().map(p => p.params.prompt[0].text)).toEqual(['initial', 'mobile', 'desktop'])
    expect(h.data.queues[t.id].map(j => j.text)).toEqual(['later'])
    const [first, mobile, desktop] = prompts()
    const complete = (p: Json) => send({ id: p.id, result: { stopReason: 'end_turn' } })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } })
    complete(early ? first : desktop)
    await new Promise(resolve => setImmediate(resolve))
    expect(h.data.active[t.id]?.turn).toBe(turn)
    complete(mobile)
    complete(early ? desktop : first)
    await vi.waitFor(() => expect(prompts()).toHaveLength(4))
    expect(prompts()[3].params.prompt[0].text).toContain('later')
    expect(out.filter(x => x.replyTo === phoneInput.id && x.text === 'answer')).toHaveLength(1)
    expect(t.items.filter(i => i.kind === 'user' && i.turnId === turn).map(i => i.status)).toEqual(['', '', ''])
  } finally { h.close(); agent.close() }
})

it('leaves unknown and pre-1.5 ACP builds on the normal queue', async () => {
  for (const version of ['unknown', '1.4.9']) {
    const { agent } = fixture(version)
    try {
      await agent.check()
      expect(agent.steer).toBeUndefined()
    } finally { agent.close() }
  }
})

it('reports a rejected steer once, then stops steering on cancel and rejects stale turns', async () => {
  const { agent, packets, send } = fixture('1.5.0')
  const h = new Studio({ owner: 'test', device: 'local' }, initial(), () => {}, () => {})
  try {
    await agent.check()
    await agent.login()
    agent.events = h.attachAgent(agent)
    const t = h.thread(h.create(process.cwd(), 'ACP', 'antigravity'))
    await h.input(t, 'first')
    await vi.waitFor(() => expect(h.data.active[t.id]?.turn).toBeTruthy())
    const turn = h.data.active[t.id].turn!
    const first = packets.at(-1)!
    await h.input(t, 'rejected')
    send({ id: packets.at(-1)!.id, error: { code: -32602 } })
    await vi.waitFor(() => expect(t.items.find(i => i.text === 'rejected')?.status).toBe('未确认'))
    expect(h.data.active[t.id].turn).toBe(turn)
    await h.input(t, 'still running')
    const last = packets.at(-1)!
    await h.handle({ type: 'stop', id: t.id })
    await h.input(t, 'next')
    expect(h.data.queues[t.id].map(j => j.text)).toEqual(['next'])
    send({ id: first.id, result: { stopReason: 'cancelled' } })
    send({ id: last.id, result: { stopReason: 'cancelled' } })
    await vi.waitFor(() => expect(h.data.active[t.id]?.text).toBe('next'))
    await expect(agent.steer!({ threadId: 's1', turnId: turn, text: 'late', messageId: 'm' })).rejects.toThrow()
    expect(packets.filter(p => p.method === 'session/prompt').map(p => p.params.prompt[0].text))
      .toEqual(['first', 'rejected', 'still running', 'next'])
  } finally { h.close(); agent.close() }
})

// A provider can accept voice recordings without offering a global model catalog.
it.each([true, false])('uses the negotiated ACP audio flag for both the composer and input (%s)', async audio => {
  const { agent, packets } = fixture('1.6.6', audio)
  const h = new Studio({ owner: 'test', device: 'local' }, initial(), () => {}, () => {})
  try {
    await agent.check()
    await agent.login()
    agent.events = h.attachAgent(agent)
    const t = h.thread(h.create(process.cwd(), 'ACP', 'antigravity'))
    const data = Buffer.from('1a45dfa3000000000000000000000000', 'hex')
    const extras = { files: [{ kind: 'audio' as const, name: 'voice.webm',
      url: 'data:audio/webm;base64,' + data.toString('base64'), size: data.length }] }
    expect(h.availableAgents[0].audio).toBe(audio)
    if (!audio) {
      await expect(h.input(t, '', extras)).rejects.toThrow('语音')
      expect(packets.some(p => p.method === 'session/prompt')).toBe(false)
      return
    }
    await h.input(t, '', extras)
    await vi.waitFor(() => expect(packets.at(-1)?.params.prompt).toEqual([
      { type: 'audio', mimeType: 'audio/webm', data: data.toString('base64') }
    ]))
  } finally { h.close(); agent.close() }
})

it('configures an empty session, follows native choices and keeps the branch independent', async () => {
  const { agent, packets, update, send } = fixture()
  const h = new Studio({ owner: 'test', device: 'local' }, initial(), () => {}, () => {})
  try {
    await agent.check()
    await agent.login()
    agent.events = h.attachAgent(agent)
    const id = h.create(process.cwd(), 'ACP', 'antigravity')
    const t = h.thread(id)
    await h.handle({ type: 'prepare', id })
    expect(t.threadId).toBeUndefined()
    await h.handle({ type: 'agentSetting', id })
    expect(h.settings(t)?.effort?.current).toBe('low')
    await expect(h.handle({ type: 'agentSetting', id, key: 'mode', value: 'full' })).rejects.toThrow()
    expect(packets.some(p => p.method === 'session/set_config_option')).toBe(false)
    await h.handle({ type: 'agentSetting', id, key: 'mode', value: 'plan' })
    expect(h.settings(t)?.mode?.current).toBe('plan')
    await h.handle({ type: 'agentSetting', id, key: 'model', value: 'b' })
    expect(packets.at(-1)?.params).toEqual({ sessionId: 's1', configId: 'model', value: 'b' })
    expect(h.settings(t)?.effort).toBeUndefined()
    expect(t.modelLabel).toBe('B')
    update({ sessionUpdate: 'usage_update', used: 33, size: 100 })
    expect(h.settings(t)?.context).toBe(33)
    await h.input(t, 'test')
    await vi.waitFor(() => expect(h.data.active[id]?.turn).toBeTruthy())
    await expect(h.handle({ type: 'agentSetting', id, key: 'mode', value: 'plan' })).rejects.toThrow()
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } })
    send({ id: packets.at(-1)!.id, result: { stopReason: 'end_turn' } })
    await vi.waitFor(() => expect(h.data.active[id]).toBeUndefined())
    const tip = t.items.find(i => i.kind === 'assistant')!
    const branch = h.thread(await h.fork(t, tip.id))
    expect(branch.threadId).toBe('s2')
    expect(h.settings(branch)?.context).toBeUndefined()
    expect(packets.at(-1)?.params).not.toHaveProperty('turnId')
    await h.input(t, 'second')
    await expect(h.fork(t, tip.id)).rejects.toThrow()
  } finally { agent.close() }
})

it('refreshes idle native menus and usage without exposing unknown settings or stale capabilities', async () => {
  const { agent, update, packets } = fixture()
  try {
    await agent.check()
    await agent.login()
    const { id } = await agent.open({ cwd: process.cwd() })
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
    expect(agent.settings(id)?.mode?.current).toBe('plan')
    update({ sessionUpdate: 'usage_update', used: 20, size: 0 })
    expect(agent.settings(id)?.context).toBeUndefined()
    update({ sessionUpdate: 'usage_update', used: 50, size: 100 })
    update({ sessionUpdate: 'config_option_update', configOptions: [
      { id: 'model', currentValue: 'b', options: [{ group: 'other', options: [{ name: 'B', value: 'b' }] }] },
      { id: 'mode', currentValue: 'default', options: ['default', 'full'].map(value => ({ value, name: value })) },
      { id: 'hidden', currentValue: 'x', options: [{ name: 'x', value: 'x' }] }
    ] })
    const next = agent.settings(id)!
    expect(next.model?.current).toBe('b')
    expect(next.context).toBeUndefined()
    expect(next.effort).toBeUndefined()
    expect(next.mode?.options).toEqual([{ name: 'default', value: 'default' }])
    expect(next).not.toHaveProperty('hidden')
    await expect(agent.setSetting(id, 'model', 'm')).rejects.toThrow()
    await expect(agent.setSetting(id, 'mode', 'full')).rejects.toThrow()
    expect(packets.at(-1)?.method).toBe('session/new')
  } finally { agent.close() }
})

it('exposes the actual ACP CommandLine to its owner and selects only allow_once', async () => {
  const { agent, packets, send } = fixture()
  const h = new Studio({ owner: 'test', device: 'mac', im: {
    transport: 'maiim', human: 'owner', self: 'studio', peers: {}, expires: Date.now() + 60000, grant_id: 'grant'
  } }, initial(), () => {}, () => {})
  try {
    agent.events = h.attachAgent(agent)
    const out: Json[] = []
    h.box.attach({ close() {}, async send(_, body) { out.push(JSON.parse(body)) } })
    h.box.onlineChanged(true)
    const t = h.thread(h.create(process.cwd(), 'ACP', 'antigravity'))
    const input = frame(phone, h.box.addr(t.id), 'input', 'disk space')
    h.box.receive('owner',encode(input))
    await vi.waitFor(() => expect(h.data.active[t.id]?.turn).toBeTruthy())
    send({ id: 81, method: 'session/request_permission', params: { sessionId: 's1',
      toolCall: { title: 'summary only', kind:'execute', rawInput: {
        CommandLine:'df -h', WaitMsBeforeAsync:5000, toolSummary:'Check disk space usage'
      } }, options:[{kind:'allow_always',optionId:'forever'},{kind:'allow_once',optionId:'once'}] } })
    await vi.waitFor(() => expect(t.prompts).toHaveLength(1))
    const card = out.filter(p=>p.kind==='progress').map(p=>JSON.parse(p.text)).find(p=>p.approval)?.approval
    expect(card).toMatchObject({command:'df -h',reason:'Check disk space usage'})
    expect(JSON.stringify(card)).not.toContain('WaitMsBeforeAsync')
    const decision = { ...frame(phone,input.to,'approval_decision','allow_once',input.id),approvalId:card.id }
    h.box.receive('owner',encode(decision))
    h.box.receive('owner',encode(decision))
    expect(packets.filter(p=>p.id===81)).toEqual([expect.objectContaining({
      result:{outcome:{outcome:'selected',optionId:'once'}}
    })])
    expect(t.prompts).toHaveLength(0)
  } finally { h.close() }
})
