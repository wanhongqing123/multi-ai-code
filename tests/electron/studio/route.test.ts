import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Studio, initial, type State } from '../../../electron/studio/studio'
import { DeliveryRejected, encode, frame, phone, type Packet } from '../../../electron/studio/protocol'
import type { Identity } from '../../../electron/studio/auth'
import type { Json } from '../../../electron/studio/codex'

// Loop back frames at the authenticated sender boundary. The device account,
// the user and other instances must not be taken from untrusted message text.
const identity = (id: string): Identity => ({
  device: id,
  owner: 'whq',
  im: {
    transport: 'maiim' as const,
    human: 'A',
    self: 'im-' + id,
    token: 'fixture',
    expires: Date.now() + 60000,
    peers: id === 'B' ? { C: 'im-C' } : { B: 'im-B' }
  }
})
const messages: Packet[] = []
const calls: { method: string; p: Json }[] = []
function start(device = 'B', state: State = initial(), notify: () => void = () => {}) {
  let serial = 0
  const host = new Studio(
    identity(device),
    state,
    () => {},
    notify
  )
  host.attach({
    close() {},
    async call(method, p) {
      calls.push({ method, p })
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: p.threadId ?? device + '-' + ++serial } }
      return { turn: { id: device + '-turn-' + ++serial } }
    }
  })
  return host
}
function observe(host: Studio) {
  host.box.attach({
    close() {},
    async send(_, data) {
      messages.push(JSON.parse(data))
    }
  })
  host.box.onlineChanged(true)
}
function done(h: Studio, id: string, text: string) {
  const threadId = h.thread(id).threadId,
    turnId = h.data.active[id].turn
  h.receive('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'output', text } })
  h.receive('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
beforeEach(() => {
  calls.length = 0
  messages.length = 0
})
describe('MaiStudio device and session routing', () => {
  it('routes same-project phone input by exact session, ignores duplicates during and after restart', async () => {
    const h = start()
    observe(h)
    const a = h.create('/project', 'A'),
      b = h.create('/project', 'B')
    const input = frame(phone, h.box.addr(a), 'input', 'first')
    h.box.receive('A', encode(input))
    h.box.receive('A', encode(input))
    await tick()
    expect(h.thread(b).items).toHaveLength(0)
    expect(calls.map((x) => x.method)).toEqual(['thread/start', 'turn/start'])
    done(h, a, 'answer')
    await tick()
    const answer = messages.find((p) => p.kind === 'result')!
    expect(answer).toMatchObject({ from: input.to, to: phone, replyTo: input.id, text: 'answer' })
    h.close()
    const fresh = start('B', structuredClone(h.data))
    observe(fresh)
    fresh.box.receive('A', encode(input))
    await tick()
    expect(messages.filter((p) => p.kind === 'result')).toEqual([answer, answer])
    expect(calls).toHaveLength(2)
  })
  it('returns the usage limit and workstation retry time to each confirmed phone input and its replay', async () => {
    const h = start()
    observe(h)
    const id = h.create('/work', 'limit')
    const inputs = ['first', 'second'].map(text => frame(phone, h.box.addr(id), 'input', text))
    for (const input of inputs) h.box.receive('A', encode(input))
    await tick()
    const message = 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage ' +
      'to purchase more credits or try again at Jan 5th, 2027 9:01 AM.'
    h.receive('turn/completed', { threadId: h.thread(id).threadId, turn: {
      id: h.data.active[id].turn, status: 'failed', error: { message, codexErrorInfo: 'usageLimitExceeded' }
    } })
    await tick()
    expect(h.thread(id).items.at(-1)).toMatchObject({ kind: 'error', text: message })
    const errors = messages.filter(p => p.kind === 'error')
    expect(errors.map(p => p.replyTo).sort()).toEqual(inputs.map(p => p.id).sort())
    for (const packet of errors) expect(packet).toMatchObject({
      to: phone, text: '用量已达上限，请于工作站当地时间 2027年1月5日 09:01 后重试。'
    })
    h.box.receive('A', encode(inputs[0]))
    await tick()
    expect(messages.filter(p => p.kind === 'error').at(-1)).toEqual(errors.find(p => p.replyTo === inputs[0].id))
    h.close()
  })

  it.each([
    ['usageLimitExceeded', 'private details', '用量已达上限，请稍后重试。'],
    [null, "You've hit your usage limit. Try again at 12:06 AM.", '用量已达上限，请于工作站当地时间 00:06 后重试。'],
    [null, 'You’ve hit your usage limit. Try again at 1:02 PM.', '用量已达上限，请于工作站当地时间 13:02 后重试。'],
    [null, 'You’ve hit your usage limit. Try again at /private/log.', '用量已达上限，请稍后重试。'],
    [null, 'You’ve hit your usage limit. Try again at Feb 30th, 2027 9:01 AM.', '用量已达上限，请稍后重试。'],
    ['serverOverloaded', 'unrelated failure with a private URL', '任务未完成']
  ])('limits owner error text to a safe summary (%s, %s)', async (codexErrorInfo, message, expected) => {
    const h = start()
    observe(h)
    const id = h.create('/work', 'owner')
    const input = frame(phone, h.box.addr(id), 'input', 'question')
    h.box.receive('A', encode(input))
    await tick()
    const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
    h.receive('error', { ...ids, willRetry: true, error: { codexErrorInfo: 'usageLimitExceeded' } })
    expect(messages.filter(p => p.kind === 'error')).toHaveLength(0)
    h.receive('turn/completed', { threadId: ids.threadId, turn: {
      id: ids.turnId, status: 'failed', error: { message, codexErrorInfo }
    } })
    await tick()
    expect(messages.find(p => p.kind === 'error')).toMatchObject({ replyTo: input.id, text: expected })
    h.close()
  })

  it('shares the usage limit only with the owner when a peer turn has an owner follow-up', async () => {
    const h = start()
    observe(h)
    const id = h.create('/work', 'peer')
    const input = frame({ device: 'C', session: 'other' }, h.box.addr(id), 'input', 'question')
    h.box.receive('im-C', encode(input))
    await tick()
    const mobile = frame(phone, h.box.addr(id), 'input', 'follow-up')
    h.box.receive('A', encode(mobile))
    await tick()
    h.receive('turn/completed', { threadId: h.thread(id).threadId, turn: {
      id: h.data.active[id].turn, status: 'failed', error: { codexErrorInfo: 'usageLimitExceeded' }
    } })
    await tick()
    const errors = messages.filter(p => p.kind === 'error')
    expect(errors).toHaveLength(2)
    expect(errors.find(p => p.replyTo === input.id)).toMatchObject({ to: input.from, text: '任务未完成' })
    expect(errors.find(p => p.replyTo === mobile.id)).toMatchObject({ to: phone, text: '用量已达上限，请稍后重试。' })
    h.close()
  })

  it('publishes one running event when turn/start resolves before the turn/started notification', async () => {
    const h = start()
    observe(h)
    const id = h.create('/project', 'phone')
    const input = frame(phone, h.box.addr(id), 'input', 'start')
    h.box.receive('A', encode(input))
    await tick()
    const turnId = h.data.active[id].turn
    h.receive('turn/started', { threadId: h.thread(id).threadId, turn: { id: turnId } })
    const updates = messages.filter((m) => m.kind === 'progress' && m.replyTo === input.id)
    expect(updates.map((m) => JSON.parse(m.text))).toEqual([{ state: 'running', turnId }])
    h.close()
  })
  // Only the first phone message owns the public stream. Replayed packets
  // retain their own terminal receipts without duplicating the model answer.
  it('steers a burst during startup and deduplicates each phone input', async () => {
    const h = start()
    observe(h)
    const id = h.create('/work', 'nine')
    const inputs = Array.from({ length: 9 }, (_, i) => frame(phone, h.box.addr(id), 'input', String(i)))
    for (const p of [...inputs, ...inputs]) h.box.receive('A', encode(p))
    await tick()
    expect(calls.filter(c => c.method === 'turn/start')).toHaveLength(1)
    const extra = calls.filter(c => c.method === 'turn/steer')
    expect(extra.map(c => c.p.input[0].text)).toEqual(inputs.slice(1).map(p => p.text))
    expect(extra.every(c => c.p.expectedTurnId === h.data.active[id].turn)).toBe(true)
    done(h, id, 'single answer')
    await tick()
    const results = messages.filter(p => p.kind === 'result')
    expect(results.map(p => p.replyTo).sort()).toEqual(inputs.map(p => p.id).sort())
    expect(results.filter(p => p.text === 'single answer')).toHaveLength(1)
    expect(h.data.queues[id]).toEqual([])
    h.close()
  })
  it.each(['local-local', 'local-phone', 'phone-local', 'phone-phone'])('steers %s on one turn', async pair => {
    const h = start()
    observe(h)
    const t = h.thread(h.create('/work', 'same owner'))
    const send = async (source: string, text: string) => {
      if (source === 'local') await h.input(t, text)
      else h.box.receive('A', encode(frame(phone, h.box.addr(t.id), 'input', text)))
      await tick()
    }
    const [first, second] = pair.split('-')
    await send(first, 'initial')
    const expectedTurnId = h.data.active[t.id].turn
    await send(second, 'correction')
    expect(calls.at(-1)).toMatchObject({ method: 'turn/steer', p: {
      expectedTurnId, threadId: t.threadId, input: [{ type: 'text', text: 'correction' }]
    } })
    expect(t.items.map(i => i.turnId)).toEqual([expectedTurnId, expectedTurnId])
    done(h, t.id, 'updated answer')
    await tick()
    expect(messages.filter(p => p.kind === 'result' && p.text === 'updated answer')).toHaveLength(1)
    expect(h.data.active[t.id]).toBeUndefined()
    h.close()
  })
  it('rejects old frames, wrong targets, self-claimed owner, malformed and expired packets', async () => {
    const h = start()
    const id = h.create('/repo', 'x'),
      p = frame(phone, h.box.addr(id), 'input', 'msg')
    h.box.receive('im-C', encode(p))
    for (const patch of [
      { ns: 'remote-im' },
      { v: 2 },
      { to: { ...p.to, device: 'other' } },
      { to: {} },
      { text: '' },
      { kind: 'other' }
    ]) {
      h.box.receive('A', JSON.stringify({ ...p, ...patch }))
    }
    h.box.receive('A', 'hello')
    h.box.receive('A', 'X'.repeat(11000))
    h.box.receive('A', encode(frame(phone, h.box.addr('no-session'), 'input', 'lost')))
    h.self.im!.expires = 0
    h.box.receive('A', encode(p))
    await tick()
    expect(calls).toHaveLength(0)
  })
  it('separates two simultaneous threads, routes prompts and blocks stale decisions', async () => {
    const h = start(),
      a = h.create('/x', 'a'),
      b = h.create('/x', 'b')
    await Promise.all([h.input(h.thread(a), 'a'), h.input(h.thread(b), 'b')])
    await tick()
    const reply = vi.fn(),
      threadId = h.thread(a).threadId,
      turnId = h.data.active[a].turn
    h.receive('item/commandExecution/requestApproval', { threadId, turnId, command: 'pwd' }, reply, 0)
    const prompt = h.thread(a).prompts[0].id
    expect(h.thread(a).status).toBe('approval')
    done(h, b, 'B')
    await expect(h.handle({ type: 'reply', id: b, prompt, allow: true })).rejects.toThrow()
    await h.handle({ type: 'reply', id: a, prompt, allow: false })
    await expect(h.handle({ type: 'reply', id: a, prompt, allow: true })).rejects.toThrow()
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenCalledWith({ decision: 'decline' })
    await h.input(h.thread(a), 'extra')
    expect(calls.at(-1)).toMatchObject({ method: 'turn/steer', p: { threadId, expectedTurnId: turnId } })
    done(h, a, 'A')
    expect(h.thread(a).items.at(-1)?.text).toBe('A')
    expect(h.thread(b).items.at(-1)?.text).toBe('B')
  })
  it('routes dynamic tools through the same local mailbox, blocks automatic cycles', async () => {
    const h = start(),
      a = h.create('/a', 'a'),
      b = h.create('/b', 'b')
    await h.input(h.thread(a), 'ask')
    await tick()
    const send = (id: string, target: string, cb: () => void) =>
      h.receive(
        'item/tool/call',
        {
          threadId: h.thread(id).threadId,
          turnId: h.data.active[id].turn,
          tool: 'studio_session_send',
          arguments: { device: 'B', id: target, text: 'task' }
        },
        cb,
        4
      )
    const first = vi.fn(),
      loop = vi.fn()
    send(a, b, first)
    await tick()
    expect(first).toHaveBeenCalledWith(expect.objectContaining({ success: true }))
    send(b, a, loop)
    await tick()
    expect(loop).toHaveBeenCalledWith(expect.objectContaining({ success: false }))
    done(h, b, 'completed by B')
    expect(h.thread(a).items.at(-1)?.text).toBe('completed by B')
    expect(calls.filter((c) => c.method === 'turn/start')).toHaveLength(2)
  })
  it('discovers sibling device sessions and routes outcomes by both ends and reply id', async () => {
    const b = start('B'),
      c = start('C')
    const x = b.create('/project', 'X'),
      y = c.create('/project', 'Y')
    for (const [one, two] of [
      [b, c],
      [c, b]
    ]) {
      one.box.attach({
        close() {},
        async send(to, data) {
          if (to === 'A') {
            messages.push(JSON.parse(data))
            return
          }
          expect(to).toBe(two.self.im!.self)
          two.box.receive(one.self.im!.self, data)
        }
      })
    }
    b.box.onlineChanged(true)
    c.box.onlineChanged(true)
    await tick()
    expect(
      messages
        .filter((p) => p.kind === 'changed')
        .map((p) => p.from.device)
        .sort()
    ).toEqual(['B', 'C'])
    const target = b.box.contacts().find((t) => t.id === y)!
    expect(target.name).toBe('Y')
    await b.handle({ type: 'send', id: x, contact: target, text: 'hello' })
    await tick()
    const sent = Object.values(b.data.mail.outgoing)[0]
    b.box.receive('im-C', encode(frame(c.box.addr('wrong'), sent.from, 'result', 'leak', sent.id)))
    expect(b.thread(x).items.some((i) => i.text === 'leak')).toBe(false)
    done(c, y, 'ok')
    await tick()
    expect(b.thread(x).items.at(-1)?.text).toBe('ok')
    expect(b.data.active[x]).toBeUndefined()
  })
})

it('publishes catalog updates after creation and rename and isolates phone requests', async () => {
  const b = start('B'),
    c = start('C')
  for (const [one, two] of [
    [b, c],
    [c, b]
  ]) {
    one.box.attach({
      close() {},
      async send(to, data) {
        if (to === 'A') messages.push(JSON.parse(data))
        else two.box.receive(one.self.im!.self, data)
      }
    })
  }
  b.box.onlineChanged(true)
  c.box.onlineChanged(true)
  const id = b.create('/private/testdir', 'day 1')
  await tick()
  expect(c.box.contacts().map((x) => x.name)).toEqual(['day 1'])
  await b.handle({ type: 'rename', id, name: 'day 2' })
  await tick()
  expect(c.box.contacts().map((x) => x.name)).toEqual(['day 2'])
  const second = b.create('/private/testdir', 'same title')
  b.thread(second).agent = 'antigravity' // Catalog metadata does not require a connected runtime.
  const list = frame(phone, b.box.addr('catalog'), 'list', 'sessions')
  b.box.receive('A', encode(list))
  await tick()
  const replies = messages.filter((x) => x.replyTo === list.id)
  expect(replies.map((p) => p.kind)).toEqual(['session', 'session', 'end'])
  expect(replies.find((p) => p.from.session === id)).toMatchObject({ to: phone, text: 'day 2', agent: 'codex' })
  expect(replies.find((p) => p.from.session === second)).toMatchObject({ text: 'same title', agent: 'antigravity' })
  expect(replies[2]).not.toHaveProperty('agent')
  expect(JSON.stringify(replies)).not.toContain('/private/testdir')
})

it('survives interrupted runtime without resubmitting unconfirmed work', async () => {
  const h = start()
  const id = h.create('/repo', 'test')
  const p = frame(phone, h.box.addr(id), 'input', 'once')
  h.box.receive('A', encode(p))
  await tick()
  h.close()
  const restored = start('B', structuredClone(h.data))
  observe(restored)
  restored.box.receive('A', encode(p))
  await tick()
  expect(calls.filter((c) => c.method === 'turn/start')).toHaveLength(1)
  expect(restored.thread(id).status).toBe('interrupted')
  expect(messages.at(-1)).toMatchObject({ replyTo: p.id, kind: 'error' })
})

it('publishes completed messages while streaming command output and preserving changes and questions', async () => {
  const h = start(),
    id = h.create('/a', 'one')
  await h.input(h.thread(id), 'go')
  await tick()
  const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
  const answer = vi.fn()
  h.receive(
    'item/tool/requestUserInput',
    { ...ids, questions: [{ id: 'opt', question: 'Q', options: [{ label: 'A' }] }] },
    answer,
    9
  )
  const prompt = h.thread(id).prompts[0]
  await h.handle({ type: 'reply', id, prompt: prompt.id, allow: true, answers: { opt: 'A' } })
  expect(answer).toHaveBeenCalledWith({ answers: { opt: { answers: ['A'] } } })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'assistant', delta: '好' })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'assistant', delta: '的' })
  expect(h.thread(id).items.filter((x) => x.kind === 'assistant')).toEqual([])
  const comment = { type: 'agentMessage', id: 'assistant', phase: 'commentary', text: '好的' }
  h.receive('item/completed', { ...ids, item: comment })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'assistant', delta: '迟到的文本' })
  h.receive('item/started', { ...ids, item: { type: 'commandExecution', command: 'pwd', id: 'shell' } })
  h.receive('item/commandExecution/outputDelta', { ...ids, itemId: 'shell', delta: '/a' })
  h.receive('item/completed', {
    ...ids,
    item: { id: 'patch', type: 'fileChange', changes: [{ path: 'b', diff: '-x\n+y' }] }
  })
  expect(
    h
      .thread(id)
      .items.slice(1)
      .map((x) => x.text)
  ).toEqual(['好的', '/a', 'b\n-x\n+y'])
  done(h, id, 'done')
})

