import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MaiGrant } from '../../../electron/studio/auth'
import { connectMaiIm, MaiIMClient } from '../../../electron/studio/maiim'
import { mediaStore } from '../../../electron/studio/maiimFiles'
import { encode, frame, phone, DeliveryRejected } from '../../../electron/studio/protocol'

// Synthetic HTTP fixtures are confined to a loopback login. Production uses the session transport.
const origin = 'http://127.0.0.1:19111'
const here = { device: 'pc', session: 'work' }
const event = { id: 'delivery', sender: 'phone', frame: frame(phone, here, 'input', 'hello') }
const empty = { messages: [], more: false }
const grant = (): MaiGrant => ({
  transport: 'maiim',
  token: 'test-only',
  self: 'me',
  human: 'phone',
  peers: {},
  expires: Date.now() + 60000,
  nickname: 'Alice',
  avatar: 'http://invalid.test/avatar'
})
type Reply = (op: string, body: any) => Response | object | Promise<object>
function setup(reply: Reply, receive = vi.fn()) {
  const im = grant()
  const hooks = {
    online: vi.fn(),
    expired: vi.fn(),
    profile: vi.fn(),
    receive,
    roster: vi.fn((peers: Record<string, string>) => {
      im.peers = peers
    })
  }
  const calls: { op: string; body: any; url: string; init: RequestInit }[] = []
  const transport = connectMaiIm(origin, 'pc', im, 'unused', hooks, async (url, init) => {
    const op = url.split('/').at(-1)!
    const body = JSON.parse(String(init.body))
    calls.push({ op, body, url, init })
    const result = await reply(op, body)
    if (result instanceof Response) return result
    return Response.json(op === 'roster' ? { ...im, devices: [], ...result } : result)
  })
  return { im, hooks, transport, calls }
}
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('waits for local acceptance before ack and uses the QR origin for all authenticated requests', async () => {
  let release!: () => void
  const wait = new Promise<void>((done) => {
    release = done
  })
  const { transport, calls, hooks } = setup(
    (op) => (op === 'poll' ? { messages: [event], more: false } : { ok: true, id: 'reply' }),
    vi.fn(() => wait)
  )
  await vi.advanceTimersByTimeAsync(1)
  expect(calls.map((c) => c.op)).toEqual(['poll', 'roster'])
  expect(JSON.parse(hooks.receive.mock.calls[0][1])).toEqual(event.frame)
  expect(hooks.profile).toHaveBeenCalledWith({ nickname: 'Alice' })
  release()
  await vi.advanceTimersByTimeAsync(1)
  expect(calls.at(-1)?.body).toEqual({ ids: ['delivery'] })
  const result = frame(here, phone, 'result', 'ok', event.frame.id)
  await transport.send('phone', encode(result))
  expect(calls.at(-1)?.body).toEqual({ frame: { ...result, conversation:{
    ns:'mai.conversation',v:1,kind:'result',state:'completed',sessionId:here.session,
    turnId:event.frame.id,id:result.id
  } } })
  for (const { op, url, init } of calls) {
    expect(url).toBe(origin + '/v1/auth/studio/maiim/' + op)
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      headers: { Authorization: 'Bearer test-only' }
    })
  }
  transport.close()
})

it('reconnects after an interrupted poll, refreshes unknown senders and stops on revocation', async () => {
  let count = 0
  const { transport, hooks, calls } = setup((op) => {
    if (op === 'roster') return count === 3 ? { peers: { other: 'remote' } } : {}
    if (op === 'ack') return { ok: true }
    if (++count === 1) throw Error('offline')
    if (count === 2) return empty
    if (count === 3 || count === 4)
      return {
        messages: [
          { ...event, sender: 'remote', frame: frame({ device: 'other', session: 'a' }, here, 'input', 'hi') }
        ],
        more: true
      }
    return new Response(null, { status: 401 })
  })
  await vi.advanceTimersByTimeAsync(16000)
  expect(hooks.online).toHaveBeenCalledWith(true)
  expect(hooks.roster).toHaveBeenLastCalledWith({ other: 'remote' })
  expect(hooks.expired).toHaveBeenCalledOnce()
  expect(calls.filter((c) => c.op === 'poll')).toHaveLength(5)
  expect(hooks.receive).toHaveBeenCalledOnce()
  await expect(transport.send('phone', encode(frame(here, phone, 'changed', 'x')))).rejects.toThrow()
})

