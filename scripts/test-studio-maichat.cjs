// macOS cross-repository check: actual auth service routes, QR pixels, iOS
// frame codec, Electron, SQLite and the bundled Codex. Only the phone account,
// Tencent delivery and model are isolated fixtures. No real identities or IM.
const { _electron: electron } = require('playwright-core')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = require('node:fs')
const { rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { createServer } = require('node:http')
const { once } = require('node:events')
const repo = resolve(process.env.MAICHAT_REPO || '../MaiChat')
const { localStudio } = require(join(repo, 'services/auth/studio-local.js'))
const root = mkdtempSync(join(tmpdir(), 'studio-phone-'))
const swift = join(root, 'phone')
const codec = (args, input = '') => execFileSync(swift, args, { input, encoding: 'utf8' })
const auth = localStudio()
const text = '来自手机的中文消息\n第二行 👋'
const answer = '已收到两行消息。\n处理完成 ✅'
let app,
  page,
  calls = 0
const model = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
    .input.filter((x) => x.role === 'user')
    .at(-1)
  assert(input.content.some((x) => x.text?.includes(text)))
  if (calls === 1) assert(input.content.some((x) => x.type === 'input_image'))
  if (calls === 2) assert(input.content.some((x) => x.text?.includes('笔记.md')))
  calls++
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const emit = (type, data) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  const id = 'resp_1',
    item = { id: 'msg_1', role: 'assistant', type: 'message', content: [] }
  emit('response.created', { response: { id } })
  emit('response.output_item.added', { output_index: 0, item })
  emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: answer })
  emit('response.output_item.done', {
    output_index: 0,
    item: { ...item, content: [{ type: 'output_text', text: answer }] }
  })
  emit('response.completed', {
    response: { id, status: 'completed', usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 } }
  })
  res.end()
})
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
async function test() {
  execFileSync('swiftc', [
    join(repo, 'MaiChat/ios/MaiChat/MaiChat/IM/StudioSessionFrame.swift'),
    join(__dirname, 'studio-phone-check.swift'),
    '-o',
    swift
  ])
  const origin = await listen(auth),
    provider = await listen(model)
  const project = join(root, 'demo')
  mkdirSync(project)
  const login = await fetch(origin + '/__test/phone', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  })
  const phone = await login.json()
  assert(phone.mock && phone.access_token)
  async function api(path, body) {
    const res = await fetch(origin + '/v1/auth/studio/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + phone.access_token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error'
    })
    assert.equal(res.status, 200, path)
    return res.json()
  }
  const devices = () => api('devices')
  const owner = await devices()
  assert(owner.mock && owner.human && owner.owner_id)
  app = await electron.launch({
    executablePath: require('electron'),
    args: [process.cwd()],
    env: {
      PATH: process.env.PATH,
      USER: process.env.USER,
      HOME: root,
      TMPDIR: root,
      LANG: 'zh_CN.UTF-8',
      MAISTUDIO_TEST_DIR: root,
      MAISTUDIO_AUTH_ORIGIN: origin,
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: 'localhost,127.0.0.1'
    }
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  // Inject an in-process SDK only in this temporary dev profile. All traffic
  // below goes through the real C2C filters, sender checks and mailbox.
  await app.evaluate(({ app, BrowserWindow, dialog }, project) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] })
    app.on('studio-test-chat', (fixture) => {
      const events = new Map(),
        sent = []
      fixture.download = async (url) => {
        if (url === 'fixture:photo') return Buffer.from(globalThis.samplePng, 'base64')
        if (url === 'fixture:file') return Buffer.from('备注')
        throw Error('unexpected download')
      }
      const chat = {
        on: (name, fn) => events.set(name, fn),
        login: async ({ userID }) => {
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
  }, project)
  const device = readFileSync(join(root, 'installation'), 'utf8')
  const profile = createHash('sha256')
    .update(JSON.stringify(['cloud', owner.owner_id, device]))
    .digest('hex')
  const home = join(root, 'profiles', profile, 'codex')
  mkdirSync(home, { recursive: true })
  const config =
    'model="gpt-5.4"\nmodel_provider="loop"\n[features]\nplugins=false\n' +
    '[model_providers.loop]\nname="local"\nwire_api="responses"\nbase_url="' +
    provider +
    '/v1"\n'
  writeFileSync(join(home, 'config.toml'), config)
  async function decide(path) {
    const qr = page.getByAltText('MaiChat 登录二维码')
    const png = await qr.getAttribute('src')
    const id = codec(['scan'], Buffer.from(png.split(',')[1], 'base64'))
    const info = await api('request/' + id)
    assert.equal(info.app_id, 'maistudio')
    assert.equal(info.device_id, device)
    assert.equal(await page.getByLabel('核对码').innerText(), info.display_code)
    await api(path, { request_id: id, display_code: info.display_code })
  }
  await decide('deny')
  await page.getByText('已取消登录', { exact: true }).waitFor()
  assert.equal((await devices()).devices.length, 0)
  await page.getByText('刷新二维码', { exact: true }).click()
  await decide('approve')
  await page.locator('.account-avatar i.online').waitFor({ timeout: 60000 })
  const roster = await devices()
  assert.equal(roster.devices.length, 1)
  const account = roster.devices[0]
  assert.equal(account.device_id, device)
  assert.equal(account.im_user_id, await app.evaluate(() => globalThis.mockIm.userID))
  console.log('QR decode, denial, rescan, owner approval and device enrollment passed')
  const open = async (name) => {
    if (await page.locator('.session').count()) await page.getByTitle('在此项目新建会话').first().click()
    else {
      await page.locator('.board').getByText('新建会话').click()
      await page.getByText('选择文件夹').click()
    }
    await page.locator('dialog input').fill(name)
    await page.locator('dialog .primary').click()
    await page.locator('.session.selected').filter({ hasText: name }).waitFor()
  }
  await open('收件测试')
  await open('前台会话')
  const receive = (wire, from = owner.human) =>
    app.evaluate((_, msg) => globalThis.mockIm.receive(msg), {
      type: 'TIMCustomElem',
      conversationType: 'C2C',
      flow: 'in',
      from,
      to: account.im_user_id,
      payload: { data: wire }
    })
  const outgoing = []
  async function until(kind, replyTo) {
    const deadline = Date.now() + 65000
    while (Date.now() < deadline) {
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
      const hit = outgoing.find((p) => p.kind === kind && p.replyTo === replyTo)
      if (hit) return hit
      await page.waitForTimeout(120)
    }
    throw Error('Timed out waiting for ' + kind)
  }
  // Device discovery can precede Codex login. A fresh catalog hint signals readiness.
  await until('changed', undefined)
  const list = codec(['list', device])
  await receive(list)
  const listId = JSON.parse(list).id
  await until('end', listId)
  const sessions = outgoing.filter((p) => p.kind === 'session' && p.replyTo === listId)
  assert.equal(sessions.length, 2)
  const target = sessions.find((p) => p.text === '收件测试').from.session
  const wire = codec(['input', device, target], text),
    request = JSON.parse(wire)
  await receive(codec(['input', device, target], text), 'unrelated-test-sender')
  await receive(wire)
  await receive(wire)
  for (const kind of ['receipt', 'progress', 'result']) {
    const packet = await until(kind, request.id)
    assert.equal(packet.from.session, target)
    if (kind === 'result') assert.equal(packet.text, answer)
    if (kind === 'progress') assert.equal(JSON.parse(packet.text).state, 'running')
  }
  assert.equal(calls, 1)
  assert.equal(await page.locator('article .bubble').count(), 0)
  await page.locator('.projects .session').filter({ hasText: '收件测试' }).click()
  assert.equal(await page.locator('article .bubble').innerText(), text)
  assert.equal(await page.locator('article .prose').count(), 1)
  const bad = codec(['input', device, 'absent-session'], text)
  await receive(bad)
  await until('error', JSON.parse(bad).id)
  assert.equal(calls, 1)
  // Re-delivery after completion must resend the stored result without
  // starting a second local turn, even after another session became active.
  const previous = outgoing.find((p) => p.kind === 'result' && p.replyTo === request.id)
  outgoing.length = 0
  await receive(wire)
  const repeated = await until('result', request.id)
  assert.deepEqual(repeated, previous)
  assert.equal(calls, 1)
  const sample = execFileSync('qrencode', ['-o', '-', 'sample image'])
  const image = join(project, '示例.png')
  writeFileSync(image, sample)
  await app.evaluate(
    ({ dialog }, { bytes, image }) => {
      globalThis.samplePng = bytes
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [image] })
    },
    { bytes: sample.toString('base64'), image }
  )
  for (const [kind, name, size, url] of [
    ['image', '图片.png', sample.length, 'fixture:photo'],
    ['file', '笔记.md', 6, 'fixture:file']
  ]) {
    const cloudCustomData = codec(['file', device, target, kind, name, String(size)], text)
    const packet = JSON.parse(cloudCustomData).studio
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
    await until('result', packet.id)
  }
  assert.equal(calls, 3)
  await page.locator('article .sent-media img').waitFor()
  const cached = await page.locator('article .sent-media .media-file').getAttribute('title')
  assert.equal(readFileSync(cached, 'utf8'), '备注')
  await page.getByTitle('添加', { exact: true }).click()
  await page.getByText('发送文件或图片到手机', { exact: true }).click()
  await page.getByText('已发送', { exact: true }).first().waitFor({ timeout: 5000 })
  const upload = await app.evaluate(() => globalThis.upload)
  assert.equal(upload.to, owner.human)
  assert.equal(upload.data, sample.toString('base64'))
  const checked = JSON.parse(codec(['decode-file'], upload.metadata))
  assert.equal(checked.studio.from.session, target)
  assert.deepEqual(checked.attachment, { kind: 'image', name: '示例.png', size: sample.length })
  console.log('Swift ↔ Electron image, document, session isolation and byte-preserving share passed')
  console.log('Swift list, input, receipt, progress, result, UTF-8, routing and duplicate delivery passed')
}
test()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    if (app) await app.close().catch(() => {})
    for (const server of [auth, model]) {
      server.closeAllConnections()
      server.close()
    }
    // The child process may still be draining writes under the temporary
    // HOME after Electron exits. Retry ENOTEMPTY only for this run's directory.
    await new Promise((resolve) => setTimeout(resolve, 2000))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  })