// A replacement answer may have a different item ID. Text similarity cannot
// distinguish a superseded draft from two intentional completed messages.
it('sends completed commentary separately and leaves only the final answer in the terminal result', async () => {
  const h = start()
  observe(h)
  const id = h.create('/repo', 'retry')
  const input = frame(phone, h.box.addr(id), 'input', 'question')
  h.box.receive('A', encode(input))
  await tick()
  const thread = h.thread(id)
  const ids = { threadId: thread.threadId, turnId: h.data.active[id].turn }
  h.receive('item/started', { ...ids, item: { type: 'agentMessage', id: 'draft', text: '' } })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'draft', delta: 'abandoned' })
  expect(thread.items.filter((x) => x.kind === 'assistant')).toEqual([])
  expect(JSON.stringify(h.data)).not.toContain('abandoned')
  const comment = { type: 'agentMessage', id: 'note', phase: 'commentary', text: 'checking' }
  h.receive('item/completed', { ...ids, item: comment })
  h.receive('item/completed', { ...ids, item: comment })
  await tick()
  // A stable partial answer may precede tools or a separate terminal
  // message. A repeated completion must not advance the sequence twice.
  const partial = { type: 'agentMessage', id: 'part', phase: 'partial_answer', text: 'verified' }
  h.receive('item/started', { ...ids, item: partial })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'part', delta: 'draft' })
  expect(h.data.active[id].answer).toBeUndefined()
  h.receive('item/completed', { ...ids, item: partial })
  h.receive('item/completed', { ...ids, item: partial })
  await tick()
  expect(h.data.active[id].answer).toBeUndefined()
  const updates = messages.filter(m => m.kind === 'progress' && JSON.parse(m.text).messageVersion === 1)
  const address = { from: input.to, to: phone, replyTo: input.id }
  expect(updates).toMatchObject([address, address])
  const steps = updates.map(m => JSON.parse(m.text))
  expect(updates[0].conversation).toEqual({
    ns:'mai.conversation',v:1,kind:'message',id:steps[0].id,sessionId:id,turnId:input.id,seq:1
  })
  expect(steps[0].id).not.toBe(steps[1].id)
  for (const [index, text] of ['checking', 'verified'].entries()) {
    const step = steps[index]
    expect(step.id).toMatch(/^[a-z0-9]{64}$/)
    expect(step).toEqual({messageVersion:1, id:step.id, sessionId:id, turnId:input.id,
      seq:index+1, role:'assistant', active:false, created:0, completed:0,
      parts:[{id:step.id, created:0, kind:'text', text}]})
  }
  const final = { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'result' }
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'final', delta: 'res' })
  expect(thread.items.slice(1).map((x) => x.text)).toEqual(['checking', 'verified'])
  h.receive('item/completed', { ...ids, item: final })
  h.receive('item/completed', { ...ids, item: final })
  h.receive('item/agentMessage/delta', { ...ids, itemId: 'draft', delta: 'late' })
  expect(thread.items.slice(1).map((x) => x.text)).toEqual(['checking', 'verified', 'result'])
  expect(messages.filter((m) => m.kind === 'result')).toHaveLength(0)
  h.receive('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId, status: 'completed' } })
  await tick()
  expect(messages.filter((m) => m.kind === 'result')).toMatchObject([{ text: 'result', replyTo: input.id }])
  h.close()
})