// Exercise the actual SDK poll path, including its file envelope validation.
it('passes a captionless phone file to the mailbox without rewriting the input', async () => {
  const file = {
    ...event,
    frame: frame(phone, here, 'input', ''),
    attachment: { kind: 'file', name: 'note.txt', size: 3 },
    file_id: 'file-id'
  }
  const { hooks, transport } = setup((op) => (op === 'poll' ? { messages: [file], more: false } : {}))
  try {
    await vi.advanceTimersByTimeAsync(10)
    expect(hooks.receive).toHaveBeenCalledOnce()
    const [sender, wire, incoming] = hooks.receive.mock.calls[0]
    expect(sender).toBe('phone')
    expect(JSON.parse(wire)).toEqual(file.frame)
    expect(incoming.wire).toBe(wire)
  } finally {
    transport.close()
  }
})

it('never treats a file with missing metadata as a command, rejects stale routes and terminal sends', async () => {
  const { transport, calls, hooks } = setup((op) =>
    op === 'poll'
      ? { messages: [{ ...event, file_id: 'x' }], more: false }
      : op === 'send'
        ? new Response(null, { status: 409 })
        : { ok: true }
  )
  await vi.advanceTimersByTimeAsync(10)
  expect(hooks.receive).not.toHaveBeenCalled()
  const result = encode(frame(here, phone, 'result', 'hello', 'r'))
  await expect(transport.send('other', result)).rejects.toBeInstanceOf(DeliveryRejected)
  await expect(transport.send('phone', result)).rejects.toBeInstanceOf(DeliveryRejected)
  expect(calls.filter((c) => c.op === 'send')).toHaveLength(1)
  transport.close()
})

it('restricts storage requests, refuses unrelated headers and checks original byte counts', async () => {
  const get = vi.fn(async () => new Response('abc'))
  const store = mediaStore(origin, new AbortController().signal, get)
  const attachment = { kind: 'file' as const, name: 'note.txt', size: 3 }
  const url = 'https://bucket.oss-cn-hangzhou.aliyuncs.com/file'
  for (const read_url of [
    'https://elsewhere.invalid/',
    'http://127.0.0.1/file',
    url.replace('bucket', 'u:p@bucket')
  ]) {
    await expect(store.get(read_url, attachment)).rejects.toThrow()
  }
  await expect(
    store.put({ upload_url: url, upload_headers: { Authorization: 'wrong' } }, Buffer.from('abc'))
  ).rejects.toThrow()
  expect(get).not.toHaveBeenCalled()
  const wrong = { ...attachment, size: 2 }
  await expect(store.get(url, wrong)).rejects.toThrow()
  expect(await store.get(url, attachment)).toEqual(Buffer.from('abc'))
  expect(get).toHaveBeenCalledWith(url, expect.objectContaining({ credentials: 'omit', redirect: 'error' }))
})

it('does not acknowledge a local processing error and stops a late poll on logout', async () => {
  let resolve!: (value: object) => void
  const later = new Promise<object>((done) => {
    resolve = done
  })
  let attempts = 0
  const { calls, hooks, transport } = setup(
    (op) => {
      if (op === 'poll') return ++attempts === 1 ? { messages: [event], more: false } : later
      return {}
    },
    vi.fn(async () => {
      throw Error('busy')
    })
  )
  await vi.advanceTimersByTimeAsync(3000)
  transport.close()
  resolve({ messages: [event], more: false })
  await vi.advanceTimersByTimeAsync(10000)
  expect(hooks.receive).toHaveBeenCalledOnce()
  expect(calls.filter((c) => c.op === 'ack')).toHaveLength(0)
  expect(attempts).toBe(2)
})

