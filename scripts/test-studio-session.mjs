// Run with system Node (MaiChat's SQLite ABI) and the production Node-API
// addon. Only ephemeral loopback accounts, certificates and model-free input.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { rootCertificates } from 'node:tls'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { buildSync } from 'esbuild'

const project = resolve(process.env.MAICHAT_REPO || '../MaiChat')
const { localStudio } = createRequire(import.meta.url)(join(project, 'services/auth/studio-local.js'))
const directory = mkdtempSync(join(tmpdir(), 'studio-session-'))
const executable = process.env.MAIIM_TEST_GATEWAY
const mode = process.argv[2] || 'quic'
const auth = localStudio()
let live, channel
const summary = () => live?.events.map(e => e.transport + '/' + e.op)
async function until(fn) {
  for (let i = 0; i < 600; i++) {
    if (fn()) return
    await pause(50)
  }
  throw Error('Timed out waiting for local Studio events: ' + summary())
}

try {
  const outfile = join(directory, 'client.mjs')
  buildSync({ entryPoints: ['electron/studio/maiim.ts'], platform: 'node', bundle: true, format: 'esm', outfile })
  const { connectMaiIm } = await import(pathToFileURL(outfile).href)
  auth.listen(0, '127.0.0.1')
  await once(auth, 'listening')
  const origin = 'http://127.0.0.1:' + auth.address().port
  live = await auth.startStudioTransport({ mode: mode === 'proxy' ? (executable ? 'quic' : 'wss') : mode, executable })
  process.env.MAISTUDIO_SESSION_URL = live.url
  // Include both the release trust store and the temporary loopback issuer.
  process.env.MAISTUDIO_SESSION_CA_PEM = [rootCertificates[0], live.caPem].join('\n')
  if (mode === 'proxy') process.env.MAISTUDIO_SESSION_PROXY = live.proxyUrl
  else delete process.env.MAISTUDIO_SESSION_PROXY
  async function api(path, body, token) {
    const route = path.startsWith('/') ? path : '/v1/auth/studio/' + path
    const res = await fetch(origin + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    assert.equal(res.status, 200, path)
    return res.json()
  }
  const phone = (await api('/__test/phone', {})).access_token
  async function pair(device) {
    const proof = randomBytes(32)
    const base = { app_id: 'maistudio', device_id: device }
    const { request_id, display_code } = await api('request', {
      ...base, platform: process.platform === 'win32' ? 'windows' : 'mac', device_name: 'Test',
      maiim_version: 1, keep_login: true, code_challenge: createHash('sha256').update(proof).digest('base64url')
    })
    await api('request/' + request_id, undefined, phone)
    await api('approve', { request_id, display_code, maiim_version: 1 }, phone)
    return api('claim', { ...base, request_id, verifier: proof.toString('base64url') })
  }
  const device = 'fixture'
  const { im } = await pair(device)
  const input = id => ({
    ns: 'maistudio.session', v: 1, kind: 'input', id, text: 'test',
    from: { device: 'owner', session: 'inbox' }, to: { device, session: 'room' }
  })
  const deliver = id => api('maiim/send', { frame: input(id) }, phone)
  await deliver('offline')
  const events = [], received = [], unexpected = []
  const control = op => live.events.filter(e => e.op === 'studio.' + op).length
  let deferred = false
  const connect = () => connectMaiIm(origin, device, im, directory, {
    readCommand: target => target.turn === 'retry' && target.item === 'a'.repeat(64)
      ? { command: 'echo local', output: 'local', truncated: false } : undefined,
    profile() {}, online: ready => events.push(ready), expired: () => events.push('expired'),
    roster: peers => { im.peers = peers },
    receive: async (from, wire) => {
      assert.equal(from, im.human)
      const message = JSON.parse(wire)
      if (message.id === 'retry' && !deferred) {
        deferred = true
        throw Error('Simulated storage failure')
      }
      received.push(message.id)
    }
  }, async () => {
    unexpected.push('HTTP')
    throw Error('Unexpected workstation HTTP request')
  })
  // The real transport must reject an untrusted certificate before any
  // workstation operation. Do not treat handshake failure as logout.
  if (mode === 'wss') {
    const trusted = process.env.MAISTUDIO_SESSION_CA_PEM
    process.env.MAISTUDIO_SESSION_CA_PEM = rootCertificates[0]
    const invalid = connect()
    await pause(4500)
    invalid.close()
    assert.deepEqual(events, [])
    assert.deepEqual(live.events, [])
    process.env.MAISTUDIO_SESSION_CA_PEM = trusted
    console.log('PASS untrusted CA rejected, login retained')
  }
  channel = connect()
  await until(() => events.includes(true) && control('ack') === 1)
  assert.deepEqual(received, ['offline'])
  await pause(500)
  const idle = control('poll')
  await pause(2400)
  assert.equal(control('poll'), idle, 'idle connection polled')
  await deliver('online')
  await until(() => control('ack') === 2)
  const source = input('online')
  const reply = { ...source, id: 'answer', kind: 'result', replyTo: source.id, text: 'ok',
    from: source.to, to: source.from }
  const send = packet => channel.send(im.human, JSON.stringify(packet))
  await send(reply)
  await send(reply)
  await assert.rejects(send({ ...reply, text: 'conflict' }), /消息未获接收/)
  assert.equal((await api('maiim/poll', {}, phone)).messages.filter(x => x.frame.id === 'answer').length, 1)
  await deliver('retry')
  await until(() => control('defer') > 0)
  await until(() => control('ack') === 3)
  assert.deepEqual(received, ['offline', 'online', 'retry'])
  const q = { device, grant: im.grant_id, session: 'room', turn: 'retry', item: 'a'.repeat(64) }
  assert.equal((await api('maiim/detail', q, phone)).output, 'local')
  assert.equal(control('detail-reply'), 1)
  // Replace only our test connection, without a presence or an input.
  // The SDK must reconnect and pull the inbox and directory on its own.
  if (mode === 'wss') {
    const { WebSocket } = createRequire(join(project, 'services/auth/studio-local.js'))('ws')
    const roster = control('roster')
    const other = new WebSocket(live.url, { ca: live.caPem, headers: { Authorization: 'Bearer ' + im.token } })
    try {
      await once(other, 'open')
      await until(() => events.includes(false))
      await deliver('during-reconnect')
      await until(() => events.at(-1) === true && control('roster') > roster && control('ack') === 4)
      assert.equal(received.at(-1), 'during-reconnect')
      console.log('PASS disconnect, reconnect, roster and first drain')
    } finally { other.terminate() }
  }
  // A sibling arriving within the normal roster TTL must wake us immediately.
  const sibling = await pair('sibling')
  await until(() => im.peers.sibling === sibling.im.self)
  const binding = { app_id: sibling.app_id, device_id: sibling.device_id, owner_id: sibling.owner_id,
    grant_id: sibling.im.grant_id }
  await api('revoke', binding, phone)
  await until(() => !im.peers.sibling)
  assert(!events.includes('expired'))
  assert.equal(unexpected.length, 0)
  assert.deepEqual([...new Set(live.events.map(e => e.transport))], [mode === 'proxy' ? 'wss' : mode])
  console.log('PASS', mode, summary(), 'no HTTP control, idle timer, or duplicate result')
} finally {
  channel?.close()
  await live?.close()
  auth.close()
  rmSync(directory, { recursive: true, force: true })
}