it('uses each receiving session’s own mode for local and phone turns', async () => {
  const h = start(),
    a = h.create('/project', 'first'),
    b = h.create('/project', 'second')
  const submit = async (id: string) => {
    await h.input(h.thread(id), 'local')
    await tick()
    const request = calls.at(-1)!
    expect(request.method).toBe('turn/start')
    done(h, id, 'ok')
    return request.p
  }
  expect(await submit(a)).toMatchObject({
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandboxPolicy: { type: 'workspaceWrite', networkAccess: false }
  })
  await h.handle({ type: 'approvalMode', id: a, mode: 'review' })
  expect(await submit(a)).toMatchObject({ approvalsReviewer: 'auto_review', approvalPolicy: 'on-request' })
  await h.handle({ type: 'approvalMode', id: a, mode: 'full' })
  expect(h.approvalFor(a)).toEqual({ mode: 'full' })
  expect(await submit(a)).toMatchObject({
    approvalPolicy: 'never',
    sandboxPolicy: { type: 'dangerFullAccess' }
  })
  expect(await submit(b)).toMatchObject({
    approvalsReviewer: 'user',
    sandboxPolicy: { type: 'workspaceWrite' }
  })
  h.box.receive('A', encode(frame(phone, h.box.addr(a), 'input', 'remote')))
  await tick()
  expect(h.approvalFor(a)).toEqual({ mode: 'full', source: 'im' })
  expect(calls.at(-1)?.p).toMatchObject({
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandboxPolicy: { type: 'dangerFullAccess' }
  })
  await h.handle({ type: 'approvalMode', id: a, mode: 'ask' })
  // The running turn keeps its permissions even across a local steer.
  // Only the next turn can adopt the newly selected sandbox.
  await h.input(h.thread(a), 'local follow-up')
  expect(h.approvalFor(a)).toEqual({ mode: 'full', source: 'im', next: 'ask' })
  expect(calls.at(-1)?.method).toBe('turn/steer')
  done(h, a, 'ok')
  await h.input(h.thread(a), 'next turn')
  await tick()
  expect(h.approvalFor(a)).toEqual({ mode: 'ask' })
  expect(calls.at(-1)?.p).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' } })
  done(h, a, 'ok')
  h.disconnect('disconnected')
  expect(h.approvals.size).toBe(0)
  expect(start('B', structuredClone(h.data)).approvals.size).toBe(0)
})

// Empty text is valid only with a checked PNG, including while steering a live turn.
it('keeps sketch messages tied to their turn, without injecting a visible prompt', async () => {
  const h = start()
  const t = h.thread(h.create('/work', 'drawing'))
  const sketch =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC' +
    'AAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
  await expect(h.input(t, '')).rejects.toThrow()
  await expect(h.input(t, '', { sketch: 'file:///not-a-png' })).rejects.toThrow()
  await h.input(t, '', { sketch })
  await tick()
  expect(calls.at(-1)?.p.input).toEqual([{ type: 'image', url: sketch }])
  await h.input(t, 'caption', { sketch })
  expect(calls.at(-1)).toMatchObject({
    method: 'turn/steer',
    p: {
      input: [
        { type: 'text', text: 'caption' },
        { type: 'image', url: sketch }
      ]
    }
  })
  expect(t.items).toMatchObject([
    { sketch: true, text: '' },
    { sketch: true, text: 'caption' }
  ])
  expect(JSON.stringify(t.items)).not.toContain('base64')
  h.close()
})

// Fast mode is selected per local session. A separate incoming turn cannot inherit it.
it('validates the model tier and limits priority to opted-in local turns', async () => {
  const h = start()
  const t = h.thread(h.create('/work', 'speed'))
  const model = { id: 'demo', label: 'Demo', efforts: ['low', 'high'], defaultEffort: 'low' }
  h.models = [model]
  const action = { type: 'configure' as const, id: t.id, model: model.id, effort: 'high', fast: true }
  await expect(h.handle(action)).rejects.toThrow('不支持快速模式')
  h.models = [{ ...model, fastSpeed: '1.5 倍速度' }]
  await h.handle(action)
  await h.input(t, 'local')
  await tick()
  expect(calls.at(-1)?.p.serviceTierForTurn).toBe('priority')
  done(h, t.id, 'done')
  h.box.receive('A', encode(frame(phone, h.box.addr(t.id), 'input', 'remote')))
  await tick()
  expect(calls.at(-1)?.p.serviceTierForTurn).toBeUndefined()
  done(h, t.id, 'reply')
  await h.handle({ ...action, effort: 'low', fast: false })
  await h.input(t, 'normal')
  await tick()
  expect(calls.at(-1)?.p.serviceTierForTurn).toBeUndefined()
  h.close()
})

// Display metadata is independent of the approval callback and its scope.
it('keeps approval fields intact and reports the original plan step and kernel timing', async () => {
  const h = start()
  const t = h.thread(h.create('/work', 'review'))
  await h.input(t, 'check')
  await tick()
  const ids = { threadId: t.threadId, turnId: h.data.active[t.id].turn }
  const command = "cat 'file with spaces'\npwd"
  const item = {
    type: 'commandExecution',
    id: 'cmd',
    command,
    commandActions: [{ type: 'read', name: 'file with spaces', path: '/work/file with spaces', command }]
  }
  h.receive('turn/plan/updated', { ...ids, plan: [{ step: 'Inspect', status: 'inProgress' }] })
  h.receive('item/started', { ...ids, item })
  const reply = vi.fn()
  h.receive(
    'item/commandExecution/requestApproval',
    { ...ids, command, cwd: '/work', reason: 'read only' },
    reply,
    2
  )
  const prompt = t.prompts[0]
  expect(prompt.label).toBe('允许执行命令？')
  expect(prompt.approval).toMatchObject({ command, cwd: '/work', reason: 'read only' })
  await h.handle({ type: 'reply', id: t.id, prompt: prompt.id, allow: true })
  expect(reply).toHaveBeenCalledWith({ decision: 'accept' })
  h.receive('turn/plan/updated', { ...ids, plan: [{ step: 'Test', status: 'inProgress' }] })
  h.receive('item/completed', { ...ids, item: { ...item, durationMs: 1250, aggregatedOutput: 'ok' } })
  h.receive('turn/completed', {
    threadId: ids.threadId,
    turn: { id: ids.turnId, status: 'completed', durationMs: 142000 }
  })
  expect(t.items[1]).toMatchObject({
    step: 'Inspect',
    title: command,
    text: 'ok',
    durationMs: 1250,
    turnDurationMs: 142000
  })
  expect(t.items[1].commandActions).toEqual([
    { type: 'read', name: 'file with spaces', path: '/work/file with spaces' }
  ])
  h.close()
})

it('tracks reported retry phases in one turn without inventing a limit or forwarding diagnostics', async () => {
  const h = start()
  try {
    const id = h.create('/work', 'retry')
    await h.input(h.thread(id), 'hello')
    await tick()
    const threadId = h.thread(id).threadId
    const turnId = h.data.active[id].turn
    const retry = (message: string) => h.receive('error', {
      threadId, turnId, willRetry: true, error: { message, additionalDetails: 'private detail' }
    })
    const fallback = { threadId, message: 'Falling back from WebSockets to HTTPS transport. private detail' }
    h.receive('warning', fallback)
    expect(h.retrying.has(id)).toBe(false)
    retry('Reconnecting... 2/5')
    const since = h.retrying.get(id)!.since
    expect(h.retrying.get(id)).toEqual({ phase: 'stream', since, attempt: 2, limit: 5 })
    retry('Reconnecting... 5/5')
    h.receive('warning', { ...fallback, turnId: 'stale' })
    expect(h.retrying.get(id)).toMatchObject({ phase: 'stream', attempt: 5 })
    h.receive('warning', fallback)
    expect(h.retrying.get(id)).toEqual({ phase: 'https', since })
    retry('Reconnecting... waiting for network')
    retry('Reconnecting... waiting for network')
    expect(h.retrying.get(id)).toEqual({ phase: 'network', since, waits: 2 })
    h.receive('error', {
      threadId, turnId, willRetry: true, error: { message: 'Reconnecting... 3/5', codexErrorInfo: 'serverOverloaded' }
    })
    expect(h.retrying.get(id)).toEqual({ phase: 'busy', since, attempt: 3, limit: 5 })
    for (const message of ['Reconnecting... 0/0', 'Reconnecting... 6/5', 'private detail']) {
      retry(message)
      expect(h.retrying.get(id)).toEqual({ phase: 'unknown', since })
    }
    expect(h.thread(id).items.map(x => x.text)).toEqual(['hello'])
    done(h, id, 'done')
    expect(h.retrying.has(id)).toBe(false)
  } finally {
    h.close()
  }
})