// Use the actual Node-API library. The native SDK, not a mock transport,
// must reject a malformed frame before it reaches the network adapter.
it('shares create/send/listener semantics and separates relay success from a business receipt', async () => {
  const im = grant()
  const events = vi.fn(),
    removed = vi.fn(),
    deliveries: unknown[] = []
  const client = new MaiIMClient(
    origin,
    'pc',
    im,
    {
      online: vi.fn(),
      expired: vi.fn(),
      roster: vi.fn(),
      profile: vi.fn()
    },
    async (url, init) => {
      const body = JSON.parse(String(init.body))
      if (url.endsWith('/poll')) return Response.json({ messages: [event], more: false })
      if (url.endsWith('/roster')) return Response.json({ ...im, devices: [] })
      if (url.endsWith('/send')) deliveries.push(body)
      return Response.json({ ok: true, id: 'relay-only' })
    }
  )
  client.on('messageReceived', removed)
  client.off('messageReceived', removed)
  client.on('messageReceived', events)
  client.start()
  client.start()
  await vi.advanceTimersByTimeAsync(1)
  expect(events).toHaveBeenCalledOnce()
  expect(events.mock.calls[0][0]).toMatchObject({
    name: 'messageReceived',
    data: [
      {
        ID: event.frame.id,
        from: 'phone',
        to: 'me',
        conversationType: 'C2C',
        flow: 'in',
        message: JSON.parse(JSON.stringify(event))
      }
    ]
  })
  expect(JSON.parse(events.mock.calls[0][0].data[0].payload.data)).toEqual(event.frame)
  expect(removed).not.toHaveBeenCalled()
  const response = frame(here, phone, 'result', 'answer', event.frame.id)
  const create = (data: string) =>
    client.createCustomMessage({ to: 'phone', conversationType: 'C2C', payload: { data } })
  expect(() => create(JSON.stringify({ ...response, v: 0 }))).toThrow()
  expect(deliveries).toHaveLength(0)
  const message = create(encode(response))
  expect(await client.sendMessage(message)).toEqual({ code: 0, data: { message, id: 'relay-only' } })
  expect(deliveries).toEqual([{ frame: { ...response, conversation:{
    ns:'mai.conversation',v:1,kind:'result',state:'completed',sessionId:here.session,
    turnId:event.frame.id,id:response.id
  } } }])
  client.destroy()
  client.destroy()
  await expect(client.sendMessage(message)).rejects.toThrow()
})

// A failed callback must not roll back successful deliveries or take the
// connection offline. The SDK still owns page selection and redelivery.
it('acks independent deliveries while another item is pending and retries only the failed item', async () => {
  const second = {
    id: 'second',
    sender: 'phone',
    frame: frame(phone, { device: 'pc', session: 'other' }, 'input', 'next')
  }
  let reject!: (error: Error) => void
  const slow = new Promise<void>((_, fail) => {
    reject = fail
  })
  let batch = 0
  const receive = vi.fn().mockImplementationOnce(() => slow)
  const { transport, calls, hooks } = setup((op) => {
    if (op === 'poll') return { messages: ++batch === 1 ? [event, second] : [event], more: false }
    return { ok: true }
  }, receive)
  const acked = () => calls.filter((c) => c.op === 'ack').flatMap((c) => c.body.ids)
  await vi.advanceTimersByTimeAsync(10)
  expect(acked()).toEqual(['second'])
  reject(Error('temporarily unavailable'))
  await vi.advanceTimersByTimeAsync(10)
  expect(acked()).toEqual(['second'])
  expect(hooks.online.mock.calls).toEqual([[true]])
  expect(calls.some((c) => c.op === 'defer')).toBe(false)
  await vi.advanceTimersByTimeAsync(2000)
  expect(acked()).toEqual(['second', 'delivery'])
  expect(receive).toHaveBeenCalledTimes(3)
  transport.close()
})

it('keeps v2 pagination in the SDK and reaches item 33 when the entire first page is deferred', async () => {
  const blocked = Array.from({ length: 32 }, (_, index) => ({
    id: 'delivery-' + index,
    sender: 'phone',
    frame: frame(phone, here, 'input', 'later')
  }))
  const independent = {
    id: 'independent',
    sender: 'phone',
    frame: frame(phone, { device: 'pc', session: 'other' }, 'input', 'now')
  }
  let polls = 0
  const receive = vi.fn(async (_from: string, wire: string) => {
    if (JSON.parse(wire).text === 'later') throw Error('temporary failure')
  })
  const { transport, calls, hooks } = setup((op) => {
    if (op === 'roster') return { delivery_version: 2 }
    if (op === 'poll')
      return ++polls === 1
        ? { delivery_version: 2, messages: blocked, next_cursor: 'resume-here', more: true }
        : { delivery_version: 2, messages: [independent], more: false }
    return { ok: true }
  }, receive)
  await vi.advanceTimersByTimeAsync(10)
  transport.close()
  expect(calls.filter((c) => c.op === 'poll').map((c) => c.body)).toEqual([{}, { after: 'resume-here' }])
  const deferred = calls.filter((c) => c.op === 'defer')
  expect(deferred.flatMap((c) => c.body.ids)).toEqual(blocked.map((item) => item.id))
  expect(deferred.every((c) => c.body.delay_ms === 3000)).toBe(true)
  expect(calls.filter((c) => c.op === 'ack').flatMap((c) => c.body.ids)).toEqual([independent.id])
  expect(hooks.online.mock.calls).toEqual([[true]])
})

