// Test-only C2C double in the disposable Electron process. The application
// itself has no switch to inject a fake SDK or accept local mock credentials.
const assert = require('node:assert/strict')
const { writeFileSync, symlinkSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

function prepare(auth, root) {
  const [serve] = auth.listeners('request')
  auth.removeListener('request', serve)
  auth.on('request', (req, res) => {
    // The local service supplies a fixture grant. Simulate the wire format
    // expected by the isolated C2C test double using synthetic fields only.
    if (req.url === '/v1/auth/studio/claim') {
      const end = res.end
      res.end = function (body, ...args) {
        const data = JSON.parse(body.toString())
        if (data.im) {
          assert.equal(data.im.mock, true)
          assert.equal(data.im.transport, undefined)
          delete data.im.mock
          data.im.sig = 'isolated-test-only'
          const fixture = JSON.stringify(data)
          if (!res.headersSent) res.setHeader('Content-length', Buffer.byteLength(fixture))
          return end.call(this, fixture, ...args)
        }
        return end.call(this, body, ...args)
      }
    }
    serve.call(auth, req, res)
  })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ main: 'main.cjs', name: 'maistudio' }))
  symlinkSync(resolve('bin'), join(root, 'bin'))
  writeFileSync(
    join(root, 'main.cjs'),
    `
    const sdkPath=${JSON.stringify(require.resolve('@tencentcloud/lite-chat'))}
    require.cache[sdkPath]={exports:new Proxy({}, {get:(_,key)=>globalThis.fixture.sdk[key]})}
    globalThis.fetch=async url=>new Response(await globalThis.fixture.download(String(url)))
    import(${JSON.stringify(pathToFileURL(resolve('out/main/main.js')).href)})
  `
  )
}

async function install(app) {
  await app.evaluate(() => {
    const fixture = (globalThis.fixture = {})
    const events = new Map(),
      sent = []
    fixture.download = async (url) => {
      if (url === 'https://fixture.myqcloud.com/photo') return Buffer.from(globalThis.samplePng, 'base64')
      if (url === 'https://fixture.myqcloud.com/file') return Buffer.from(globalThis.samplePng, 'base64')
      throw Error('unexpected download')
    }
    const chat = {
      on: (name, fn) => events.set(name, fn),
      login: async ({ userID, userSig }) => {
        if (userSig !== 'isolated-test-only') throw Error('invalid fixture')
        globalThis.mockIm = { userID, sent, receive: (msg) => events.get('in')({ data: [msg] }) }
        events.get('ready')()
      },
      createCustomMessage: (s) => s,
      createFileMessage: (s) => s,
      sendMessage: async (msg, options) => {
        if (msg.payload.file) {
          const data = Buffer.from(await msg.payload.file.arrayBuffer()).toString('base64')
          globalThis.upload = { to: msg.to, metadata: msg.cloudCustomData, data }
        } else sent.push({ ...msg, options })
      },
      getUserProfile: async () => ({ data: [] }),
      destroy: async () => events.clear()
    }
    fixture.sdk = {
      create: () => chat,
      TYPES: { MSG_FILE: 'TIMFileElem', MSG_CUSTOM: 'TIMCustomElem', CONV_C2C: 'C2C' },
      EVENT: {
        SDK_READY: 'ready',
        SDK_NOT_READY: 'lost',
        KICKED_OUT: 'kick',
        FRIEND_LIST_UPDATED: 'friends',
        MESSAGE_RECEIVED: 'in'
      }
    }
  })
}

function phone(app, owner, account, codec) {
  const device = account.device_id
  const send = async (wire, from = owner.human) => {
    await app.evaluate((_, msg) => globalThis.mockIm.receive(msg), {
      type: 'TIMCustomElem',
      conversationType: 'C2C',
      flow: 'in',
      from,
      to: account.im_user_id,
      payload: { data: wire }
    })
  }
  async function drain(outgoing) {
    const batch = await app.evaluate(() => globalThis.mockIm.sent.splice(0))
    for (const msg of batch) {
      assert.equal(msg.to, owner.human)
      assert.equal(msg.options.messageControlInfo.excludedFromLastMessage, true)
      assert.equal(msg.options.messageControlInfo.excludedFromUnreadCount, true)
      assert.equal(msg.conversationType, 'C2C')
      const packet = JSON.parse(codec(['decode'], msg.payload.data))
      assert.equal(packet.from.device, device)
      outgoing.push(packet)
    }
  }
  async function file(sample, packet, attachment) {
    await app.evaluate((_, bytes) => {
      globalThis.samplePng = bytes
    }, sample.toString('base64'))
    const url = 'https://fixture.myqcloud.com/' + (attachment.kind === 'image' ? 'photo' : 'file')
    const { name, size } = attachment
    const cloudCustomData = JSON.stringify({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'human',
      studio: packet,
      attachment
    })
    const msg = {
      cloudCustomData,
      type: 'TIMFileElem',
      conversationType: 'C2C',
      flow: 'in',
      from: owner.human,
      to: account.im_user_id,
      payload: { fileUrl: url, fileName: name, fileSize: size }
    }
    await app.evaluate((_, file) => {
      globalThis.mockIm.receive(file)
      globalThis.mockIm.receive(file)
    }, msg)
  }
  return { send, drain, file, original: () => app.evaluate(() => globalThis.upload) }
}
module.exports = { prepare, install, phone }