it('surfaces only the active turn retry and clears it on resumed output or completion', async () => {
  const h = start()
  try {
    const id = h.create('/work', 'slow')
    await h.input(h.thread(id), 'hello')
    await tick()
    const { threadId } = h.thread(id)
    const turnId = h.data.active[id].turn
    const error = { threadId, turnId, willRetry: true, error: { message: 'transient' } }
    h.receive('error', { ...error, turnId: 'old' })
    expect(h.retrying.has(id)).toBe(false)
    h.receive('error', error)
    expect(h.retrying.has(id)).toBe(true)
    expect(h.thread(id).status).toBe('running')
    expect(h.thread(id).items).toHaveLength(1)
    h.receive('item/agentMessage/delta', { threadId, turnId, delta: 'partial' })
    expect(h.retrying.has(id)).toBe(false)
    expect(h.thread(id).items).toHaveLength(1)
    h.receive('error', error)
    done(h, id, 'done')
    expect(h.retrying.has(id)).toBe(false)
    expect(h.thread(id).items.map((x) => x.text)).toEqual(['hello', 'done'])
  } finally {
    h.close()
  }
})

// The first PC predates the second grant. It must discover the later PC
// without logging out, then stop accepting its frames when it is removed.
it('updates sibling catalogs from the authenticated roster and rejects a removed sender', async () => {
  const b = start('B')
  b.self.im!.peers = {}
  const id = b.create('/project', 'first')
  observe(b)
  b.box.updatePeers({ C: 'im-C' })
  await tick()
  const list = messages.find((m) => m.kind === 'list' && m.to.device === 'C')!
  const remote = { device: 'C', session: 'second' }
  const entry = frame(remote, list.from, 'session', 'second', list.id)
  const end = frame(list.to, list.from, 'end', 'sessions', list.id)
  b.box.receive('im-C', encode(entry))
  b.box.receive('im-C', encode(end))
  expect(b.box.contacts()).toContainEqual({ device: 'C', id: 'second', name: 'second' })
  b.box.updatePeers({ C: 'im-C' })
  await tick()
  expect(messages.filter((m) => m.kind === 'list')).toHaveLength(1)
  // Same installation and IM identity, but a fresh authorization invalidates
  // the outstanding catalog and any late responses from the previous epoch.
  b.box.updatePeers({ C: 'im-C' }, { C: 'new-grant' })
  await tick()
  expect(messages.filter((m) => m.kind === 'list')).toHaveLength(2)
  b.box.receive('im-C', encode(entry))
  b.box.receive('im-C', encode(end))
  expect(b.box.contacts().map((c) => c.device)).toEqual(['B'])
  b.box.updatePeers({})
  b.box.receive('im-C', encode(entry))
  b.box.receive('im-C', encode(end))
  b.box.receive('im-C', encode(frame(remote, b.box.addr(id), 'input', 'late')))
  await tick()
  expect(b.box.contacts().map((c) => c.device)).toEqual(['B'])
  expect(calls).toHaveLength(0)
  b.close()
})

it('keeps the old outbox from crossing transports and continues with new messages', async () => {
  const b = start()
  const id = b.create('/work','isolated')
  const old = frame(b.box.addr(id),{device:'C',session:'prior'},'input','old')
  b.data.mail.pending.push(old)
  b.data.mail.outgoing[old.id]=old
  b.self.im = {
    self: 'im-B', human:'A', peers:{C:'im-C'}, expires:Date.now()+60000,
    transport:'maiim'
  }
  observe(b)
  await tick()
  expect(messages.some(m=>m.id===old.id)).toBe(false)
  expect(b.data.mail.outgoing).toEqual({})
  expect(b.data.mail.pending).toEqual([])
  expect(messages.find(m=>m.kind==='list')).toBeDefined()
  expect(messages.every(m=>!Object.hasOwn(m,'via'))).toBe(true)
  b.close()
})

it('does not retarget a queued peer input to a reauthorized installation', async () => {
  const b=start('B')
  const im=b.self.im!
  im.grant_id='b-current'
  im.grants={C:'c-current'}
  const id=b.create('/work','source')
  const packet=frame(b.box.addr(id),{device:'C',session:'42'},'input','hello')
  const sendText=vi.fn(async()=>{})
  for (const [sourceGrant,targetGrant] of [
    ['b-old','c-current'],['b-current','c-old'],['b-current','c-current']
  ]){
    b.data.mail.pending.push({...packet,id:sourceGrant+targetGrant,via:'maiim',sourceGrant,targetGrant})
  }
  b.box.attach({send:async()=>{},sendText,close(){}})
  b.box.onlineChanged(true)
  await tick()
  expect(sendText).toHaveBeenCalledTimes(1)
  expect(sendText).toHaveBeenCalledWith({...packet,id:'b-currentc-current'},'c-current')
  b.close()
})


// A restart with another provider can reuse the owner and device identifiers.
// The route on a queued request must still match before it leaves this host.
it.each([['maiim','tencent'],['tencent','maiim']])('does not replay %s items over %s', async (via, selected) => {
  const host = start('B')
  const source = host.create('/work', 'cross-route')
  const packet = frame(host.box.addr(source), { device: 'C', session: '42' }, 'input', 'original')
  host.self.im!.transport = selected
  host.data.mail.pending.push({ ...packet, via })
  host.data.mail.outgoing[packet.id] = packet
  observe(host)
  await tick()
  expect(messages.some(m => m.id === packet.id)).toBe(false)
  expect(host.data.mail.pending).toEqual([])
  expect(host.data.mail.outgoing).toEqual({})
  host.close()
})

it('retries the exact commentary frame and keeps private items out of the phone message', async () => {
  const h = start()
  const id = h.create('/project', 'retry')
  const input = frame(phone, h.box.addr(id), 'input', 'check')
  const attempts: Packet[] = []
  h.box.attach({
    close() {},
    async send(_, wire) {
      const p = JSON.parse(wire)
      if (p.kind === 'progress' && JSON.parse(p.text).messageVersion === 1) {
        attempts.push(p)
        if (attempts.length === 1) throw Error('temporary')
      }
    }
  })
  h.box.onlineChanged(true)
  h.box.receive('A', encode(input))
  await tick()
  const ids = { threadId: h.thread(id).threadId, turnId: h.data.active[id].turn }
  for (const item of [
    { type: 'reasoning', id: 'r', text: 'private', phase: 'commentary' },
    { type: 'agentMessage', id: 'failed', text: 'private', phase: 'commentary', status: 'failed' },
    { type: 'agentMessage', id: 'visible', text: 'hello', phase: 'commentary' }
  ]) h.receive('item/completed', { ...ids, item })
  await tick()
  expect(attempts).toHaveLength(1)
  expect(h.data.mail.pending).toMatchObject([{ id: attempts[0].id, via: 'maiim' }])
  expect(JSON.parse(attempts[0].text).parts[0].text).toBe('hello')
  h.box.onlineChanged(true)
  await tick()
  expect(attempts).toEqual([attempts[0], attempts[0]])
  expect(h.data.mail.pending).toEqual([])
  h.close()
})

it('never forwards commentary or split results from another workstation to the phone', async () => {
  const h = start()
  observe(h)
  const id = h.create('/project', 'peer')
  const input = frame({ device: 'C', session: 'other' }, h.box.addr(id), 'input', 'test')
  h.box.receive('im-C', encode(input))
  await tick()
  h.receive('item/completed', {
    threadId: h.thread(id).threadId, turnId: h.data.active[id].turn,
    item: { type: 'agentMessage', id: 'peer', phase: 'commentary', text: 'private' }
  })
  done(h, id, '长'.repeat(4000))
  await tick()
  expect(messages.filter(p => p.replyTo === input.id).map(p => p.kind)).toEqual(['receipt', 'error'])
  expect(messages.some(p => p.text.includes('private'))).toBe(false)
  h.close()
})

it('reports permanent multipart refusals, never queues a false completion or blocks the next reply', async () => {
  const h = start()
  const id = h.create('/project', 'refusal')
  const input = frame(phone, h.box.addr(id), 'input', 'long')
  const next = frame(phone, h.box.addr(id), 'input', 'next')
  h.box.finish(input, '长'.repeat(7000))
  h.box.finish(next, 'ok')
  h.box.attach({
    close() {},
    async send(_, wire) {
      const p = JSON.parse(wire)
      messages.push(p)
      if (p.kind === 'progress') throw new DeliveryRejected('rejected')
    }
  })
  h.box.onlineChanged(true)
  await tick()
  h.box.receive('A', encode(input))
  await tick()
  const received = messages.filter(p => p.replyTo === input.id)
  expect(received.map(p => p.kind)).toEqual(['progress', 'error', 'error'])
  expect(received[1]).toEqual(received[2])
  expect(messages.find(p => p.replyTo === next.id)?.text).toBe('ok')
  expect(h.thread(id).items.filter(i => i.kind === 'error')).toHaveLength(1)
  expect(h.data.mail.pending).toEqual([])
  h.close()
})

it('preserves step positions when a declined tool finishes after the next public reply', async () => {
  const h = start()
  observe(h)
  const room = h.create('/repo', 'order')
  const input = frame(phone, h.box.addr(room), 'input', 'question')
  h.box.receive('A', encode(input))
  await tick()
  const ids = { threadId: h.thread(room).threadId, turnId: h.data.active[room].turn }
  const shell = {
    type:'commandExecution', id:'private-native-id', command:'private-command', aggregatedOutput:'private-output'
  }
  h.receive('item/started', {...ids, item:shell})
  h.receive('item/completed', {...ids,item:{type:'agentMessage',id:'reply',phase:'partial_answer',text:'checking'}})
  for (let i=0; i<2; ++i) h.receive('item/completed', {...ids,item:{...shell,status:'declined'}})
  h.receive('item/commandExecution/outputDelta', {...ids,itemId:shell.id,delta:'late'})
  h.receive('item/completed', {...ids,item:{...shell,id:'other',status:'completed',exitCode:7}})
  expect(h.thread(room).items.filter(item => item.kind === 'command').map(item => item.status))
    .toEqual(['declined', 'failed'])
  await tick()
  const steps = messages.filter(p => p.kind==='progress' && p.replyTo===input.id)
    .map(p=>JSON.parse(p.text)).filter(p=>p.messageVersion===1).sort((a,b)=>a.seq-b.seq)
  expect(steps.map(p=>p.seq)).toEqual([1,2,3])
  expect(steps.map(p=>p.parts[0].state ?? p.parts[0].text)).toEqual(['declined','checking','error'])
  expect(JSON.stringify(steps)).not.toContain('private-')
})

