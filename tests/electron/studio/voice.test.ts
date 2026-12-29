import { expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pickLocal, audioInput } from '../../../electron/studio/attachments'
import { prepareExtras } from '../../../electron/studio/additions'
import { incomingMedia } from '../../../electron/studio/phoneFiles'
import { frame, phone, encode } from '../../../electron/studio/protocol'
import { StudioDatabase } from '../../../electron/studio/database'
import { Studio, initial } from '../../../electron/studio/studio'
import type { Json } from '../../../electron/studio/codex'

// The desktop and the two IM adapters must converge on exactly one input.
function silentWav() {
  const data = Buffer.alloc(44 + 16000 * 2)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(16000, 24)
  data.writeUInt32LE(32000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  return data
}
const voice = audioInput('录音.WAV', silentWav())
const model = {
  id: 'with-audio',
  label: 'Voice',
  isDefault: true,
  efforts: [],
  defaultEffort: '',
  audio: true
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

it('sends verified inline audio for picker and mobile files, rejecting mismatches and external URLs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-voice-'))
  try {
    const path = join(dir, voice.name)
    writeFileSync(path, silentWav())
    expect(await pickLocal([path])).toEqual([voice])
    const remote = incomingMedia(
      'wire',
      { kind: 'file', name: voice.name, size: silentWav().length },
      dir,
      async () => silentWav()
    )
    expect(await remote.load()).toEqual(voice)
    const { parts, attachments } = prepareExtras({ files: [voice] })
    expect(parts).toEqual([{ type: 'audio', url: voice.url }])
    expect(attachments).toEqual([{ kind: 'audio', size: voice.size, name: voice.name }])
    expect(() => audioInput('other.m4a', silentWav())).toThrow()
    expect(() => prepareExtras({ files: [{ ...voice, url: 'https://example.invalid/voice.wav' }] })).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['listen', ''])('reports unsupported or malformed audio once without a fallback for %j', async (text) => {
  const host = new Studio(
    {
      device: 'PC',
      owner: 'a',
      im: { transport: 'test', human: 'mobile', self: 'pc', peers: {}, expires: Date.now() + 60000 }
    },
    initial(),
    () => {},
    () => {}
  )
  const calls: string[] = []
  host.attach({
    close() {},
    async call(method) {
      calls.push(method)
      return { thread: { id: 'native' }, model: 'unsupported' }
    }
  })
  try {
    const id = host.create('/work', 'room')
    host.models = [{ ...model, audio: false }]
    await expect(host.input(host.thread(id), '', { files: [voice] })).rejects.toThrow('语音')
    for (const valid of [true, false]) {
      const p = frame(phone, host.box.addr(id), 'input', text)
      // encode() is the text-only carrier. An empty caption requires the separate file envelope.
      const wire = text ? encode(p) : JSON.stringify(p)
      let loads = 0
      const file = incomingMedia(
        wire,
        { kind: 'file', name: voice.name, size: voice.size! },
        '',
        async () => {
          loads++
          return valid ? silentWav() : Buffer.alloc(voice.size!)
        }
      )
      await host.box.receive('mobile', wire, file)
      await tick()
      await host.box.receive('mobile', wire, file)
      expect(loads).toBe(1)
      expect(Object.values(host.data.mail.seen).find((x) => x.replyTo === p.id)).toMatchObject({
        kind: 'error'
      })
    }
    expect(calls).not.toContain('turn/start')
  } finally {
    host.close()
  }
})

it('keeps recordings scoped to message and session through queue recovery and turn steering', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-audio-db-'))
  const db = new StudioDatabase(dir)
  const calls: Json[] = []
  function start() {
    const host = new Studio(
      { owner: 'a', device: 'pc' },
      db.load(),
      (state, writes) => db.save(state, writes),
      () => {}
    )
    host.attach(
      {
        close() {},
        async call(method, params) {
          if (method.startsWith('thread/')) return { thread: { id: 'native' }, model: model.id }
          calls.push(params)
          return { turn: { id: 'active' } }
        }
      },
      Promise.resolve().then(() => {
        host.models = [model]
      })
    )
    return host
  }
  let h = start()
  try {
    const id = h.create('/project', 'A')
    await h.input(h.thread(id), 'first')
    await tick()
    await h.input(h.thread(id), '', { files: [voice] })
    expect(calls[1].input).toEqual([{ type: 'audio', url: voice.url }])
    await h.input(h.thread(id), 'next', { plan: true, files: [voice] })
    const item = h.thread(id).items.at(-1)!
    expect(db.audio(id, item.id, 0) === voice.url).toBe(true)
    expect(() => db.audio('other', item.id, 0)).toThrow()
    expect(JSON.stringify(h.thread(id))).not.toContain('base64')
    h.close()
    h = start()
    await tick()
    expect(calls.at(-1)?.input).toEqual([
      { type: 'text', text: 'next' },
      { type: 'audio', url: voice.url }
    ])
  } finally {
    h.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// A queued phone recording must retain the original bytes across restart.
// Only a real transcription or caption may add a text part to the turn.
it.each(['', '转写的原文，不要改写。'])('restores phone audio and caption %j exactly once', async (text) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-phone-audio-'))
  const im = { transport: 'test', human: 'mobile', self: 'pc', peers: {}, expires: Date.now() + 60000 }
  const self = { device: 'pc', owner: 'a', im }
  const calls: Json[] = []
  const open = (db: StudioDatabase) =>
    new Studio(self, db.load(), (state, writes) => db.save(state, writes), () => {})
  let db = new StudioDatabase(dir)
  let host = open(db)
  try {
    const id = host.create(dir, 'phone')
    const packet = frame(phone, host.box.addr(id), 'input', text)
    const wire = JSON.stringify(packet)
    let loads = 0
    const file = incomingMedia(wire, { kind: 'file', name: voice.name, size: voice.size! }, dir, async () => {
      loads++
      return silentWav()
    })
    await host.box.receive('mobile', wire, file)
    host.close()
    db.close()
    db = new StudioDatabase(dir)
    host = open(db)
    await host.box.receive('mobile', wire, file)
    expect(loads).toBe(1)
    const items = host.thread(id).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ source: 'im', text, link: { packetId: packet.id } })
    expect(db.audio(id, items[0].id, 0)).toBe(voice.url)
    host.models = [model]
    host.attach({
      close() {},
      async call(method, params) {
        if (method.startsWith('thread/')) return { thread: { id: 'native' }, model: model.id }
        if (method === 'turn/start') calls.push(params)
        return { turn: { id: 'active' } }
      }
    })
    await tick()
    expect(calls).toHaveLength(1)
    expect(calls[0].input).toEqual([
      ...(text ? [{ type: 'text', text }] : []),
      { type: 'audio', url: voice.url }
    ])
  } finally {
    host.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// A phone recording received behind another peer's request must reach the
// current native turn once, even when IM retries the attachment delivery.
it('steers owner audio through a peer backlog and persists the joined job ID', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-peer-audio-'))
  const db = new StudioDatabase(dir)
  const im = { transport: 'test', human: 'mobile', self: 'pc', peers: {}, expires: Date.now() + 60000 }
  const h = new Studio({ device: 'pc', owner: 'a', im }, db.load(),
    (state, writes) => db.save(state, writes), () => {})
  const calls: Json[] = []
  try {
    const id = h.create(dir, 'target')
    const caller = h.thread(h.create(dir, 'caller'))
    const other = h.thread(h.create(dir, 'other'))
    h.models = [model]
    h.attach({
      close() {},
      async call(method, params) {
        if (method.startsWith('thread/')) return { thread: { id: 'native' }, model: model.id }
        if (method === 'turn/steer') calls.push(params)
        return { turn: { id: 'turn' } }
      }
    })
    await h.box.send(caller, h.box.addr(id), 'first')
    await h.box.send(other, h.box.addr(id), 'later')
    await h.input(h.thread(id), 'early')
    await tick()
    const wire = JSON.stringify(frame(phone, h.box.addr(id), 'input', ''))
    const meta = { kind: 'file' as const, name: voice.name, size: voice.size! }
    const file = incomingMedia(wire, meta, dir, async () => silentWav())
    await h.box.receive('mobile', wire, file)
    await h.box.receive('mobile', wire, file)
    await tick()
    expect(calls.map(p => p.expectedTurnId)).toEqual(['turn', 'turn'])
    expect(calls[1].input).toEqual([{ type: 'audio', url: voice.url }])
    expect(h.data.queues[id].map(j => j.text)).toEqual(['later'])
    const items = db.load().threads.find(t => t.id === id)!.items
    expect(items.filter(i => i.turnId === 'turn').map(i => i.jobId)).toEqual(Array(3).fill(h.data.active[id].id))
    expect(db.audio(id, items.at(-1)!.id, 0) === voice.url).toBe(true)
  } finally {
    h.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
