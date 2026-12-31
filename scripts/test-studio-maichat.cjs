// macOS cross-repository check: actual auth service routes, QR pixels, iOS
// frame codec, Electron, SQLite and the bundled Codex. Only the phone account,
// object storage and model are isolated fixtures. No real identities or IM.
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
let live
let desktopHttp = 0
const channel = process.argv.find(arg => arg.startsWith('--session='))?.split('=')[1]
const c2c = process.argv.includes('--tencent') ? require('./studio-c2c-fixture.cjs') : undefined
// Feed the bundled Codex a real usage-limit response via the local provider.
const usageLimit = process.argv.includes('--usage-limit')
const retryAt = new Date()
retryAt.setDate(retryAt.getDate() + 2)
retryAt.setHours(9, 1, 0, 0)
// Optional audio probe uses a generated silent AAC file and a virtual
// microphone. No system microphone, remote account or live model is needed.
const voice = process.argv.includes('--voice')
// Exercise the actual Swift envelope, not a synthetic caption injected by the test.
const bare = process.argv.includes('--captionless')
let clips = [],
  heard = []
const text = '来自手机的中文消息\n第二行 👋'
const answer = '已收到两行消息。\n处理完成 ✅'
let app,
  sibling,
  page,
  calls = 0
const model = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
    .input.filter((x) => x.role === 'user')
    .at(-1)
  if (voice && clips.length > heard.length) {
    const clip = input.content.find((x) => x.type === 'input_audio')
    heard.push(clip?.audio_url)
    console.log(
      'Model input',
      input.content.map((x) => x.type),
      clip?.audio_url?.slice(0, 20)
    )
  } else if (!bare || (calls !== 1 && calls !== 2)) {
    assert(input.content.some((x) => x.text?.includes(text)))
  }
  if (bare && (calls === 1 || calls === 2 || (voice && calls === 3))) {
    // A file is supplied as a local reference. Images and audio need no instruction.
    const lines = input.content.filter((x) => x.type === 'input_text').map((x) => x.text)
    if (calls === 2) {
      assert.equal(lines.length, 1)
      assert(lines[0].startsWith('@'))
      assert.equal(readFileSync(JSON.parse(lines[0].slice(1)), 'utf8'), '备注')
    } else assert.deepEqual(lines, [])
  }
  if (usageLimit) {
    calls++
    const resets_at = Math.floor(retryAt.getTime() / 1000)
    res.writeHead(429, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: { type: 'usage_limit_reached', plan_type: 'pro', resets_at } }))
  }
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
  if (channel) {
    assert(!c2c && ['quic', 'wss', 'proxy'].includes(channel))
    live = await auth.startStudioTransport({
      mode: channel === 'proxy' ? (process.env.MAIIM_TEST_GATEWAY ? 'quic' : 'wss') : channel,
      executable: process.env.MAIIM_TEST_GATEWAY
    })
    // Only the simulated phone may use HTTP for workstation operations.
    auth.on('request', req => {
      if (req.url.startsWith('/v1/auth/studio/maiim/') && !req.headers['x-test-phone']) desktopHttp++
    })
  }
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
      headers: {
        authorization: 'Bearer ' + phone.access_token,
        'content-type': 'application/json',
        'x-test-phone': '1'
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error'
    })
    assert.equal(res.status, 200, path)
    return res.json()
  }
  const devices = () => (c2c ? api('devices') : api('maiim/roster', {}))
  if (c2c) c2c.prepare(auth, root)
  const owner = await devices()
  assert(owner.mock && owner.human && owner.owner_id)
  const launch = (dir) =>
    electron.launch({
      executablePath: require('electron'),
      // Renewable logins use OS protection. Never access the developer's
      // real Keychain while driving simulated phone accounts on macOS.
      args: [...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), c2c ? root : process.cwd()],
      env: {
        PATH: process.env.PATH,
        USER: process.env.USER,
        HOME: dir,
        TMPDIR: dir,
        LANG: 'zh_CN.UTF-8',
        MAISTUDIO_TEST_DIR: dir,
        MAISTUDIO_IM_TRANSPORT: c2c ? 'tencent' : 'maiim',
        MAISTUDIO_AUTH_ORIGIN: origin,
        ...(live ? { MAISTUDIO_SESSION_URL: live.url, MAISTUDIO_SESSION_CA_PEM: live.caPem } : {}),
        ...(channel === 'proxy' ? { MAISTUDIO_SESSION_PROXY: live.proxyUrl } : {}),
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        NO_PROXY: 'localhost,127.0.0.1'
      }
    })
  app = await launch(root)
  app.process().once('exit', (code, signal) => console.log('Desktop exit', code, signal))
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await app.evaluate(({ BrowserWindow, dialog }, project) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] })
  }, project)
  if (c2c) await c2c.install(app)
  const device = readFileSync(join(root, 'installation'), 'utf8')
  const profile = createHash('sha256')
    .update(JSON.stringify(['cloud', owner.owner_id, device]))
    .digest('hex')
  const home = join(root, 'profiles', profile, 'codex')
  mkdirSync(home, { recursive: true })
  const modelId = voice ? 'gpt-6.3-astra' : 'gpt-5.4'
  const config =
    'model="' +
    modelId +
    '"\nmodel_provider="loop"\n[features]\nplugins=false\n' +
    '[model_providers.loop]\nname="local"\nwire_api="responses"\nbase_url="' +
    provider +
    '/v1"\n'
  writeFileSync(join(home, 'config.toml'), config)
  async function decide(path, window = page, installation = device, supported = true) {
    const qr = window.getByAltText('MaiChat 登录二维码')
    const png = await qr.getAttribute('src')
    const id = codec(['scan'], Buffer.from(png.split(',')[1], 'base64'))
    const info = await api('request/' + id)
    assert.equal(info.app_id, 'maistudio')
    assert.equal(info.device_id, installation)
    assert.equal(await window.getByLabel('核对码').innerText(), info.display_code)
    await api(path, {
      request_id: id,
      display_code: info.display_code,
      ...(supported && path === 'approve' ? { maiim_version: 1 } : {})
    })
  }
  await decide('deny')
  await page.getByText('已取消登录', { exact: true }).waitFor()
  assert.equal((await devices()).devices.length, 0)
  await page.getByText('刷新二维码', { exact: true }).click()
  if (!c2c) {
    // Simulate a phone that did not negotiate MaiIM. The service must not
    // register a device as a side effect of the incompatible approval.
    await decide('approve', page, device, false)
    await page.getByText('请更新 MaiChat 后重新扫码', { exact: false }).waitFor()
    assert.equal((await devices()).devices.length, 0)
    await page.getByText('重新连接', { exact: true }).click()
  }
  await decide('approve')
  await page.locator('.account-avatar i.online').waitFor({ timeout: 60000 })
  const roster = await devices()
  assert.equal(roster.devices.length, 1)
  const account = roster.devices[0]
  assert.equal(account.device_id, device)
  assert.equal(account.transport, c2c ? 'tencent' : 'maiim')
  const legacy = c2c?.phone(app, owner, account, codec)
  if (legacy) assert.equal(account.im_user_id, await app.evaluate(() => globalThis.mockIm.userID))
  console.log('QR decode, denial, rescan, owner approval and device enrollment passed')
  const open = async (name) => {
    if (await page.locator('.session').count()) await page.getByTitle('在此项目新建会话').first().click()
    else {
      await page.locator('.agent-hub').getByText('新建会话').click()
      await page.getByRole('button', { name: '选择文件夹' }).click()
    }
    await page.locator('dialog input').fill(name)
    await page.locator('dialog .primary').click()
    await page.locator('.session.selected').filter({ hasText: name }).waitFor()
  }
  await open('收件测试')
  await open('前台会话')
  const receive = legacy?.send ?? ((wire) => api('maiim/send', { frame: JSON.parse(wire) }))
  const outgoing = []
  let attachment
  async function fetchNative() {
    const { messages } = await api('maiim/poll', {})
    for (const m of messages) {
      assert.equal(m.sender, account.im_user_id)
      assert.equal(m.frame.from.device, device)
      if (m.attachment) {
        attachment = m
        outgoing.push(m.frame)
      } else outgoing.push(JSON.parse(codec(['decode'], JSON.stringify(m.frame))))
    }
    if (messages.length) await api('maiim/ack', { ids: messages.map((m) => m.id) })
  }
  async function until(kind, replyTo) {
    const deadline = Date.now() + 65000
    while (Date.now() < deadline) {
      if (legacy) await legacy.drain(outgoing)
      else await fetchNative()
      const hit = outgoing.find((p) => p.kind === kind && p.replyTo === replyTo)
      if (hit) return hit
      if (kind !== 'error' && outgoing.some((p) => p.kind === 'error' && p.replyTo === replyTo))
        throw Error('Desktop rejected the test request while awaiting ' + kind)
      await page.waitForTimeout(120)
    }
    throw Error('Timed out waiting for ' + kind)
  }
  // Device discovery can precede Codex login. A fresh catalog hint signals readiness.
  await until('changed', undefined)
  console.log('Received catalog hint')
  const list = codec(['list', device])
  await receive(list)
  const listId = JSON.parse(list).id
  await until('end', listId)
  const sessions = outgoing.filter((p) => p.kind === 'session' && p.replyTo === listId)
  assert.equal(sessions.length, 2)
  const target = sessions.find((p) => p.text === '收件测试').from.session
  const wire = codec(['input', device, target], text),
    request = JSON.parse(wire)
  // Exercise the same Swift input and decoded reply as the successful path.
  if (usageLimit) {
    await receive(wire)
    const result = await until('error', request.id)
    assert.equal(result.from.session, target)
    const date = `${retryAt.getFullYear()}年${retryAt.getMonth() + 1}月${retryAt.getDate()}日`
    assert.equal(result.text, `用量已达上限，请于工作站当地时间 ${date} 09:01 后重试。`)
    assert(!outgoing.some(p => p.replyTo === request.id && p.kind === 'result'))
    assert.equal(calls, 1)
    console.log('Codex quota error reached the Swift decoder with its retry time')
    return
  }
  // Interrupt a desktop ack after its input was accepted. The real service
  // redelivers the pending envelope. The local job must execute only once.
  let missedAck = false
  let downloads = 0
  const desktopAcks = new Map()
  const deferred = []
  if (!legacy) {
    const [serve] = auth.listeners('request')
    auth.removeListener('request', serve)
    auth.on('request', (req, res) => {
      // With native control, fail the actual object GET instead of a
      // ticket request. The SDK must acquire a fresh ticket for redelivery.
      if (live && req.method === 'GET' && req.url.startsWith('/__test/object/') && ++downloads === 1) {
        res.writeHead(503).end()
        return
      }
      if (!missedAck && req.url === '/v1/auth/studio/maiim/ack' && !req.headers['x-test-phone']) {
        missedAck = true
        req.resume()
        res.writeHead(503).end()
        return
      }
      // Exercise a retryable attachment failure on the real SDK and check
      // which deliveries the desktop acknowledges before the next download.
      if (req.url === '/v1/auth/studio/maiim/download' && !req.headers['x-test-phone'] && ++downloads === 1) {
        req.resume()
        res.writeHead(503).end()
        return
      }
      const isDefer = req.url === '/v1/auth/studio/maiim/defer'
      if ((isDefer || req.url === '/v1/auth/studio/maiim/ack') && !req.headers['x-test-phone']) {
        let body = ''
        req.on('data', (chunk) => {
          body += chunk
        })
        req.on('end', () => {
          for (const id of JSON.parse(body).ids) {
            if (isDefer) deferred.push(id)
            else if (!desktopAcks.has(id)) desktopAcks.set(id, downloads)
          }
        })
      }
      serve.call(auth, req, res)
    })
  }
  if (legacy) await legacy.send(wire, 'unrelated-test-sender')
  const first = await receive(wire)
  const duplicate = await receive(wire)
  if (!legacy) assert.equal(first.id, duplicate.id)
  for (const kind of ['receipt', 'progress', 'result']) {
    const packet = await until(kind, request.id)
    console.log('Received', kind)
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
  // A repeated submission must not start a second turn, even after
  // another session became active.
  outgoing.length = 0
  if (legacy) {
    await receive(wire)
    assert.equal((await until('result', request.id)).text, answer)
  } else assert.equal((await receive(wire)).id, first.id)
  assert.equal(calls, 1)
  const sample = execFileSync('qrencode', ['-o', '-', 'sample image'])
  const image = join(project, '示例.png')
  writeFileSync(image, sample)
  await app.evaluate(({ dialog }, image) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [image] })
  }, image)
  const sound = join(project, 'studio-voice-1s.m4a')
  if (voice)
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=16000:cl=mono',
      '-t',
      '1',
      '-c:a',
      'aac',
      sound
    ])
  const recording = voice ? readFileSync(sound) : undefined
  for (const [kind, name, size] of [
    ['image', '图片.png', sample.length],
    ['file', '笔记.md', 6],
    ...(voice ? [['file', 'studio-voice-1s.m4a', recording.length]] : [])
  ]) {
    const { studio: packet, attachment } = JSON.parse(
      codec(['file', device, target, kind, name, String(size)], bare ? '' : text)
    )
    assert.equal(packet.text, bare ? '' : text)
    const data = kind === 'image' ? sample : name.endsWith('.m4a') ? recording : Buffer.from('备注')
    if (data === recording) clips.push('data:audio/mp4;base64,' + data.toString('base64'))
    if (legacy) {
      await legacy.file(data, packet, attachment)
      await until('result', packet.id)
      continue
    }
    const ticket = await api('maiim/upload', { attachment })
    assert.equal(new URL(ticket.upload_url).origin, origin)
    const put = await fetch(ticket.upload_url, {
      method: 'PUT',
      headers: ticket.upload_headers,
      redirect: 'error',
      body: data
    })
    assert(put.ok)
    const sent = await api('maiim/send', { frame: packet, attachment, file_id: ticket.file_id })
    if (kind === 'image') {
      const query = codec(['list', device])
      const independent = await receive(query)
      await until('end', JSON.parse(query).id)
      if (!live) assert.equal(desktopAcks.get(independent.id), 1)
    }
    await until('result', packet.id)
    if (kind === 'image') {
      if (live) {
        assert(live.events.some(x => x.op === 'studio.defer'))
        assert.equal(live.events.filter(x => x.op === 'studio.download').length, 2)
      } else {
        assert.deepEqual(deferred, roster.delivery_version >= 2 ? [sent.id] : [])
        assert.equal(desktopAcks.get(sent.id), 2)
      }
      assert.equal(downloads, 2)
      assert.equal(calls, 2)
      console.log('Download 503, independent catalog ACK and single execution after redelivery passed')
    }
    console.log('Received attachment result', kind)
  }
  if (!legacy && !live) assert(missedAck)
  assert.equal(calls, voice ? 4 : 3)
  if (voice) {
    assert(heard.length === 1 && heard[0] === clips[0], 'phone audio did not reach Responses intact')
    // History exposes the player without an extra click, including after
    // the user scrolls back to a recording outside the initial viewport.
    assert.equal(await page.getByText('加载语音', { exact: false }).count(), 0)
    const history = page.locator('article audio').first()
    await history.waitFor()
    await history.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('article audio')?.readyState >= 1, null, {
      timeout: 5000
    })
    assert((await history.getAttribute('src')) === clips[0])
    // Only the stream source is simulated. Exercise Chromium MediaRecorder,
    // stop/cancel, the draft, SQLite retrieval and the real app-server.
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext()
        const destination = ctx.createMediaStreamDestination()
        const source = ctx.createConstantSource()
        source.offset.value = 0
        source.connect(destination)
        source.start()
        await ctx.resume()
        return destination.stream
      }
    })
    await page.getByTitle('录制语音').click()
    await page.getByTitle('取消录音').click()
    assert.equal(await page.locator('footer audio').count(), 0)
    await page.getByTitle('录制语音').click()
    await page.getByTitle('停止录音并试听').waitFor()
    await page.waitForTimeout(1100)
    await page.getByTitle('停止录音并试听').click()
    const preview = page.locator('footer audio')
    await preview.waitFor()
    clips.push(await preview.getAttribute('src'))
    await page.getByTitle('发送', { exact: true }).click()
    await page.waitForFunction(() => document.querySelectorAll('article .prose').length >= 5, null, {
      timeout: 60000
    })
    assert(heard.length === 2 && heard[1] === clips[1], 'desktop recording did not reach Responses intact')
    assert.equal(calls, 5)
    const recorded = page.locator('article audio').nth(1)
    await recorded.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelectorAll('article audio')[1]?.readyState >= 1)
    assert.equal(await recorded.getAttribute('src'), clips[1])
    for (const player of [history, recorded]) {
      assert(await player.evaluate(async audio => {
        if (!audio.controls || !audio.paused) return false
        audio.muted = true
        await audio.play()
        await new Promise(resolve => setTimeout(resolve, 250))
        audio.pause()
        return audio.currentTime > 0
      }))
    }
    await page.screenshot({ path: join(process.cwd(), '.cache/voice', legacy ? 'tencent.png' : 'maiim.png') })
    console.log('AAC and desktop WebM original bytes verified at Responses')
  }
  await page.locator('article .sent-media img').waitFor()
  const cached = await page.locator('article .sent-media .media-file[title]').getAttribute('title')
  assert.equal(readFileSync(cached, 'utf8'), '备注')
  await page.getByTitle('添加', { exact: true }).click()
  await page.getByText('发送文件或图片到手机', { exact: true }).click()
  await page.getByText('已发送', { exact: true }).first().waitFor({ timeout: 5000 })
  async function readOriginal() {
    await until('attachment', undefined)
    const ticket = await api('maiim/download', { file_id: attachment.file_id })
    assert.equal(new URL(ticket.read_url).origin, origin)
    const res = await fetch(ticket.read_url, { redirect: 'error' })
    assert(res.ok)
    return {
      to: owner.human,
      data: Buffer.from(await res.arrayBuffer()).toString('base64'),
      metadata: JSON.stringify({
        namespace: 'multi-ai-code',
        version: 2,
        origin: 'machine',
        attachment: attachment.attachment,
        studio: attachment.frame
      })
    }
  }
  const upload = legacy ? await legacy.original() : await readOriginal()
  console.log('Phone received original')
  assert.equal(upload.to, owner.human)
  assert.equal(upload.data, sample.toString('base64'))
  const checked = JSON.parse(codec(['decode-file'], upload.metadata))
  assert.equal(checked.studio.from.session, target)
  assert.deepEqual(checked.attachment, { kind: 'image', name: '示例.png', size: sample.length })
  if (!legacy) {
    // Same account, same hostname and project. The already connected window
    // must learn the new installation without re-scanning its own QR.
    const dir = mkdtempSync(join(root, 'sibling-'))
    sibling = await launch(dir)
    const other = await sibling.firstWindow()
    await sibling.evaluate(({ BrowserWindow, dialog }, project) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setOpacity(0)
      win.setIgnoreMouseEvents(true)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] })
    }, project)
    const second = readFileSync(join(dir, 'installation'), 'utf8')
    assert.notEqual(second, device)
    const hash = createHash('sha256')
      .update(JSON.stringify(['cloud', owner.owner_id, second]))
      .digest('hex')
    const secondHome = join(dir, 'profiles', hash, 'codex')
    mkdirSync(secondHome, { recursive: true })
    writeFileSync(join(secondHome, 'config.toml'), config)
    await decide('approve', other, second)
    console.log('Approved second installation')
    await other.locator('.account-avatar i.online').waitFor({ timeout: 60000 })
    assert.deepEqual(new Set((await devices()).devices.map((d) => d.device_id)), new Set([device, second]))
    await other.locator('.agent-hub').getByText('新建会话').click()
    await other.getByRole('button', { name: '选择文件夹' }).click()
    await other.locator('dialog input').fill('第二台电脑')
    await other.locator('dialog .primary').click()
    await page.getByTitle('协作会话').click()
    await page.locator('.peer-picker .popover').getByText('第二台电脑').click({ timeout: 45000 })
    const composer = page.locator('footer textarea')
    await composer.fill(text)
    await composer.press('Enter')
    await page.locator('article .peer').filter({ hasText: '处理完成' }).first().waitFor({ timeout: 45000 })
    assert.equal(calls, voice ? 6 : 4)
    assert.equal(await other.locator('article .bubble').count(), 1)
    // A fresh grant for one installation must leave the other app online.
    await other.evaluate(() => window.studio.invoke({ type: 'logout' }))
    await decide('approve', other, second)
    console.log('Approved second installation')
    await other.locator('.account-avatar i.online').waitFor({ timeout: 60000 })
    await other.locator('.projects .session').filter({ hasText: '第二台电脑' }).waitFor()
    assert.equal((await devices()).devices.length, 2)
    assert.equal(await page.locator('.account-avatar i.online').count(), 1)
    assert.equal(calls, voice ? 6 : 4)
    console.log('MaiIM same owner, concurrent installations, live discovery and peer result passed')
    // Reopen the second installation without scanning another QR. A local
    // answer belongs in account history, never in the executable inbox.
    await sibling.close()
    sibling = await launch(dir)
    const resumed = await sibling.firstWindow()
    await resumed.locator('.account-avatar i.online').waitFor({ timeout: 60000 })
    await resumed.locator('.projects .session').filter({ hasText: '第二台电脑' }).click()
    const field = resumed.locator('footer textarea')
    await field.fill(text + ' LOCAL_INPUT_ONLY')
    await field.press('Enter')
    const deadline = Date.now() + 60000
    let rows = []
    while (Date.now() < deadline) {
      rows = (await api('maiim/history', { after: 0 })).rows.filter(row => row.deviceId === second)
      if (rows.length) break
      await resumed.waitForTimeout(250)
    }
    assert.deepEqual(rows.map(row => row.text), [answer])
    assert.match(rows[0].turnId, /^desktop-/)
    assert(!JSON.stringify(rows).includes('LOCAL_INPUT_ONLY'))
    assert.equal(calls, voice ? 7 : 5)
    console.log('MaiIM restored login and desktop-only reply history passed')
  }
  if (live) {
    assert.equal(desktopHttp, 0)
    const routes = [...new Set(live.events.map(e => e.transport))]
    assert.deepEqual(routes, [channel === 'proxy' ? 'wss' : channel])
    const ops = new Set(live.events.map(e => e.op))
    for (const op of ['poll', 'roster', 'send', 'ack', 'defer', 'upload', 'download']) assert(ops.has('studio.' + op))
    console.log('Verified Studio session', channel, routes, 'no HTTP workstation operations')
  }
  console.log('Swift ↔ Electron image, document, session isolation and byte-preserving share passed')
  console.log('Swift list, input, receipt, progress, result, UTF-8, routing and duplicate delivery passed')
}
test()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    if (sibling) await sibling.close().catch(() => {})
    if (app) await app.close().catch(() => {})
    await live?.close()
    for (const server of [auth, model]) {
      server.closeAllConnections()
      server.close()
    }
    // The child process may still be draining writes under the temporary
    // HOME after Electron exits. Retry ENOTEMPTY only for this run's directory.
    await new Promise((resolve) => setTimeout(resolve, 2000))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  })