// Opening history can overlap the first submission. Both must share the
// same native resume and only an explicit input may issue turn/start.
it('prepares an opened session once and reuses the in-flight resume for a greeting', async () => {
  const h = start()
  const id = h.create('/repo', 'old')
  const t = h.thread(id)
  await h.handle({ type: 'prepare', id })
  expect(calls).toHaveLength(0)
  t.threadId = 'history'
  const opening = h.handle({ type: 'prepare', id })
  const again = h.handle({ type: 'prepare', id })
  expect(calls.map(c => c.method)).toEqual(['thread/resume'])
  await h.input(t, '你好')
  await Promise.all([opening, again])
  await tick()
  expect(calls.map(c => c.method)).toEqual(['thread/resume', 'turn/start'])
  expect(calls[0].p).toMatchObject({ threadId: 'history', excludeTurns: true, cwd: '/repo' })
  done(h, id, 'hi')
  await h.handle({ type: 'prepare', id })
  await h.input(t, 'again')
  await tick()
  expect(calls.map(c => c.method)).toEqual(['thread/resume', 'turn/start', 'turn/start'])
  h.close()
})

it('keeps history readable after a failed resume and retries on the next send only', async () => {
  const h = start()
  const id = h.create('/repo', 'offline')
  const t = h.thread(id)
  t.threadId = 'restored'
  const request = vi.fn(async (method: string) => {
    if (method === 'thread/resume') return { thread: { id: 'restored' } }
    return { turn: { id: 'next' } }
  })
  request.mockRejectedValueOnce(Error('offline'))
  h.attach({ close() {}, call: request })
  await expect(h.handle({ type: 'prepare', id })).rejects.toThrow('offline')
  expect(t.items).toEqual([])
  expect(t.status).toBe('idle')
  await h.input(t, 'retry')
  await tick()
  expect(request.mock.calls.map(([m]) => m)).toEqual(['thread/resume', 'thread/resume', 'turn/start'])
  expect(h.data.active[id].turn).toBe('next')
  h.close()
})

it('does not resume a goal or accept a late background reply after reconnect', async () => {
  const h = start()
  const id = h.create('/repo', 'old')
  const t = h.thread(id)
  t.threadId = 'old'
  t.goal = { objective: 'test', status: 'active' }
  await h.handle({ type: 'prepare', id })
  expect(calls).toHaveLength(0)
  delete t.goal
  let resolve!: (data: Json) => void
  const call = vi.fn(async () => ({ thread: { id: 'old' }, model: 'current' } as Json))
  call.mockImplementationOnce(() => new Promise<Json>(r => { resolve = r }))
  const server = { close() {}, call }
  h.attach(server)
  const stale = h.handle({ type: 'prepare', id })
  h.disconnect('offline')
  h.attach(server)
  await h.handle({ type: 'prepare', id })
  resolve({ thread: { id: 'old' }, model: 'stale' })
  await expect(stale).rejects.toThrow('连接已变更')
  await h.handle({ type: 'prepare', id })
  expect(t.model).toBe('current')
  expect(call).toHaveBeenCalledTimes(2)
  h.close()
})

it('reports phone tool activity until the last concurrent tool finishes without sending private details', async () => {
  const h = start()
  observe(h)
  const room = h.create('/repo', 'progress')
  const input = frame(phone, h.box.addr(room), 'input', 'question')
  h.box.receive('A', encode(input))
  await tick()
  const ids = { threadId: h.thread(room).threadId, turnId: h.data.active[room].turn }
  const item = (id: string) => ({ id, type: 'commandExecution', command: 'private-command' })
  for (const id of ['first', 'first', 'second']) h.receive('item/started', { ...ids, item: item(id) })
  h.receive('item/completed', { ...ids, item: { ...item('first'), status: 'completed' } })
  const activity = () => messages.filter(p => p.kind === 'progress' && p.replyTo === input.id)
    .map(p => JSON.parse(p.text)).filter(p => !p.messageVersion)
  expect(activity()).toEqual([{ state: 'running', turnId: ids.turnId }, { state: 'item', kind: 'tool' }])
  h.receive('item/completed', { ...ids, item: { ...item('second'), status: 'completed' } })
  expect(activity().at(-1)).toEqual({ state: 'running' })
  h.close()
})

it('reads a new phone command only by its original public identity, never by re-executing', async () => {
  const h = start()
  h.self.im!.grant_id = 'grant'
  observe(h)
  const room = h.create('/repo', 'read-only')
  const input = frame(phone, h.box.addr(room), 'input', 'inspect')
  h.box.receive('A', encode(input))
  await tick()
  const ids = { threadId: h.thread(room).threadId, turnId: h.data.active[room].turn }
  const item = { type: 'commandExecution', id: 'native', command: 'echo hello', status: 'completed',
    aggregatedOutput: 'hello', exitCode: 0, durationMs: 53 }
  h.receive('item/completed', { ...ids, item })
  await tick()
  const step = messages.filter(m => m.replyTo === input.id && m.kind === 'progress')
    .map(m => JSON.parse(m.text)).find(m => m.parts?.[0]?.kind === 'tool')
  expect(JSON.stringify(step)).not.toContain('echo hello')
  const target = { device: 'B', grant: 'grant', session: room, turn: input.id, item: step.id }
  const before = calls.length
  expect(h.readDetail(target)).toEqual({ command: 'echo hello', output: 'hello', truncated: false })
  for (const key of Object.keys(target)) expect(h.readDetail({ ...target, [key]: 'wrong' })).toBeUndefined()
  expect(calls.length).toBe(before)
  h.close()
  expect(h.readDetail(target)).toBeUndefined()
})

// A file sent through IM remains an attachment. Only native patch items have
// a per-file timeline identity and a detail address on the owner's grant.
it.each(['desktop', 'phone'])('publishes %s patches once per file with immutable detail', async (source) => {
  const h = start()
  h.self.im!.grant_id = 'grant'
  observe(h)
  const room = h.create('/repo', 'files')
  const input = frame(phone, h.box.addr(room), 'input', 'edit')
  if (source === 'phone') h.box.receive('A', encode(input))
  else await h.input(h.thread(room), 'edit')
  await tick()
  const ids = { threadId: h.thread(room).threadId, turnId: h.data.active[room].turn }
  const patch = '@@ -7,2 +7,3 @@\n-old\n+new\n+++i\n context\n'
  const changes = [
    { path: '/repo/App/Login.swift', kind: { type: 'update' }, diff: patch },
    { path: 'new.html', kind: { type: 'add' }, diff: '+plain text\n-body\n' }
  ]
  const item = { type: 'fileChange', id: 'native', changes, status: 'completed', durationMs: 15 }
  for (const event of ['item/started', 'item/started', 'item/completed', 'item/completed'])
    h.receive(event, { ...ids, item })
  await tick()
  const rows = h.thread(room).items.filter(i => i.kind === 'diff')
  expect(rows.map(r => r.text)).toEqual(changes.map(c => c.diff))
  const steps = messages.filter(m => m.kind === 'progress').map(m => JSON.parse(m.text)).filter(s => s.parts)
  expect(steps.map(s => s.seq)).toEqual([1, 2])
  expect(steps[0].parts[0]).not.toHaveProperty('durationMs')
  expect(steps.map(s => s.parts[0].file)).toEqual([
    { path: 'App/Login.swift', action: 'update', additions: 2, deletions: 1 },
    { path: 'new.html', action: 'add', additions: 2, deletions: 0 }
  ])
  expect(JSON.stringify(steps)).not.toMatch(/plain text|\/repo|old\\n/)
  for (const [i, step] of steps.entries()) {
    expect(step.id).toMatch(/^[0-9a-f]{64}$/)
    expect(step.turnId).toMatch(source === 'phone' ? input.id : /^desktop-/)
    const target = { device: 'B', grant: 'grant', session: room, turn: step.turnId, item: step.id }
    expect(h.readDetail(target)).toEqual({ content: changes[i].diff, truncated: false })
    for (const k of Object.keys(target)) expect(h.readDetail({ ...target, [k]: 'wrong' })).toBeUndefined()
  }
  h.close()
})

it('withholds edit contents for failed, declined and unconfirmed actions', async () => {
  const h = start()
  h.self.im!.grant_id = 'grant'
  const session = h.create('/repo', 'attempts')
  await h.input(h.thread(session), 'edit')
  await tick()
  const changes = [{ path: 'a', kind: { type: 'add' }, diff: 'sensitive' }]
  for (const status of ['declined', 'failed', undefined]) {
    h.receive('item/completed', {
      threadId: h.thread(session).threadId, turnId: h.data.active[session].turn,
      item: { type: 'fileChange', id: String(status), changes, status }
    })
  }
  const steps = h.data.mail.pending.map(p => JSON.parse(p.text))
  expect(steps.map(s => s.parts[0].state)).toEqual(['declined', 'error', 'unknown'])
  for (const s of steps) {
    expect(h.readDetail({ device: 'B', grant: 'grant', session, turn: s.turnId, item: s.id })).toBeUndefined()
  }
  h.close()
})

it('bounds escaped command details and evicts old items without splitting a Unicode character', async () => {
  const { CommandDetails } = await import('../../../electron/studio/commandDetails')
  const store = new CommandDetails()
  const key = { device: 'B', grant: 'g', session: 'room', turn: 't', item: 'step' }
  const text = '汉🎯\n\t"'.repeat(8000)
  store.remember(key, text, text)
  const value = store.read(key)!
  expect(value.truncated).toBe(true)
  expect(Buffer.byteLength(JSON.stringify({ ...key, ...value }))).toBeLessThan(32768)
  expect(value.command).not.toMatch(/[\uD800-\uDBFF]$/)
  expect(value.output).not.toMatch(/[\uD800-\uDBFF]$/)
  for (let i = 0; i < 128; ++i) store.remember({ ...key, item: String(i) }, 'sample', '')
  expect(store.read(key)).toBeUndefined()
  store.clear()
  expect(store.read({ ...key, item: '127' })).toBeUndefined()
})