it('keeps successful acknowledgements when one defer request fails', async () => {
  const sibling = { id: 'other', sender: 'phone', frame: frame(phone, here, 'input', 'ok') }
  const { transport, calls, hooks } = setup(
    (op) => {
      if (op === 'roster') return { delivery_version: 2 }
      if (op === 'poll') return { delivery_version: 2, messages: [event, sibling], more: false }
      if (op === 'defer') return new Response(null, { status: 503 })
      return { ok: true }
    },
    vi.fn().mockRejectedValueOnce(Error('unavailable'))
  )
  await vi.advanceTimersByTimeAsync(10)
  transport.close()
  expect(hooks.online.mock.calls).toEqual([[true]])
  expect(calls.filter((c) => c.op === 'defer').map((c) => c.body.ids)).toEqual([[event.id]])
  expect(calls.filter((c) => c.op === 'ack').map((c) => c.body.ids)).toEqual([[sibling.id]])
})

// Exercise the real SDK 1.1 C ABI. Identical local session IDs on two
// installations must stay distinct, and a stale epoch must fail before I/O.
it('uses the SDK sessionRoute to bind peer text to an installation and grant', async () => {
  const im = { ...grant(), peers: { mac: 'mac-im', win: 'win-im' }, grants: { mac: 'mac-v1', win: 'win-v1' } }
  const sent: any[] = []
  const client = new MaiIMClient(
    origin,
    'pc',
    im,
    {
      online: vi.fn(),
      expired: vi.fn(),
      profile: vi.fn(),
      roster: vi.fn()
    },
    async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init.body)) })
      return Response.json({ ok: true, id: 'delivery' })
    }
  )
  try {
    const create = (device: string, epoch: string) =>
      client.createTextMessage({
        ID: 'stable-id',
        sessionRoute: { source_session: 'source', to: { device, session: '42', epoch } },
        payload: { text: 'hello' }
      })
    expect(() => create('win', 'mac-v1')).toThrow()
    expect(() => create('mac', 'expired')).toThrow()
    expect(sent).toHaveLength(0)
    const message = create('win', 'win-v1')
    expect(message.to).toBe('win-im')
    await client.sendMessage(message)
    expect(sent).toEqual([
      {
        url: origin + '/v1/auth/studio/maiim/send',
        body: {
          target_grant: 'win-v1',
          frame: {
            ns: 'maistudio.session',
            v: 1,
            id: 'stable-id',
            kind: 'input',
            conversation: {
              ns:'mai.conversation', v:1, kind:'input', id:'stable-id', turnId:'stable-id', sessionId:'42'
            },
            text: 'hello',
            from: { device: 'pc', session: 'source' },
            to: { device: 'win', session: '42' }
          }
        }
      }
    ])
  } finally {
    client.destroy()
  }
})

it('recovers a previously accepted attachment receipt without another PUT or send', async () => {
  const im = { ...grant(), grant_id: 'pc-v1', grants: {} }
  const requests: string[] = []
  const client = new MaiIMClient(
    origin,
    'pc',
    im,
    {
      online: vi.fn(),
      expired: vi.fn(),
      profile: vi.fn(),
      roster: vi.fn()
    },
    async (url, init) => {
      requests.push(url)
      const body = JSON.parse(String(init.body))
      expect(body.frame.id).toBe('stable-file')
      expect(body.attachment).toEqual({ kind: 'file', name: 'report.txt', size: 3 })
      return Response.json({ ok: true, accepted_id: 'original-receipt' })
    }
  )
  try {
    const file = {
      frame: { ...frame(here, phone, 'result', 'report'), kind: 'attachment' as const, id: 'stable-file' },
      attachment: { kind: 'file' as const, name: 'report.txt', size: 3 },
      data: Buffer.from('abc')
    }
    const item = client.createFileMessage({ to: im.human, conversationType: 'C2C', payload: { file } })
    expect((await client.sendMessage(item)).data.id).toBe('original-receipt')
    expect(requests).toEqual([origin + '/v1/auth/studio/maiim/upload'])
  } finally {
    client.destroy()
  }
})

it('keeps progress available when only the delivery acknowledgement fails', async () => {
  const { transport, hooks, calls } = setup((op) => {
    if (op === 'poll') return { messages: [event], more: false }
    if (op === 'ack') return new Response(null, { status: 503 })
    return { ok: true }
  })
  await vi.advanceTimersByTimeAsync(20)
  expect(calls.some((c) => c.op === 'ack')).toBe(true)
  expect(hooks.online.mock.calls).toEqual([[true]])
  transport.close()
})