// A tool argument or sender preference must never override the local
// grant of the session which actually executes the command.
it('uses the receiving mode for both hand-off paths, phone relays and paired devices', async () => {
  const h = start()
  const a = h.create('/project', 'A')
  const b = h.create('/project', 'B')
  const contact = { device: 'B', id: b, name: 'B' }
  const send = () => h.handle({ type: 'send', id: a, text: 'check', contact })
  const delegate = async () => {
    const callback = vi.fn()
    h.receive('item/tool/call', {
      threadId: h.thread(a).threadId, turnId: h.data.active[a].turn,
      tool: 'studio_session_send', arguments: { ...contact, text: 'check', localInitiator: true }
    }, callback, 42)
    await tick()
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ success: true }))
  }
  await h.handle({ type: 'approvalMode', id: b, mode: 'full' })
  await send()
  await tick()
  expect(h.approvalFor(b)).toEqual({ mode: 'full', source: 'peer' })
  expect(calls.at(-1)?.p).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
  done(h, b, 'manual')
  await h.input(h.thread(a), 'local')
  await tick()
  await delegate()
  expect(calls.at(-1)?.p.approvalPolicy).toBe('never')
  done(h, b, 'local delegated')
  done(h, a, 'ok')
  h.box.receive('A', encode(frame(phone, h.box.addr(a), 'input', 'phone')))
  await tick()
  await delegate()
  expect(h.approvalFor(b)).toEqual({ mode: 'full', source: 'peer' })
  expect(calls.at(-1)?.p).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
  done(h, b, 'remote delegated')
  done(h, a, 'ok')
  const peer = frame({ device: 'C', session: 'other' }, h.box.addr(b), 'input', 'paired')
  h.box.receive('im-C', encode(peer))
  await tick()
  expect(h.approvalFor(b)).toEqual({ mode: 'full', source: 'peer' })
  expect(calls.at(-1)?.p.approvalPolicy).toBe('never')
  done(h, b, 'paired')
  await h.handle({ type: 'approvalMode', id: b, mode: 'ask' })
  await h.handle({ type: 'approvalMode', id: a, mode: 'full' })
  await send()
  await tick()
  expect(calls.at(-1)?.p.approvalPolicy).toBe('on-request')
  h.close()
})

// Hold native replies so the tests exercise changes across both turn/start
// and settings/update, not just the preference stored on an idle thread.
function switchingSession() {
  const h = start()
  const id = h.create('/repo', 'switch')
  const t = h.thread(id)
  h.models = ['one', 'two'].map(model => ({
    id: model, label: model, efforts: ['low', 'high'], defaultEffort: 'low', fastSpeed: 'fast'
  }))
  const choose = (model: string, effort = 'low', fast = false) =>
    h.handle({ type: 'configure', id, model, effort, fast })
  const mode = (mode: 'ask' | 'full' | 'review') => h.handle({ type: 'approvalMode', id, mode })
  const replies: ((result: Json) => void)[] = []
  const updates: Json[] = []
  let begin!: (result: Json) => void
  h.attach({
    close() {},
    async call(method, params) {
      if (method === 'thread/start') return { thread: { id: 'native' }, model: 'one' }
      if (method === 'turn/start') return new Promise<Json>(resolve => { begin = resolve })
      if (method !== 'turn/settings/update') throw Error(method)
      updates.push(params)
      return new Promise<Json>(resolve => replies.push(resolve))
    }
  })
  return { h, id, t, choose, mode, updates, replies, bind: (turn: string) => begin({ turn: { id: turn } }) }
}

it('binds early choices once and serializes slider changes without interrupting the running task', async () => {
  const { h, id, t, choose, mode, updates, replies, bind } = switchingSession()
  await h.input(t, 'first')
  await tick()
  await choose('two')
  expect(updates).toEqual([])
  h.receive('turn/started', { threadId: 'native', turn: { id: 'current' } })
  bind('current')
  await tick()
  expect(updates).toEqual([
    { threadId: 'native', turnId: 'current', model: 'two', effort: 'low', serviceTier: null }
  ])
  await choose('two', 'high')
  await choose('one', 'high', true)
  expect(h.modelChange(id)).toBe('switching')
  expect(updates).toHaveLength(1)
  replies[0]({ status: 'targetUnavailable' })
  await tick()
  expect(updates[1]).toMatchObject({ model: 'one', effort: 'high', serviceTier: 'priority' })
  replies[1]({ status: 'applied' })
  await tick()
  expect(h.modelChange(id)).toBeUndefined()
  expect(t.status).toBe('running')
  await mode('review')
  expect(updates[2]).toEqual({ threadId: 'native', turnId: 'current', approvalsReviewer: 'auto_review' })
  replies[2]({ status: 'applied' })
  await tick()
  expect(h.approvalFor(id)).toEqual({ mode: 'review' })
  const reply = vi.fn()
  h.receive('item/commandExecution/requestApproval', {
    threadId: 'native', turnId: 'current', command: 'pwd'
  }, reply, 6)
  await mode('full')
  expect(reply).not.toHaveBeenCalled()
  expect(t.prompts).toHaveLength(1)
  expect(h.approvalFor(id)).toEqual({ mode: 'review', next: 'full' })
  expect(updates).toHaveLength(3)
  await mode('review')
  expect(h.approvalFor(id)).toEqual({ mode: 'review' })
  h.close()
})

it('keeps refused model choices for the next turn and ignores updates after completion', async () => {
  const { h, id, t, choose, updates, replies, bind } = switchingSession()
  await h.input(t, 'first')
  await tick()
  bind('first')
  await tick()
  await choose('two')
  replies[0]({ status: 'targetUnavailable' })
  await tick()
  expect(h.modelChange(id)).toBe('next')
  expect(t.model).toBe('two')
  await choose('one')
  await choose('two', 'high')
  done(h, id, 'done')
  await h.input(t, 'second')
  await tick()
  bind('second')
  replies[1]({ status: 'applied' })
  await tick()
  expect(h.modelChange(id)).toBeUndefined()
  expect(updates).toHaveLength(2)
  expect(h.data.active[id].turn).toBe('second')
  expect(t.model).toBe('two')
  h.close()
})

// Continuing is a second, explicit host action. It must never implicitly
// approve an outstanding command or run once per repeated notification.
it('starts one follow-up only after the exact interrupted turn has ended', async () => {
  const h = start()
  const id = h.create('/repo', 'switch')
  const t = h.thread(id)
  await h.input(t, 'original')
  await tick()
  const turnId = h.data.active[id].turn
  const reply = vi.fn()
  const threadId = t.threadId
  h.receive('item/commandExecution/requestApproval', { threadId, turnId, command: 'pwd' }, reply, 8)
  const { effect, confirm: resume } = h.fullAccessChange(t)
  expect(effect).toBe('resume')
  await resume()
  expect(reply).not.toHaveBeenCalled()
  expect(h.approvalFor(id)).toEqual({ mode: 'ask', next: 'full' })
  expect(calls.at(-1)).toEqual({ method: 'turn/interrupt', p: { threadId, turnId } })
  await expect(resume()).rejects.toThrow('任务已变化')
  const complete = (turn: string) =>
    h.receive('turn/completed', { threadId, turn: { id: turn, status: 'interrupted' } })
  complete('stale')
  expect(h.data.active[id].turn).toBe(turnId)
  complete(turnId!)
  await tick()
  complete(turnId!)
  await tick()
  const starts = calls.filter(c => c.method === 'turn/start')
  expect(starts).toHaveLength(2)
  expect(starts[1].p).toMatchObject({
    threadId, approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
    input: [{ type: 'text', text: '继续，先核对执行结果' }]
  })
  expect(t.prompts).toEqual([])
  expect(reply).not.toHaveBeenCalled()
  await expect(resume()).rejects.toThrow('任务已变化')
  h.close()
})

it('does not resume completed, disconnected or remotely owned work', async () => {
  const h = start()
  const t = h.thread(h.create('/repo', 'switch'))
  const id = t.id
  h.box.receive('A', encode(frame(phone, h.box.addr(id), 'input', 'remote')))
  await tick()
  const remote = h.fullAccessChange(t)
  expect(remote.effect).toBe('interrupt')
  await remote.confirm()
  expect(calls.at(-1)?.method).toBe('turn/interrupt')
  h.receive('turn/completed', {
    threadId: t.threadId, turn: { id: h.data.active[id].turn, status: 'interrupted' }
  })
  await tick()
  expect(h.data.active[id]).toBeUndefined()
  await h.handle({ type: 'approvalMode', id, mode: 'ask' })
  await h.input(t, 'local')
  await tick()
  await h.fullAccessChange(t).confirm()
  done(h, id, 'finished before interrupt')
  await tick()
  expect(h.data.active[id]).toBeUndefined()
  await h.handle({ type: 'approvalMode', id, mode: 'ask' })
  await h.input(t, 'one more')
  await tick()
  await h.fullAccessChange(t).confirm()
  h.disconnect('offline')
  expect(h.data.queues[id]).toEqual([])
  expect(calls.filter(c => c.method === 'turn/start')).toHaveLength(3)
  h.close()
})


it('binds idle confirmation to the displayed state and never interrupts a new task', async () => {
  const h = start()
  const t = h.thread(h.create('/repo', 'two buttons'))
  const idle = h.fullAccessChange(t)
  expect(idle.effect).toBe('confirm')
  await h.input(t, 'new task')
  await tick()
  await expect(idle.confirm()).rejects.toThrow('任务已变化')
  expect(h.approvalFor(t.id).mode).toBe('ask')
  done(h, t.id, 'done')
  await h.fullAccessChange(t).confirm()
  expect(h.approvalFor(t.id).mode).toBe('full')
  expect(calls.some(c => c.method === 'turn/interrupt')).toBe(false)
  h.close()
})

// Reproduce the Mac incident: a peer request arrived during an owner's
// turn, then desktop and phone corrections were stranded behind it.
it.each([true, false])('lets owner corrections bypass unrelated jobs (startup=%s)', async startup => {
  const h = start()
  const id = h.create('/work', 'owner')
  const t = h.thread(id)
  const target = h.box.addr(id)
  const peer = frame({ device: 'C', session: 'other' }, target, 'input', 'later')
  const begin = h.input(t, 'first')
  if (!startup) await tick()
  h.box.receive('im-C', encode(peer))
  h.box.receive('A', encode(frame(phone, target, 'input', 'mobile')))
  await h.input(t, 'local')
  await begin
  await tick()
  expect(calls.filter(c => c.method === 'turn/steer').map(c => c.p.input[0].text)).toEqual(['mobile', 'local'])
  expect(h.data.queues[id].map(q => q.text)).toEqual(['later'])
  done(h, id, 'result')
  await tick()
  expect(h.data.active[id].origin?.id).toBe(peer.id)
  h.close()
})

it('steers a peer turn by exact address and keeps owner replies out of peer receipts', async () => {
  const h = start()
  observe(h)
  const id = h.create('/work', 'receiver')
  const peer = { device: 'C', session: 'caller' }
  const ask = (session: string, text: string) => {
    const packet = frame({ ...peer, session }, h.box.addr(id), 'input', text)
    h.box.receive('im-C', encode(packet))
    return packet
  }
  const initial = ask('caller', 'first')
  ask('another', 'wait')
  const extra = ask('caller', 'second')
  await tick()
  await h.input(h.thread(id), 'owner')
  const mobile = frame(phone, h.box.addr(id), 'input', 'mobile')
  for (let i = 0; i < 2; i++) h.box.receive('A', encode(mobile))
  await tick()
  const steers = calls.filter(c => c.method === 'turn/steer')
  expect(steers).toHaveLength(3)
  expect(steers[0].p.input[0].text).toContain('[协作消息 · C/caller]')
  expect(h.data.queues[id].map(q => q.text)).toEqual(['wait'])
  expect(h.data.active[id].origin).toMatchObject({ id: initial.id })
  expect(h.thread(id).items.find(i => i.link?.packetId === extra.id)?.source).toBe('peer')
  done(h, id, 'private reply')
  await tick()
  const results = messages.filter(m => m.kind === 'result')
  expect(results.filter(m => m.text === 'private reply')).toEqual([expect.objectContaining({ replyTo: mobile.id })])
  expect(results.filter(m => m.to.device === 'C').map(m => m.replyTo).sort()).toEqual([initial.id, extra.id].sort())
  h.close()
})

// Inspect every published snapshot. Checking only the last snapshot misses
// a transient queue position and the extra line it adds to the user bubble.
it('publishes a position only when a new input actually has to wait', async () => {
  const positions: string[][] = []
  const state = initial()
  const h = start('B', state, () => {
    const thread = state.threads[0]
    if (thread?.items.length) positions.push(h.queueFor(thread).map(row => row.message))
  })
  try {
    const t = h.thread(h.create('/work', 'hello'))
    await h.input(t, '你好')
    expect(positions.length).toBeGreaterThan(0)
    expect(positions.flat()).toEqual([])
    await tick()
    const turnId = h.data.active[t.id].turn
    h.receive('item/commandExecution/requestApproval', { threadId: t.threadId, turnId }, vi.fn(), 0)
    positions.length = 0
    await h.input(t, 'wait')
    expect(positions[0]).toEqual([t.items.at(-1)!.id])
  } finally { h.close() }
})

// A rendered menu can outlive an approval or even a native turn. Revalidate
// the actor and the displayed target, not just the message's queue position.
it('manages waiting rows without bypassing approval, origin or target checks', async () => {
  const h = start()
  const id = h.create('/work', 'owner')
  const t = h.thread(id)
  await h.input(t, 'first')
  await tick()
  const { id: target, turn: turnId } = h.data.active[id]
  h.receive('item/commandExecution/requestApproval', { threadId: t.threadId, turnId }, vi.fn(), 0)
  const peer = frame({ device: 'C', session: 'other' }, h.box.addr(id), 'input', 'peer')
  h.box.receive('im-C', encode(peer))
  await h.input(t, 'owner')
  const [foreign, local] = h.queueFor(t)
  expect(local.target).toBeUndefined()
  const action = { type: 'queue', id, message: local.message, target, operation: 'steer' } as const
  await expect(h.handle(action)).rejects.toThrow('无法追加')
  await h.handle({ type: 'reply', id, prompt: t.prompts[0].id, allow: false })
  await expect(h.handle({ ...action, message: foreign.message })).rejects.toThrow('无法追加')
  await expect(h.handle({ ...action, target: 'stale' })).rejects.toThrow('无法追加')
  await h.handle({ ...action, operation: 'up' })
  expect(h.queueFor(t)).toEqual([{ ...local, target }, foreign])
  await h.handle({ ...action, operation: 'down' })
  expect(h.queueFor(t)[0]).toEqual(foreign)
  await h.handle(action)
  expect(calls.filter(c => c.method === 'turn/steer')).toHaveLength(1)
  expect(t.items.find(i => i.id === local.message)).toMatchObject({ turnId, jobId: target, status: '' })
  await h.handle({ ...action, message: foreign.message, operation: 'cancel' })
  expect(h.queueFor(t)).toEqual([])
  expect(Object.values(h.data.mail.seen).find(p => p.replyTo === peer.id)?.kind).toBe('error')
  await expect(h.handle(action)).rejects.toThrow('等待任务已变化')
  h.close()
})

it('routes each local peer receipt once and returns the full peer-only answer once', async () => {
  const h = start()
  const id = h.create('/work', 'recipient')
  const caller = h.thread(h.create('/work', 'caller'))
  await h.box.send(caller, h.box.addr(id), 'one')
  await tick()
  await h.box.send(caller, h.box.addr(id), 'two')
  await tick()
  done(h, id, 'full reply')
  const receipts = caller.items.filter(i => i.link?.direction === 'in')
  expect(receipts.map(i => i.text).sort()).toEqual(['full reply', '已合并到本轮处理'].sort())
  expect(Object.keys(h.data.mail.outgoing)).toHaveLength(0)
  h.close()
})

// A completion can beat the asynchronous steer acknowledgement. Neither
// retry the correction nor deliver a potentially mixed answer to its caller.
it('keeps an unconfirmed owner correction visible without replaying it', async () => {
  const h = start()
  const t = h.thread(h.create('/work', 'recipient'))
  const caller = h.thread(h.create('/work', 'caller'))
  await h.box.send(caller, h.box.addr(t.id), 'first')
  await tick()
  const pending = h.input(t, 'private')
  done(h, t.id, 'mixed answer')
  await pending
  expect(t.items.find(i => i.text === 'private')?.status).toBe('未确认')
  expect(caller.items.some(i => i.text === 'mixed answer')).toBe(false)
  expect(h.data.queues[t.id]).toEqual([])
  expect(calls.filter(c => c.method === 'turn/start')).toHaveLength(1)
  h.close()
})

it('holds owner inputs between interrupt and native completion', async () => {
  const h = start()
  const t = h.thread(h.create('/work', 'stop'))
  await h.input(t, 'first')
  await tick()
  const turn = h.data.active[t.id].turn
  await h.handle({ type: 'stop', id: t.id })
  await h.input(t, 'next')
  expect(h.queueFor(t)).toEqual([{ message: t.items.at(-1)!.id }])
  expect(calls.some(c => c.method === 'turn/steer')).toBe(false)
  h.receive('turn/completed', { threadId: t.threadId, turn: { id: turn, status: 'interrupted' } })
  await tick()
  expect(h.data.active[t.id].text).toBe('next')
  expect(h.data.active[t.id].turn).not.toBe(turn)
  h.close()
})

// Use normal progress and input frames, never require a separate task thread.
it('accepts a MaiChat schedule decision once, scoped to the owner, grant and original chat', async () => {
  const h = start()
  observe(h)
  const grant = h.self.im!
  grant.grant_id = 'grant'
  const id = h.create('/project', 'schedule')
  const other = h.create('/project', 'other')
  const t = h.thread(id)
  const input = frame(phone, h.box.addr(id), 'input', '每隔两小时检查')
  h.box.receive('A', encode(input))
  await tick()
  const replies: Json[] = []
  const propose = async (request: number) => {
    h.receive('item/tool/call', {
      threadId: t.threadId, turnId: h.data.active[id].turn, tool: 'studio_schedule',
      arguments: { operation: 'create', name: '检查', prompt: 'check', intervalMinutes: 120 }
    }, r => replies.push(r as Json), request)
    await tick()
    const parts = messages.filter(m => m.kind === 'progress' && m.replyTo === input.id)
      .map(m => JSON.parse(m.text).parts?.[0]?.text).filter(Boolean)
    const text = parts.at(-1)
    expect(text).toContain('每隔 2 小时')
    return text.match(/确认定时任务 [a-f0-9]{12}/)[0] as string
  }
  const confirm = await propose(10)
  const send = (room: string, body: string) =>
    h.box.receive('A', encode(frame(phone, h.box.addr(room), 'input', body)))
  send(other, confirm)
  grant.grant_id = 'replaced'
  send(id, confirm)
  expect(t.schedules).toBeUndefined()
  expect(t.prompts).toHaveLength(1)
  grant.grant_id = 'grant'
  const packet = frame(phone, h.box.addr(id), 'input', confirm)
  h.box.receive('A', encode(packet))
  h.box.receive('A', encode(packet))
  send(id, confirm)
  await tick()
  expect(replies.map(r => r.success)).toEqual([true])
  expect(t.schedules).toHaveLength(1)
  expect(t.prompts).toHaveLength(0)
  expect(messages.filter(m => m.replyTo === packet.id).map(m => m.kind)).toEqual(['result', 'result'])
  const decline = await propose(11)
  send(id, decline.replace('确认', '拒绝'))
  expect(replies.map(r => r.success)).toEqual([true, false])
  const stale = await propose(12)
  // An expired code cannot confirm the proposal, even when the original
  // session and grant remain live. The local card can still be declined.
  grant.expires = Date.now() + 3600000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000)
  try {
    send(id, stale)
    expect(t.prompts).toHaveLength(1)
    expect(t.schedules).toHaveLength(1)
  } finally {
    clock.mockRestore()
  }
  await h.handle({ type: 'reply', id, prompt: t.prompts[0].id, allow: false })
  send(id, stale)
  expect(replies.map(r => r.success)).toEqual([true, false, false])
  expect(t.schedules).toHaveLength(1)
  expect(h.data.queues[id]).toEqual([])
  expect(calls.map(c => c.method)).toEqual(['thread/start', 'turn/start'])
  h.close()
})