it('receives next-page text while a prior attachment is stalled without ACKing or starting it twice', async () => {
  const file = {
    ...event, frame: frame(phone, here, 'input', ''),
    attachment: { kind: 'file', name: 'slow.txt', size: 3 }, file_id: 'file-id'
  }
  const text = {
    id: 'new-text', sender: 'phone', frame: frame(phone, { device: 'pc', session: 'other' }, 'input', 'now')
  }
  let release!: () => void
  let polls = 0
  const slow = new Promise<void>(resolve => { release = resolve })
  const { transport, calls, hooks } = setup(op => {
    if (op === 'roster') return { delivery_version: 2 }
    if (op === 'poll') return { delivery_version: 2, messages: ++polls === 1 ? [file] : [file, text], more: false }
    return { ok: true }
  }, vi.fn().mockImplementationOnce(() => slow))
  try {
    await vi.advanceTimersByTimeAsync(2100)
    expect(hooks.receive).toHaveBeenCalledTimes(2)
    const acks = () => calls.filter(c => c.op === 'ack').flatMap(c => c.body.ids)
    expect(acks()).toEqual(['new-text'])
    release()
    await vi.advanceTimersByTimeAsync(10)
    expect(acks()).toEqual(['new-text', file.id])
  } finally { release(); transport.close() }
})

it('backs off repeated failed attachment reads without acknowledging them', async () => {
  const file = {
    ...event, frame: frame(phone, here, 'input', ''),
    attachment: { kind: 'file', name: 'retry.txt', size: 3 }, file_id: 'file-id'
  }
  let polls = 0
  const { transport, calls } = setup(op => {
    if (op === 'roster') return { delivery_version: 2 }
    if (op === 'poll') return { delivery_version: 2, messages: ++polls <= 7 ? [file] : [], more: false }
    return { ok: true }
  }, vi.fn().mockRejectedValue(Error('storage unavailable')))
  try {
    await vi.advanceTimersByTimeAsync(13000)
    expect(calls.filter(c => c.op === 'defer').map(c => c.body.delay_ms)).toEqual(
      [3000, 6000, 12000, 24000, 48000, 60000, 60000]
    )
    expect(calls.some(c => c.op === 'ack')).toBe(false)
  } finally { transport.close() }
})

it('enforces per-object limits on Studio descriptors and the linked native SDK', async () => {
  const { validMedia } = await import('../../../electron/remote-im/attachment')
  const files = [
    { name: 'a.png', kind: 'image', size: 28 * 1024 * 1024 },
    { name: 'studio-voice-2s.m4a', kind: 'file', size: 28 * 1024 * 1024 },
    { name: 'movie.mp4', kind: 'file', size: 100 * 1024 * 1024 },
    { name: 'doc.pdf', kind: 'file', size: 100 * 1024 * 1024 }
  ]
  const poll = files.flatMap((attachment, index) => [0,1].map(extra => ({
    id: 'receipt-' + index + '-' + extra, sender: 'phone', file_id: 'file-' + index + '-' + extra,
    frame: frame(phone, here, 'input', ''), attachment: { ...attachment, size: attachment.size + extra }
  })))
  for (const file of files) {
    expect(validMedia(file)).toBe(true)
    expect(validMedia({ ...file, size: file.size + 1 })).toBe(false)
  }
  // The SDK rejects a malformed page atomically, so send the positive
  // descriptors together and each one-byte-over case on its own page.
  const pages = [poll.filter((_, i) => i % 2 === 0), ...poll.filter((_, i) => i % 2 === 1).map(row => [row])]
  for (const messages of pages) {
    const { transport, hooks } = setup(op => op === 'poll' ? { messages, more: false } : {})
    try {
      await vi.advanceTimersByTimeAsync(10)
      expect(hooks.receive).toHaveBeenCalledTimes(messages.length === 4 ? 4 : 0)
    } finally { transport.close() }
  }
})

it('delivers a decision as a native control without reinterpreting it as input',async () => {
  const control = { ...frame(phone,here,'approval_decision','deny','original'),
    approvalId:'f0000000-0000-4000-8000-000000000001' }
  const {hooks,transport,calls} = setup(op=>op==='poll'?{messages:[{...event,frame:control}],more:false}:{})
  try {
    await vi.advanceTimersByTimeAsync(10)
    expect(JSON.parse(hooks.receive.mock.calls[0][1])).toEqual(control)
    expect(calls.some(c=>c.op==='ack' && c.body.ids.includes('delivery'))).toBe(true)
  } finally { transport.close() }
})