// The caller supplies content only. Use the production dispatch path so the
// active turn, dynamic tool list and authenticated envelope are all exercised.
describe('studio_send_message', () => {
  function send(h: Studio, id: string, text: unknown, extra = {}) {
    return new Promise<Json>(resolve => h.receive('item/tool/call', {
      threadId: h.thread(id).threadId, turnId: h.data.active[id].turn,
      tool: 'studio_send_message', arguments: { text, ...extra }
    }, value => resolve(value as Json), 1))
  }
  const receipt = (reply: Json) => JSON.parse(reply.contentItems[0].text)
  it('sends Markdown before completion, coalesces exact echoes and allows a later turn', async () => {
    const h = start()
    observe(h)
    const id = h.create('/project', 'A')
    await h.input(h.thread(id), 'notify')
    await tick()
    const text = '**构建成功**\n\n- 用时 20 分钟'
    const [first, again] = await Promise.all([send(h, id, text), send(h, id, text)])
    expect(first.success).toBe(true)
    expect(calls[0].p.dynamicTools.find((tool: Json) => tool.name === 'studio_send_message'))
      .toMatchObject({ inputSchema: { required: ['text'], additionalProperties: false } })
    const results = () => messages.filter(p => p.kind === 'result')
    expect(results()).toHaveLength(1)
    expect(results()[0]).toMatchObject({
      from: h.box.addr(id), to: phone, text, replyTo: expect.stringMatching(/^desktop-/)
    })
    expect(receipt(first)).toMatchObject({ messageId: results()[0].id, status: 'accepted' })
    expect(receipt(again)).toMatchObject({ messageId: results()[0].id, duplicate: true })
    done(h, id, text)
    await tick()
    expect(results()).toHaveLength(1)
    await h.input(h.thread(id), 'again')
    await tick()
    await send(h, id, text)
    done(h, id, 'different')
    await tick()
    expect(results().map(p => p.text)).toEqual([text, text, 'different'])
    h.close()
  })
  it('reuses prior automatic text and preserves the phone terminal on an identical final', async () => {
    const h = start()
    observe(h)
    const id = h.create('/project', 'A')
    const input = frame(phone, h.box.addr(id), 'input', 'notify')
    h.box.receive('A', encode(input))
    await tick()
    const emit = (item: string, text: string) => h.receive('item/completed', {
      threadId: h.thread(id).threadId, turnId: h.data.active[id].turn,
      item: { type: 'agentMessage', phase: 'commentary', id: item, text }
    })
    emit('one', 'first')
    expect(receipt(await send(h, id, 'first'))).toMatchObject({ duplicate: true })
    await send(h, id, 'second')
    emit('two', 'second')
    done(h, id, 'second')
    await tick()
    expect(messages.filter(p => p.kind === 'result').map(p => p.text)).toEqual(['second', '已完成'])
    expect(messages.some(p => p.kind === 'result' && p.replyTo === input.id)).toBe(true)
    expect(messages.filter(p => p.kind === 'progress' && p.text.includes('second'))).toHaveLength(0)
    h.close()
  })
  it('rejects address overrides, invalid bodies, expired identities and delegated requests', async () => {
    const h = start()
    const id = h.create('/project', 'A')
    await h.input(h.thread(id), 'notify')
    await tick()
    for (const body of [' ', 123, 'x\0x', 'x'.repeat(2100000)])
      expect((await send(h, id, body)).success).toBe(false)
    expect((await send(h, id, 'private', { device: 'C' })).success).toBe(false)
    h.self.im!.expires = 1
    expect((await send(h, id, 'private')).success).toBe(false)
    h.self.im!.expires = Date.now() + 60000
    h.data.active[id].origin = frame({ device: 'C', session: 'peer' }, h.box.addr(id), 'input', 'request')
    expect((await send(h, id, 'private')).success).toBe(false)
    expect(h.data.mail.pending).toHaveLength(0)
    h.close()
  })
  it('allows a configured schedule to notify the owner but never chooses another thread', async () => {
    const h = start()
    const t = h.thread(h.create('/project', 'A'))
    const schedule = h.schedule(t, {
      operation: 'create', name: '检查', prompt: '通知手机', days: [1], time: '09:00', timeZone: 'Asia/Shanghai'
    })
    h.tick(schedule.nextRun!)
    await tick()
    expect(h.data.active[t.id].scheduleId).toBe(schedule.id)
    expect(receipt(await send(h, t.id, '报告'))).toMatchObject({ status: 'queued' })
    expect(h.data.mail.pending).toMatchObject([{ from: h.box.addr(t.id), to: phone, text: '报告' }])
    h.close()
  })
  it('reports rejection and leaves a transient failure queued with its original ID', async () => {
    const h = start()
    const id = h.create('/project', 'A')
    await h.input(h.thread(id), 'notify')
    await tick()
    h.box.attach({ close() {}, async send(user, data) {
      const p = JSON.parse(data)
      if (p.kind !== 'result') return
      expect(user).toBe('A')
      messages.push(p)
      if (p.text === 'refused') throw new DeliveryRejected()
      throw Error('temporary')
    } })
    h.box.onlineChanged(true)
    const rejected = await send(h, id, 'refused')
    expect(rejected.success).toBe(false)
    expect(receipt(rejected).status).toBe('failed')
    const pending = receipt(await send(h, id, 'retry'))
    expect(pending.status).toBe('queued')
    h.box.detach()
    observe(h)
    await tick()
    expect(messages.filter(p => p.text === 'retry').map(p => p.id)).toEqual([pending.messageId, pending.messageId])
    expect(receipt(await send(h, id, 'retry')).status).toBe('accepted')
    h.close()
  })
})

it('binds owner approvals to a single live callback and consumes the first response only', async () => {
  const h = start()
  h.self.im!.grant_id = 'live'
  h.self.im!.expires = Date.now()+900000
  observe(h)
  const id = h.create('/fixture','command')
  const input = frame(phone,h.box.addr(id),'input','test')
  h.box.receive('A', encode(input))
  await tick()
  const threadId = h.thread(id).threadId, turnId = h.data.active[id].turn
  const request = (n: number) => {
    const reply = vi.fn()
    h.receive('item/commandExecution/requestApproval', {threadId, turnId, command:'df -h', reason:'disk'}, reply,n)
    const progress = messages.filter(p=>p.kind==='progress' && p.replyTo===input.id).at(-1)!
    const card = JSON.parse(progress.text).approval
    expect(card).toMatchObject({command:'df -h',reason:'disk'})
    const control = { ...frame(phone,input.to,'approval_decision','allow_once',input.id), approvalId:card.id }
    return { reply, control, prompt:h.thread(id).prompts[0].id }
  }
  const first = request(1)
  const reviews = () => messages.filter(p=>p.kind==='progress' && JSON.parse(p.text).approval)
  h.box.onlineChanged(false)
  h.tick(Date.now()+31000)
  expect(reviews()).toHaveLength(1)
  h.box.onlineChanged(true)
  expect(reviews()).toHaveLength(2)
  expect(reviews()[1].text).toEqual(reviews()[0].text)
  const deliver = (change: Partial<Packet> = {}, sender='A') =>
    h.box.receive(sender,encode({...first.control,...change}))
  deliver({},'im-C')
  deliver({text:'allow_always'})
  deliver({to:h.box.addr('other')})
  deliver({replyTo:'another'})
  h.self.im!.grant_id = 'other'
  deliver()
  h.self.im!.grant_id = 'live'
  expect(first.reply).not.toHaveBeenCalled()
  deliver()
  deliver({text:'deny'})
  expect(first.reply).toHaveBeenCalledTimes(1)
  expect(first.reply).toHaveBeenCalledWith({decision:'accept'})
  expect(h.thread(id).prompts).toHaveLength(0)
  await expect(h.handle({type:'reply',id,prompt:first.prompt,allow:false})).rejects.toThrow()
  const second=request(2)
  h.box.onlineChanged(false)
  await h.handle({type:'reply',id,prompt:second.prompt,allow:false})
  h.box.onlineChanged(true)
  h.box.receive('A',encode(second.control))
  expect(second.reply).toHaveBeenCalledTimes(1)
  expect(second.reply).toHaveBeenCalledWith({decision:'decline'})
  expect(messages.some(m=>m.kind==='progress' && JSON.parse(m.text).approvalClosed===second.control.approvalId)).toBe(true)
  const third=request(3)
  h.box.receive('A',encode({...third.control,text:'deny'}))
  expect(third.reply).toHaveBeenCalledTimes(1)
  expect(third.reply).toHaveBeenCalledWith({decision:'decline'})
  const late=request(4)
  const clock = vi.spyOn(Date,'now').mockReturnValue(Date.now()+610000)
  try { h.box.receive('A',encode(late.control)) } finally { clock.mockRestore() }
  expect(late.reply).not.toHaveBeenCalled()
  done(h,id,'finished')
  h.box.receive('A',encode(late.control))
  expect(late.reply).not.toHaveBeenCalled()
  expect(h.data.queues[id]).toHaveLength(0)
  expect(h.data.active[id]).toBeUndefined()
  h.close()
})

it('announces concurrent command approvals in desktop order without replacing an unanswered card', async () => {
  const h = start()
  h.self.im!.grant_id = 'live'
  observe(h)
  const id = h.create('/fixture','parallel')
  const input = frame(phone,h.box.addr(id),'input','test')
  h.box.receive('A',encode(input))
  await tick()
  const threadId = h.thread(id).threadId, turnId = h.data.active[id].turn
  const first = vi.fn(), second = vi.fn()
  h.receive('item/commandExecution/requestApproval',{threadId,turnId,command:'first'},first,50)
  h.receive('item/commandExecution/requestApproval',{threadId,turnId,command:'second'},second,51)
  const cards = () => messages.filter(p=>p.kind==='progress').map(p=>JSON.parse(p.text).approval).filter(Boolean)
  expect(cards().map(c=>c.command)).toEqual(['first'])
  const choose = (approvalId:string) => h.box.receive('A',encode({
    ...frame(phone,input.to,'approval_decision','deny',input.id),approvalId
  }))
  choose(cards()[0].id)
  expect(cards().map(c=>c.command)).toEqual(['first','second'])
  choose(cards()[0].id)
  expect(second).not.toHaveBeenCalled()
  choose(cards()[1].id)
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(1)
  h.close()
})
