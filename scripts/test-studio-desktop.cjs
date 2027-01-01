// Exercise the built Electron entry and bundled official Codex. Only the
// QR issuer, native folder picker and Responses service are local fixtures.
// This script never touches the primary app profile or sends a real IM.
const { _electron: electron } = require('playwright-core')
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = require('fs')
const { createServer } = require('http')
const { execFileSync } = require('child_process')
const { createHash, randomUUID } = require('crypto')
const { join } = require('path')
const assert = require('assert/strict')
const reportUrl = 'https://example.invalid/#/crash?category=%E5%85%A8%E9%83%A8&hash=a%2Bb%3D&range=1,2'
// Different text lengths used to give each Markdown table its own right edge.
const replyLinks = [
  '| 场景 | 处理方式 |\n| --- | --- |\n| 主动关闭连接 | 关闭 stdin，2 秒后仍未退出则终止进程 |',
  '| 文件 | 职责 |\n| --- | --- |\n| `electron/studio/studio.ts` | **会话管理、任务执行、事件分发、审批** |',
  '**[崩溃报告](' + reportUrl + ')**',
  'https://example.invalid/help',
  '![协作消息设计图](.cache/design.png) [打开设计图](.cache/design.png) [文档](测试%20说明.md)',
  '[本地文件](file:///tmp/a) [脚本](javascript:alert) ![外部图片](https://example.invalid/pixel)'
].join('\n\n')
const output = join(__dirname, '..', '.cache', 'maistudio')
mkdirSync(output, { recursive: true })
const root = mkdtempSync(join(output, 'probe-')),
  project = join(root, 'sample')
mkdirSync(project)
const png = execFileSync('qrencode', [
  '-o',
  '-',
  '-s',
  '8',
  'maistudio-test://local-only/' + randomUUID()
]).toString('base64')
// Exercise the same Markdown as a delivered peer result and a restored
// history item. A long checksum should wrap even inside the side panel.
const peerReply = [
  '**构建完成**',
  '| 产物 | 字节 | SHA-256 |\n|---|---:|---|\n| EXE | 123 | `' + 'a'.repeat(64) + '` |',
  '- 验收通过\n- 保留原件',
  '[本地](file:///tmp/untrusted) ![外图](https://example.invalid/photo)'
].join('\n\n')
let toolReceived = false,
  scanned = false,
  app,
  page,
  port,
  request,
  started,
  releaseA
const began = new Promise((resolve) => (started = resolve))
let notifyPartial, finishMessage
const partial = new Promise((resolve) => (notifyPartial = resolve))
const resume = new Promise((resolve) => (finishMessage = resolve))
const server = createServer(async (req, res) => {
  let data = ''
  for await (const chunk of req) data += chunk
  const json = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(obj))
  }
  if (req.method !== 'POST') return json(404, {})
  const p = JSON.parse(data)
  if (req.url === '/v1/auth/studio/request') {
    request = p
    assert.equal(p.maiim_required, true)
    return json(200, {
      maiim_version: 1,
      request_id: randomUUID(),
      qr_png_base64: png,
      display_code: '397268',
      expires_in: 90
    })
  }
  if (req.url === '/v1/auth/studio/claim') {
    assert.equal(
      createHash('sha256').update(Buffer.from(p.verifier, 'base64url')).digest('base64url'),
      request.code_challenge
    )
    return json(202, { status: scanned ? 'scanned' : 'pending' })
  }
  if (!req.url.endsWith('/responses')) return json(200, {})
  const users = p.input.filter((x) => x.role === 'user')
  // A selected skill is appended as another user item and may quote the
  // earlier step. Match the explicit test request, not the expanded instructions.
  const hasSkillRequest = JSON.stringify(users).includes('CASE_S')
  const imageOnly =
    users.at(-1)?.content?.some((x) => x.type === 'input_image') &&
    !JSON.stringify(users.at(-1)).includes('CASE_P')
  const mixed = JSON.stringify(users.at(-1)).includes('CASE_M')
  if (mixed) {
    assert.equal(users.at(-1).content.filter((x) => x.type === 'input_image').length, 2)
    assert(JSON.stringify(users.at(-1)).includes('测试 文档.md'))
  }
  const label = mixed
    ? 'M'
    : imageOnly
      ? 'I'
      : hasSkillRequest
        ? 'S'
        : JSON.stringify(users.at(-1)).match(/CASE_([A-Z])/)?.[1] || 'X'
  if (hasSkillRequest) assert(JSON.stringify(users).includes('studio-loopback'), 'missing skill expansion')
  // The catalog's accelerated model may defer tools. Check the wire tier
  // there and keep all original tool checks on the fixed routing fixture.
  if (label === 'F') assert.equal(p.service_tier, 'priority')
  else {
    const tools = p.tools.filter((t) => t.name?.startsWith('studio_')).map((x) => x.name)
    assert.deepEqual(tools.sort(), [
      'studio_schedule',
      'studio_send_file',
      'studio_send_message',
      'studio_session_fork',
      'studio_session_inbox',
      'studio_session_list',
      'studio_session_send'
    ])
  }
  if (label === 'P') assert(JSON.stringify(p.input).includes('input_image'), 'missing drawing')
  if (label === 'D') assert(JSON.stringify(p.input).includes('OK_B'), 'resumed native thread lacks B')
  if (label === 'Y') {
    // Check the model input as well as the local transcript: no later turns.
    const context = JSON.stringify(p.input)
    assert(context.includes('OK_B') && !context.includes('CASE_D') && !context.includes('OK_D'))
  }
  if (label === 'B') assert(!JSON.stringify(p.input).includes('CASE_A'), 'different thread leaked into B')
  const answer = async () => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const emit = (type, payload) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n')
    const id = 'resp_' + label,
      item = { id: 'msg_' + label, role: 'assistant', type: 'message', content: [] },
      text = 'OK_' + label + (label === 'D' ? '\n\n' + replyLinks : label === 'C' ? '\n\n' + peerReply : '')
    emit('response.created', { response: { id } })
    if (
      label === 'Z' &&
      !p.input.some((i) => i.type === 'function_call_output' && i.call_id === 'schedule_test')
    ) {
      const call = {
        id: 'fc_schedule',
        type: 'function_call',
        name: 'studio_schedule',
        call_id: 'schedule_test',
        arguments: JSON.stringify({
          operation: 'create',
          name: '夜间检查',
          prompt: 'CASE_R',
          days: [1, 2, 3, 4, 5, 6, 7],
          time: '20:00',
          timeZone: 'Asia/Shanghai'
        })
      }
      emit('response.output_item.added', { output_index: 0, item: call })
      emit('response.output_item.done', { output_index: 0, item: call })
      emit('response.completed', {
        response: {
          id,
          status: 'completed',
          usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 }
        }
      })
      res.end()
      return
    }
    if (label === 'T') {
      const output = p.input.find((i) => i.type === 'function_call_output' && i.call_id === 'testcall')
      if (!output) {
        const call = {
          id: 'fc_studio',
          type: 'function_call',
          name: 'studio_session_list',
          call_id: 'testcall',
          arguments: '{}'
        }
        emit('response.output_item.added', { output_index: 0, item: call })
        emit('response.output_item.done', { output_index: 0, item: call })
        emit('response.completed', {
          response: {
            id,
            status: 'completed',
            usage: { input_tokens: 64, output_tokens: 4, total_tokens: 68 }
          }
        })
        res.end()
        return
      }
      toolReceived = JSON.stringify(output).includes('消息队列修复')
      console.log('tool received correct sibling', toolReceived)
    }
    emit('response.output_item.added', { output_index: 0, item })
    // Hold B between chunks, long enough for the workspace to publish a
    // snapshot if assistant deltas ever start leaking into the transcript.
    const chunk = (delta) =>
      emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta })
    if (label === 'B') {
      chunk(text.slice(0, 2))
      notifyPartial()
      await resume
      chunk(text.slice(2))
    } else chunk(text)
    emit('response.output_item.done', {
      output_index: 0,
      item: { ...item, content: [{ type: 'output_text', text }] }
    })
    emit('response.completed', {
      response: { id, status: 'completed', usage: { input_tokens: 21, output_tokens: 5, total_tokens: 26 } }
    })
    res.end()
  }
  if (label === 'A') {
    releaseA = answer
    started()
  } else answer()
})
const shot = async (n) => page.screenshot({ scale: 'css', path: join(root, n + '.png') })
const start = async () => {
  const env = {
    // Keep the Windows CLI and Electron data in the same disposable profile.
    ...(process.platform === 'win32' ? {
      SystemRoot: process.env.SystemRoot, COMSPEC: process.env.ComSpec, WINDIR: process.env.SystemRoot,
      USERPROFILE: root, TEMP: root, TMP: root, APPDATA: root, LOCALAPPDATA: root
    } : {}),
    PATH: process.env.PATH,
    USER: process.env.USER,
    HOME: root,
    TMPDIR: root,
    LANG: 'zh_CN.UTF-8',
    MAISTUDIO_TEST_DIR: root,
    MAISTUDIO_AUTH_ORIGIN: 'http://127.0.0.1:' + port,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost'
  }
  app = await electron.launch({
    executablePath: require('electron'),
    // Keep the isolated fixture out of the developer's login keychain.
    args: [...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), process.cwd()],
    env,
    timeout: 25000
  })

  page = await app.firstWindow()
  page.setDefaultTimeout(12500)
  page.on('pageerror', (e) => console.log('pageerror', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('error', m.text().slice(0, 180))
  })
  await page.locator('.qr img').waitFor()
  // Only this isolated test window is controlled by the driver. Keep clicks
  // from a concurrent interactive preview out of the synthetic conversation.
  await app.evaluate(({ dialog, BrowserWindow }, path) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setIgnoreMouseEvents(true)
    window.setTitle('MaiStudio · 自动化测试')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, project)
}
const open = async (name) => {
  // Global creation must stay reachable with an open chat and must not
  // silently inherit the active project. The row plus still preselects it.
  const globalCreate = page.locator('nav').getByRole('button', { name: '新建会话' })
  await globalCreate.waitFor()
  const projectAdd = page.getByTitle('在此项目新建会话')
  if (await projectAdd.count()) {
    await globalCreate.click()
    assert.equal(await page.locator('dialog select').inputValue(), '')
    await page.locator('dialog input').fill('尚未选择项目')
    assert(await page.locator('dialog .primary').isDisabled())
    await page.locator('dialog').getByText('取消', { exact: true }).click()
    await projectAdd.first().click()
    assert.equal(await page.locator('dialog select').inputValue(), project)
  } else {
    // The manager has no duplicate create button. The compact header
    // takes over the sidebar entry only while the sidebar is collapsed.
    await page.locator('.agent-hub').waitFor()
    assert.equal(await page.getByRole('button', { name: '新建会话', exact: true }).count(), 1)
    await page.getByTitle('收起侧栏').click()
    await page.getByTitle('新建会话', { exact: true }).click()
    await page.locator('dialog').getByText('取消', { exact: true }).click()
    await page.getByTitle('展开侧栏').click()
    await globalCreate.click()
    await page.getByRole('button', { name: '选择文件夹' }).click()
  }
  await page.locator('dialog input').fill(name)
  await page.locator('dialog .primary').click()
  await page.getByText(name, { exact: true }).first().waitFor()
}
const input = async (label) => {
  await page.locator('textarea').fill('CASE_' + label)
  await page.locator('textarea').press('Enter')
}
const ok = async (l) =>
  page
    .getByText('OK_' + l, { exact: true })
    .first()
    .waitFor({ timeout: 35000 })
// Compare the first glyph with the editable content edge, not the rounded
// composer border. A reserved scrollbar must not shift the transcript alone.
const checkTextAlignment = async () => {
  const metrics = await page.evaluate(() => {
    const stream = document.querySelector('.stream')
    const editor = document.querySelector('.composer textarea')
    const chat = document.querySelector('.chat').getBoundingClientRect()
    const composer = document.querySelector('footer .composer').getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('article .prose p'))
    const style = getComputedStyle(editor)
    const caret = editor.getBoundingClientRect().left +
      parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
    const before = range.getBoundingClientRect().left
    stream.style.scrollbarGutter = 'stable'
    const reserved = range.getBoundingClientRect().left
    stream.style.removeProperty('scrollbar-gutter')
    const reply = document.querySelector('article .prose a').closest('.prose')
    const tables = Array.from(reply.querySelectorAll('table'), table => {
      const { left, right } = table.getBoundingClientRect()
      const prose = table.closest('.prose').getBoundingClientRect()
      const divider = table.rows[0].cells[1].getBoundingClientRect().left
      const fits = [...table.querySelectorAll('td')].every(cell => cell.scrollWidth <= cell.clientWidth + 1)
      return { left, right, start: prose.left, end: prose.right, divider, fits }
    })
    return { tables, before, reserved, caret, width: chat.width, left: composer.left - chat.left,
      right: chat.right - composer.right }
  })
  assert.equal(metrics.tables.length, 2)
  for (const { left, right, start, end, divider, fits } of metrics.tables) {
    assert(fits, JSON.stringify(metrics))
    assert(Math.abs(left - start) < 1 && Math.abs(right - end) < 1, JSON.stringify(metrics))
    assert(Math.abs(divider - metrics.tables[0].divider) < 1, JSON.stringify(metrics))
  }
  // Opening the inspector changes the available pane width. Closing it
  // should give the space back to the conversation, not the margins.
  assert(Math.abs(metrics.left - metrics.right) < 0.5, JSON.stringify(metrics))
  assert(metrics.left <= metrics.width * 0.05, JSON.stringify(metrics))
  for (const left of [metrics.before, metrics.reserved])
    assert(Math.abs(left - metrics.caret) < 0.5, JSON.stringify(metrics))
}
const test = async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  port = server.address().port
  console.log('start', root)
  await start()
  const hint = page.locator('.scanHint')
  assert.equal(await hint.innerText(), '用 MaiChat 扫码')
  assert(await hint.locator('img').evaluate((img) => img.naturalWidth > 0))
  assert.equal(await page.locator('.tagline,.local,.loginPanel h1').count(), 0)
  assert.equal(await page.locator('.wordmark img').count(), 1)
  await shot('login')
  scanned = true
  await page.locator('.success').waitFor()
  await shot('scanned')
  const hash = createHash('sha256')
    .update(JSON.stringify(['local', '本地工作区', request.device_id]))
    .digest('hex')
  const home = join(root, 'profiles', hash, 'codex')
  // Workspace browsing is account-scoped. Even after choosing a folder,
  // neither provider may start a session before authentication succeeds.
  mkdirSync(join(home, '..'), { recursive: true })
  const legacy = join(home, '../workspace.json')
  writeFileSync(legacy, 'ignored legacy fixture')
  await page.evaluate(() => window.studio.invoke({ type: 'local' }))
  await page.getByText('连接编程助手', { exact: true }).waitFor({ timeout: 45000 })
  // On a Mac with agy both assistants may legitimately offer Connect.
  const codexCard = page.locator('.agent-tile').filter({ hasText: 'Codex' })
  await codexCard.getByText('连接', { exact: true }).waitFor()
  assert.equal(await page.locator('textarea').count(), 0)
  await page.locator('nav').getByText('新建会话').click()
  await page.getByRole('button', { name: '选择文件夹' }).click()
  await page.locator('dialog input').fill('未授权')
  assert(await page.locator('dialog .primary').isDisabled())
  for (const agent of ['codex', 'antigravity']) {
    assert(await page.evaluate(({ agent, cwd }) =>
      window.studio.invoke({ type: 'create', agent, cwd, name: '未授权' }).then(() => false, () => true),
    { agent, cwd: project }))
  }
  await page.locator('dialog [aria-label="关闭"]').click()
  await shot('workbench')
  await app.close()
  scanned = false
  await start()
  mkdirSync(home, { recursive: true })
  writeFileSync(
    join(home, 'config.toml'),
    'model="gpt-5.4"\nmodel_provider="loop"\n[features]\nplugins=false\n[model_providers.loop]\nname="local"\nwire_api="responses"\nbase_url="http://127.0.0.1:' +
      port +
      '/v1"\n'
  )
  await page.evaluate(() => window.studio.invoke({ type: 'local' }))
  await page.locator('nav').waitFor()
  // Use the text mark in the sidebar and keep the application logo on sign-in.
  assert.equal(await page.locator('aside .brand img').count(), 0)
  assert.equal(await page.locator('aside .brand').innerText(), 'MaiStudio')
  await page.locator('.agent-tile').filter({ hasText: 'Codex' }).getByText('已连接', { exact: true }).waitFor()
  if (process.env.STUDIO_TEST_LOCAL_AGY === '1') {
    const googleCard = page.locator('.agent-tile').filter({ hasText: 'Antigravity' })
    await googleCard.getByRole('button', { name: '连接', exact: true }).waitFor()
    await shot('local-agy')
  }
  await open('消息队列修复')
  // Managing a second provider must leave the open chat and draft intact.
  await page.locator('textarea').fill('未发送草稿')
  await page.locator('.agent-link').click()
  await page.locator('.agent-hub').getByText('已连接', { exact: true }).waitFor()
  await page.getByText('返回会话').click()
  assert.equal(await page.locator('textarea').inputValue(), '未发送草稿')
  await page.locator('textarea').fill('')
  {
    // Drag the left portion of the upper border (not just the center mark).
    // Keep the draft and bottom toolbar fixed, including after a full remount.
    const edge = page.getByRole('separator', { name: '输入框高度' })
    const box = page.locator('footer .composer')
    const area = box.locator(':scope > textarea')
    await area.fill('保留草稿')
    // Let the initial Mac window transition finish before the first absolute
    // pointer drag. The DOM can already be visible while the window is resizing.
    if (process.platform === 'darwin') await page.waitForTimeout(450)
    const bounds = await box.boundingBox()
    const x = bounds.x + bounds.width * 0.16
    await page.mouse.move(x, bounds.y)
    await page.mouse.down()
    await page.mouse.move(x, bounds.y - 160, { steps: 12 })
    await page.mouse.up()
    await page.waitForFunction(() => document.querySelector('footer textarea').offsetHeight === 209)
    const larger = await box.boundingBox()
    assert.equal(larger.height, bounds.height + 160)
    assert.equal(larger.y + larger.height, bounds.y + bounds.height)
    assert.equal(await area.inputValue(), '保留草稿')
    await shot('composer-tall')
    await page.reload()
    await page.locator('.projects .session').filter({ hasText: '消息队列修复' }).first().click()
    await page.waitForFunction(() => document.querySelector('footer textarea')?.offsetHeight === 209)
    await edge.press('ArrowDown')
    assert.equal(await area.evaluate((node) => node.offsetHeight), 185)
    await edge.press('End')
    assert((await page.locator('.stream').boundingBox()).height >= 100)
    await edge.press('Home')
    assert.equal(await area.evaluate((node) => node.offsetHeight), 32)
    await edge.dblclick()
    await page.waitForFunction(() => document.querySelector('footer textarea').offsetHeight === 49)
    console.log('Composer drag, bottom anchor, draft, reload, keyboard and reset passed')
  }
  // Start in the lower part of the divider next to the macOS drag
  // region. The chosen width must survive both a remount and a reload.
  {
    const side = page.locator('aside')
    const edge = page.getByRole('separator', { name: '侧栏宽度' })
    const bounds = await side.boundingBox()
    const x = bounds.x + bounds.width - 1
    const y = bounds.y + bounds.height * 0.65
    const width = expected =>
      page.waitForFunction(value => document.querySelector('aside')?.offsetWidth === value, expected)
    const draft = page.locator('footer textarea')
    await draft.fill('侧栏测试草稿')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 100, y, { steps: 10 })
    await page.mouse.up()
    await width(bounds.width + 100)
    assert.equal(await draft.inputValue(), '侧栏测试草稿')
    await draft.fill('')
    await page.getByTitle('收起侧栏').click()
    await page.getByTitle('展开侧栏').click()
    await width(bounds.width + 100)
    await page.reload()
    await width(bounds.width + 100)
    await page.locator('.projects .session').filter({ hasText: '消息队列修复' }).first().click()
    await edge.press('ArrowLeft')
    await width(bounds.width + 84)
    await edge.dblclick()
    await width(bounds.width)
    console.log('Sidebar drag, draft, collapse, reload, keyboard and reset passed')
  }
  // Even with no peers the picker stays in the composer, without a modal.
  const mention = page.getByTitle('联系其他会话')
  await mention.click()
  await page.locator('.peer-picker').getByText('暂无其他会话').waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  await page.keyboard.press('Escape')
  await page.getByTitle('收起侧栏').click()
  await page.getByTitle('展开侧栏').click()
  await page.getByTitle('收起工作区').click()
  await page.getByTitle('展开工作区').click()
  // The owner badge is separate from the per-session assistant icons.
  assert.equal(await page.locator('.account-avatar').innerText(), '本')
  // There is one account menu, no separate settings modal. Check the
  // isolated profile path without opening Finder on the developer's desktop.
  const profile = page.locator('.account-profile > button')
  await profile.click()
  const account = page.locator('.account-profile .popover')
  assert.equal(await page.locator('dialog[open],button[title="设置"]').count(), 0)
  assert.equal(await account.getByText('打开 Codex 目录').getAttribute('title'), home)
  await account.getByText('退出登录').waitFor()
  await page.keyboard.press('Escape')
  await account.waitFor({ state: 'hidden' })
  // No live account is used here. An unavailable weekly meter must not
  // fall back to the context percentage. Exercise the host-owned elevation prompt.
  // Hover must show the card without clicking or taking focus from a draft.
  const meter = page.locator('.weekly > button')
  const details = page.locator('.week-details')
  const draft = page.locator('footer textarea')
  await draft.focus()
  await meter.hover()
  await details.getByText('暂不可用').waitFor({ timeout: 2000 })
  assert.equal(await meter.getAttribute('title'), null)
  assert(await draft.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  assert(await draft.evaluate((el) => el === document.activeElement))
  await page.mouse.move(520, 300)
  await meter.hover()
  const refresh = page.getByTitle('刷新额度')
  const target = await refresh.boundingBox()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 30 })
  assert(await refresh.isVisible())
  await refresh.click()
  await page.mouse.move(520, 300)
  await details.waitFor({ state: 'hidden' })
  await meter.press('Enter')
  await details.waitFor()
  await page.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  await meter.click()
  await details.waitFor()
  await page.mouse.move(520, 300)
  await details.waitFor({ state: 'hidden' })
  const approval = page.getByTitle('审批方式')
  // The prompt lives in a distinct sandbox without a bridge to the workspace.
  async function prompt(accept, actionLabel = '确定') {
    await approval.click()
    await page.locator('button.option.full').click()
    const id = await app.evaluate(async ({ webContents }) => {
      for (let n = 0; n < 100; n++) {
        const p = webContents.getAllWebContents().find((w) => w.getURL().startsWith('data:text/html'))
        if (p && (await p.executeJavaScript("!!document.querySelector('dialog[open]') && !window.studio")))
          return p.id
        await new Promise((r) => setTimeout(r, 50))
      }
      throw Error('missing confirmation view')
    })
    const buttons = await app.evaluate(({ webContents }, id) =>
      webContents.fromId(id).executeJavaScript(
        "Array.from(document.querySelectorAll('footer button'), button => button.innerText.trim())"
      ), id)
    assert.deepEqual(buttons, ['取消', actionLabel])
    const png = await app.evaluate(async ({ webContents }, id) => {
      const view = webContents.fromId(id)
      await view.executeJavaScript("document.getElementById('allow').click()")
      await new Promise((r) => setTimeout(r, 120))
      return (await view.capturePage()).toPNG().toString('base64')
    }, id)
    writeFileSync(join(root, 'full-access.png'), Buffer.from(png, 'base64'))
    await app.evaluate(
      async ({ webContents }, [id, accept]) => {
        const view = webContents.fromId(id)
        if (accept === 'escape') {
          view.focus()
          view.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
          return
        }
        const pos = await view.executeJavaScript(`(()=>{
        const b=document.getElementById('${accept ? 'allow' : 'cancel'}').getBoundingClientRect()
        return {x:Math.floor(b.x+b.width/2),y:Math.floor(b.y+b.height/2)}
      })()`)
        view.focus()
        for (const type of ['mouseDown', 'mouseUp'])
          view.sendInputEvent({ type, ...pos, button: 'left', clickCount: 1 })
      },
      [id, accept]
    )
    for (let n = 0; n < 80; n++) {
      if (!(await app.evaluate(({ webContents }, id) => !!webContents.fromId(id), id))) return
      await page.waitForTimeout(50)
    }
    throw Error('confirmation did not close')
  }
  await prompt('escape')
  assert.equal(await approval.innerText(), '请求批准')
  await prompt(false)
  assert.equal(await approval.innerText(), '请求批准')
  // No task runs under full access in the isolated profile.
  await prompt(true)
  await approval.filter({ hasText: '完全访问' }).waitFor()
  await approval.click()
  await page.locator('button.option.review').click()
  await approval.filter({ hasText: '帮我批准' }).waitFor()
  // Catch even a single transient wait label between enqueue and dispatch.
  // A final-state assertion alone cannot see the extra line and layout jump.
  await page.evaluate(() => {
    window.waitLabels = []
    window.waitObserver = new MutationObserver(() => {
      const label = document.querySelector('article .bubble .delivery-status')
      if (label) window.waitLabels.push(label.textContent)
    })
    window.waitObserver.observe(document.querySelector('article'), { subtree: true, childList: true })
  })
  await input('A')
  const firstBubble = page.locator('article .bubble').first()
  await firstBubble.waitFor()
  assert.deepEqual(await page.evaluate(() => {
    window.waitObserver.disconnect()
    return window.waitLabels
  }), [])
  assert.equal(await firstBubble.innerText(), 'CASE_A')
  // Wait for actual model dispatch, including a cold thread/start. The
  // active-menu assertions below require a held inference, not just a bubble.
  await Promise.race([began, page.waitForTimeout(90000)])
  if (!releaseA) throw Error('A not started')
  // Hold the actual inference open. The hint belongs to the current
  // transcript only, never to an idle tab or a saved assistant reply.
  const thinking = page.locator('article > .thinking')
  await thinking.waitFor()
  assert.equal(await thinking.innerText(), '正在思考')
  assert(await thinking.evaluate(el => {
    const article = el.parentElement
    const left = article.getBoundingClientRect().left + parseFloat(getComputedStyle(article).paddingLeft)
    return Math.abs(el.getBoundingClientRect().left - left) < 1
  }))
  await shot('thinking')
  // Cancel in the active dialog. The held turn must never be interrupted.
  await prompt(false, '中断生效')
  await page.locator('header .status.running').waitFor()
  // The first response is still held. Both controls must remain operable,
  // including the actual menu, without cancelling the in-flight request.
  const runningModel = page.getByTitle('模型和推理强度')
  await runningModel.click()
  // A custom model outside the current catalog opens directly on the list.
  const change = page.getByTitle('切换模型')
  await page.locator('.model-picker .popover').waitFor()
  if (await change.isVisible()) await change.click()
  await page.locator('.model-list button').first().waitFor()
  await page.keyboard.press('Escape')
  await approval.click()
  await page.locator('button.option.full').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await approval.innerText(), '帮我批准')
  await open('扫码登录')
  assert.equal(await approval.innerText(), '请求批准')
  assert.equal(await thinking.count(), 0)
  await input('B')
  await Promise.race([partial, page.waitForTimeout(35000)])
  await page.waitForTimeout(250)
  assert.equal(await page.locator('article .prose').count(), 0)
  assert.equal(await thinking.count(), 1)
  // Both turns are still in flight. Only the background row needs a spinner.
  await page.locator('header .status.running').waitFor()
  // Task status belongs in the header. The footer can still host approvals.
  const footerProgress = page.locator('footer .task-progress, footer [aria-label="任务进度"]')
  assert.equal(await footerProgress.count(), 0)
  assert.equal(await page.locator('.projects .selected .status').count(), 0)
  assert.equal(await page.locator('.projects .session:not(.selected) .status.running').count(), 1)
  finishMessage()
  await ok('B')
  await page.locator('header .status.completed').waitFor()
  assert.equal(await thinking.count(), 0)
  assert.equal(await footerProgress.count(), 0)
  assert(!(await page.locator('footer').innerText()).includes('任务总耗时'))
  assert.deepEqual(await page.locator('article .prose').allTextContents(), ['OK_B'])
  assert(!(await page.getByText('OK_A').count()))
  // B asks busy A for a separate task. The owner can still correct A
  // while its response is held and the independent request is waiting.
  await mention.click()
  await page.locator('.peer-picker .popover').getByText('消息队列修复').click()
  await input('Q')
  await page.locator('.peer-target').waitFor({ state: 'hidden' })
  await page.locator('.projects .session').filter({ hasText: '消息队列修复' }).click()
  const pending = page.getByTitle('等待队列')
  await pending.filter({ hasText: '1 项等待' }).waitFor()
  await page.locator('article .delivery-status').filter({ hasText: '第 1 位' }).waitFor()
  await page.evaluate(() => {
    window.stopWatching = window.studio.watch(s => {
      const items = s.threads.find(t => t.name === '消息队列修复')?.items ?? []
      const first = items.find(i => i.text === 'CASE_A')
      window.steered = !!first?.turnId && items.some(i =>
        i.text === 'CASE_J' && i.turnId === first.turnId && i.status === '')
    })
  })
  await input('J')
  await page.waitForFunction(() => window.steered, undefined, { timeout: 12000 })
  await page.evaluate(() => window.stopWatching())
  await pending.click()
  assert.equal(await page.locator('.waiting-job .join-turn').count(), 0)
  await page.getByTitle('取消等待任务').click()
  await pending.waitFor({ state: 'hidden' })
  releaseA()
  await ok('J')
  // Select in place, preserve both drafts across switches, then send via
  // the existing mailbox. None of the entry points needs a second textarea.
  const chooser = page.locator('.peer-picker .popover')
  const composer = page.locator('footer textarea')
  await composer.fill('本地草稿')
  await mention.click()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.equal(await chooser.locator('.session').count(), 1)
  // The device is discoverable without adding another label to the name.
  assert.equal(await chooser.locator('.session').innerText(), '扫码登录')
  assert.equal(await chooser.getByRole('img', { name: '本机' }).count(), 1)
  await chooser.getByText('扫码登录').click()
  assert.equal(await page.locator('.peer-target').innerText(), '@扫码登录')
  assert.equal(await page.locator('.peer-target [title="本机"]').count(), 1)
  assert(await composer.evaluate((el) => el === document.activeElement))
  assert.equal(await composer.inputValue(), '')
  await composer.fill('CASE_C')
  await page.locator('.projects .session').filter({ hasText: '扫码登录' }).click()
  assert.equal(await page.locator('.peer-target').count(), 0)
  await page.locator('.projects .session').filter({ hasText: '消息队列修复' }).click()
  assert.equal(await composer.inputValue(), 'CASE_C')
  await page.getByTitle('取消协作对象').click()
  assert.equal(await composer.inputValue(), '本地草稿')
  await page.getByTitle('协作会话').click()
  await chooser.waitFor()
  await page.keyboard.press('Escape')
  await mention.click()
  await chooser.getByText('扫码登录').click()
  assert.equal(await composer.inputValue(), 'CASE_C')
  await composer.press('Enter')
  await page.locator('.peer-target').waitFor({ state: 'hidden' })
  assert.equal(await composer.inputValue(), '本地草稿')
  const checkPeer = async () => {
    // The rail stays available for files and tasks even with long replies.
    assert.equal(await page.locator('.rail').count(), 1)
    assert.equal(await page.locator('.rail').getByText('协作消息', { exact: true }).count(), 0)
    assert.equal(await page.locator('.rail').getByText('OK_C', { exact: false }).count(), 0)
    const card = page.locator('article .peer').filter({ hasText: 'OK_C' })
    await card.waitFor()
    assert.equal((await card.locator('b').innerText()).trim(), '扫码登录')
    assert.equal(await card.locator('strong').innerText(), '构建完成')
    assert.equal(await card.locator('td code').innerText(), 'a'.repeat(64))
    assert.equal(await card.locator('li').count(), 2)
    assert.equal(await card.locator('a,img').count(), 0)
    assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
  await checkPeer()
  await page.getByText('工作台', { exact: true }).first().click()
  assert.equal(await page.locator('header h1').innerText(), '工作台')
  // A populated board needs no duplicate add control. Keyboard creation
  // still allows choosing a new folder without picking an existing project.
  assert.equal(await page.locator('header button').count(), 0)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n')
  assert.equal(await page.locator('dialog select').inputValue(), '')
  await page.keyboard.press('Escape')
  await shot('board')
  // Read the native database with Electron's ABI. The test runner itself uses Node.
  const threadIds = () =>
    JSON.parse(
      execFileSync(
        require('electron'),
        [
          '-e',
          `
    const db=require('better-sqlite3')(process.argv[1],{readonly:true})
    console.log(JSON.stringify(db.prepare('SELECT codex_thread_id FROM sessions ORDER BY rowid').pluck().all()))
    db.close()
  `,
          join(home, '../maistudio.sqlite')
        ],
        { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
      )
    )
  const before = threadIds()
  assert.equal(new Set(before).size, 2)
  await app.close()
  scanned = false
  await start()
  await page.evaluate(() => window.studio.invoke({ type: 'local' }))
  // Restart must restore each choice independently, before the next turn.
  await page.locator('.projects .session').filter({ hasText: '消息队列修复' }).click()
  await page.getByTitle('审批方式').filter({ hasText: '帮我批准' }).waitFor()
  await checkPeer()
  await page.locator('.session').filter({ hasText: '扫码登录' }).click()
  await page.getByTitle('审批方式').filter({ hasText: '请求批准' }).waitFor()
  await ok('B')
  // Stop at the operating-system boundary. The test must never launch a
  // browser, load remote images, or navigate away from the active thread.
  await app.evaluate(({ shell }) => {
    globalThis.reportLinks = []
    globalThis.localDocuments = []
    shell.openPath = async path => { globalThis.localDocuments.push(path); return '' }
    shell.openExternal = async url => { globalThis.reportLinks.push(url) }
  })
  mkdirSync(join(project, '.cache'), { recursive: true })
  writeFileSync(join(project, '.cache/design.png'), Buffer.from(png, 'base64'))
  writeFileSync(join(project, '测试 说明.md'), 'hello')
  const chatUrl = page.url()
  const opened = () => app.evaluate(() => globalThis.reportLinks)
  await input('D')
  await ok('D')
  const links = page.locator('article .prose a')
  assert.equal(await links.count(), 2)
  // The local PNG renders and zooms, while the external pixel stays inert.
  const design = page.locator('article .prose img')
  await design.waitFor()
  assert.equal(await design.count(), 1)
  assert.equal(await design.getAttribute('src'), 'data:image/png;base64,' + png)
  await design.click()
  await page.locator('dialog.reply-zoom img').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '打开设计图', exact: true }).click()
  // A normal Markdown image link must open the same in-app viewer.
  await page.locator('dialog.reply-zoom img').waitFor()
  assert.equal(await page.locator('dialog.reply-zoom img').getAttribute('src'), 'data:image/png;base64,' + png)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '文档', exact: true }).click()
  await page.evaluate(() => window.studio.invoke({ type: 'snapshot' }))
  assert.deepEqual(await app.evaluate(() => globalThis.localDocuments), [
    join(project, '测试 说明.md')
  ])
  const report = page.getByRole('link', { name: '崩溃报告' })
  assert.equal(await report.getAttribute('href'), reportUrl)
  await report.evaluate(node => node.click())
  const linkBlocked = await page.evaluate(() =>
    window.studio.invoke({ type: 'openReplyLink', url: 'file:///tmp/a' }).then(() => false, () => true)
  )
  assert(linkBlocked)
  assert.deepEqual(await opened(), [])
  await report.click()
  await links.last().focus()
  await page.evaluate(() => window.studio.invoke({ type: 'snapshot' }))
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert(await links.last().evaluate(node => document.activeElement === node))
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.studio.invoke({ type: 'snapshot' }))
  assert.deepEqual(await opened(), [reportUrl, 'https://example.invalid/help'])
  assert.equal(page.url(), chatUrl)
  assert.equal(await page.locator('.session.selected').innerText(), '扫码登录')
  assert.deepEqual(threadIds(), before)
  await input('T')
  await ok('T')
  assert(toolReceived)
  // Verify several turns, including a tool call, without repeating the session
  // name or avatar. Keep the sender on the original bubble after restart.
  assert.equal(await page.locator('article .author, article .bot, article time:not(.reply-footer > time)').count(), 0)
  // B, C, D and T each have one final answer. Commands and bubbles have none.
  assert.equal(await page.locator('article .reply-footer > time').count(), 4)
  const received = page.locator('article .bubble').filter({ hasText: 'CASE_C' })
  assert.equal(await received.innerText(), 'CASE_C')
  assert.equal(await received.getAttribute('title'), '消息队列修复')
  assert.equal(await page.locator('.rail').getByText('CASE_C', { exact: true }).count(), 0)
  // The visual title shows project context, with the session name kept for screen readers.
  const heading = page.locator('header .session-heading')
  assert.equal(await heading.getAttribute('aria-label'), '扫码登录')
  assert.equal(await heading.locator('.cut').first().innerText(), 'sample')
  assert(!(await heading.innerText()).includes('扫码登录'))
  assert.equal(await page.locator('.session.selected .agent-mark.codex').count(), 1)
  await shot('chat')
  await checkTextAlignment()
  await page.getByTitle('收起工作区').click()
  await checkTextAlignment()
  const size = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const original = win.getContentSize()
    win.setContentSize(980, 700)
    return original
  })
  await page.waitForFunction(() => innerWidth <= 1120)
  await checkTextAlignment()
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), size)
  await page.waitForFunction(() => innerWidth > 1120)
  await page.getByTitle('展开工作区').click()
  // Exercise the actual picker and draft through the renderer. No real user
  // folders or account skills are selected. The folder dialog uses our fixture.
  const menu = page.getByTitle('添加', { exact: true })
  const add = async (name) => {
    await menu.click()
    await page.locator('.add-picker .popover button').filter({ hasText: name }).first().click()
  }
  await add(process.platform === 'darwin' ? '文件和文件夹' : '文件')
  const editor = page.locator('footer textarea')
  assert.equal(await editor.inputValue(), '')
  await page.locator('.draft-media .media-file').getByText('sample').waitFor()
  await page.getByRole('button', { name: '移除 sample' }).click()
  await editor.fill('')
  await add('录制技能')
  // Composer styles must not bleed into primary buttons inside dialogs.
  assert.equal(
    await page.locator('dialog .primary').evaluate((el) => getComputedStyle(el).color),
    'rgb(255, 255, 255)'
  )
  await page.getByText('开始录制', { exact: true }).click()
  await add('计划')
  await add('绘图')
  const done = page.getByRole('button', { name: '添加草图' })
  assert(await done.isDisabled())
  const box = await page.locator('canvas').boundingBox()
  const stroke = async (x, y, dx, dy) => {
    await page.mouse.move(box.x + x, box.y + y)
    await page.mouse.down()
    await page.mouse.move(box.x + x + dx, box.y + y + dy, { steps: 8 })
    await page.mouse.up()
  }
  await stroke(80, 120, 100, 60)
  assert(await done.isEnabled())
  await page.getByTitle('撤销', { exact: true }).click()
  assert(await done.isDisabled())
  await page.getByTitle('重做', { exact: true }).click()
  await page.getByTitle('选择并移动').click()
  await stroke(80, 120, 40, 35)
  await page.getByTitle('橡皮擦').click()
  await stroke(120, 155, 5, 4)
  assert(await done.isDisabled())
  await page.getByTitle('清空', { exact: true }).waitFor()
  await page.getByTitle('形状', { exact: true }).click()
  await page.getByTitle('矩形', { exact: true }).click()
  await page.getByTitle('#2563eb').click()
  await stroke(130, 160, box.width - 260, box.height - 320)
  await page.getByTitle('文字', { exact: true }).click()
  await page.mouse.click(box.x + 170, box.y + 210)
  const text = page.getByLabel('草图文字')
  await text.fill('MaiStudio')
  await text.press('Enter')
  await page.getByTitle('画笔', { exact: true }).click()
  await page.getByTitle('#000000').click()
  await stroke(170, 275, box.width - 350, 0)
  await shot('sketch')
  await done.click()
  await page.locator('.draft-badges img').waitFor()
  await page.locator('.session').filter({ hasText: '消息队列修复' }).click()
  assert.equal(await page.locator('.draft-badges').count(), 0)
  await page.locator('.session').filter({ hasText: '扫码登录' }).click()
  await page.locator('.draft-badges img').waitFor()
  await input('P')
  await ok('P')
  const picture = page.locator('article .sent-sketch img')
  await page.waitForFunction(() => document.querySelector('article .sent-sketch img')?.naturalWidth > 0)
  assert.equal(await page.locator('.with-sketch .caption').innerText(), 'CASE_P')
  await picture.click()
  await page.locator('.sketch-preview[open]').waitFor()
  await page.keyboard.press('Escape')
  await add('结束录制')
  assert.equal(await page.getByLabel('技能步骤').inputValue(), '1. CASE_P')
  await page.getByPlaceholder('技能名，例如 check-build').fill('studio-loopback')
  await page.getByPlaceholder('何时使用这个技能').fill('Use only for the synthetic test.')
  await page.getByText('保存', { exact: true }).click()
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert(readFileSync(join(home, 'skills/studio-loopback/SKILL.md'), 'utf8').includes('1. CASE_P'))
  await menu.click()
  await page.getByText('studio-loopback', { exact: true }).waitFor()
  await shot('additions')
  await page.getByText('studio-loopback', { exact: true }).click()
  await page.locator('.draft-badges').getByText('studio-loopback').waitFor()
  await input('S')
  await ok('S')
  // item/completed can precede turn/completed. The goal command is
  // available only once the native turn has actually released the chat.
  await page.locator('header .status.completed').waitFor()
  await add('目标')
  await page.getByLabel('目标内容').fill('CASE_G')
  await page.getByText('设置并开始', { exact: true }).click()
  await page.locator('.draft-badges').getByText('CASE_G').waitFor()
  await add('目标')
  await page.getByText('清除目标', { exact: true }).click()
  await page.locator('.draft-badges').waitFor({ state: 'hidden' })

  // Image-only turns must display the actual image and no fabricated caption.
  await add('绘图')
  await stroke(120, 150, 230, 130)
  await done.click()
  await page.getByTitle('发送', { exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('article .sent-sketch img')[1]?.naturalWidth > 0)
  const imageOnly = page.locator('.with-sketch').last()
  assert.equal(await imageOnly.locator('.caption').count(), 0)
  await imageOnly.locator('.delivery-status').waitFor({ state: 'hidden' })
  assert.equal(await imageOnly.innerText(), '')
  await ok('I')
  await shot('sent-sketch')
  const original = await picture.last().getAttribute('src')
  // Test actual native picker results, clipboard and DnD without reading
  // the system clipboard. The image must reach the model, not a path string.
  await open('混合附件')
  const file = join(project, '测试 文档.md'),
    img = join(project, '示例.png')
  writeFileSync(file, '# hello')
  writeFileSync(img, Buffer.from(png, 'base64'))
  await app.evaluate(
    ({ dialog }, filePaths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
    },
    [file, img]
  )
  await add(process.platform === 'darwin' ? '文件和文件夹' : '文件')
  await page.locator('.draft-media .media-file').waitFor()
  const paste = async (drop) =>
    page.evaluate(
      ({ png, drop }) => {
        const dt = new DataTransfer()
        dt.items.add(
          new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], drop ? '拖入.png' : '粘贴.png', {
            type: 'image/png'
          })
        )
        const event = drop
          ? new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
          : new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
        document.querySelector('footer textarea').dispatchEvent(event)
      },
      { png, drop }
    )
  await paste(false)
  await page.getByRole('button', { name: '移除 粘贴.png' }).waitFor()
  await paste(true)
  await page.getByRole('button', { name: '移除 拖入.png' }).click()
  await page.locator('.projects .session').filter({ hasText: '扫码登录' }).click()
  assert.equal(await page.locator('.draft-media').count(), 0)
  await page.locator('.projects .session').filter({ hasText: '混合附件' }).click()
  await page.locator('.draft-media img').first().click()
  await page.locator('.sketch-preview[open]').waitFor()
  await page.keyboard.press('Escape')
  await shot('attachments')
  await input('M')
  await ok('M')
  assert.equal(await page.locator('article .sent-media img').count(), 2)
  assert.equal(await page.locator('.draft-media').count(), 0)
  await page.locator('.media-sources').getByText('测试 文档.md').click()
  await shot('sent-attachments')
  await app.close()
  scanned = false
  // Reopen with the provider disconnected to exercise the history-only
  // path deterministically. Use only this fixture's private configuration.
  const localConfig = join(home, 'config.toml')
  const savedConfig = readFileSync(localConfig)
  writeFileSync(localConfig, '')
  await start()
  await page.evaluate(() => window.studio.invoke({ type: 'local' }))
  await page.locator('.session').filter({ hasText: '扫码登录' }).click()
  await page.locator('.projects .session').filter({ hasText: '混合附件' }).click()
  await page.waitForFunction(() => document.querySelectorAll('article .sent-media img')[1]?.naturalWidth > 0)
  assert.equal(await page.locator('article .sent-media .media-file').getAttribute('title'), file)
  await page.locator('.projects .session').filter({ hasText: '扫码登录' }).click()
  const restored = page.locator('article .sent-sketch img')
  await page.waitForFunction(() => document.querySelectorAll('article .sent-sketch img')[1]?.naturalWidth > 0)
  assert.equal(await restored.last().getAttribute('src'), original)
  await app.close()
  writeFileSync(localConfig, savedConfig)
  await start()
  await page.evaluate(() => window.studio.invoke({ type: 'local' }))
  await page.locator('.projects .session').filter({ hasText: '扫码登录' }).click()
  assert.equal(await page.getByTitle('审批方式').innerText(), '请求批准')
  // Use an isolated thread and mock model. No live or user-owned task is created.
  await open('自动化测试')
  await input('Z')
  const approvalCard = page.locator('.approval-card')
  await approvalCard.getByText('创建定时任务？').waitFor({ timeout: 60000 })
  assert.equal(await page.locator('.schedule-row').count(), 0)
  // An edited proposal must be the only saved version in this chat.
  await approvalCard.getByText('编辑任务').click()
  await approvalCard.locator('input[type=time]').fill('20:15')
  await shot('schedule-proposal')
  await approvalCard.getByText('确认创建').click()
  await ok('Z')
  const card = page.locator('.schedule-card')
  await card.getByText('打开').click()
  assert((await card.innerText()).includes('每天 20:15'))
  const panel = page.locator('.schedule-editor')
  await panel.getByRole('button', { name: '暂停', exact: true }).click()
  await card.getByText(/已暂停/).waitFor()
  await panel.locator('input[type=time]').fill('10:15')
  await panel.getByText('保存修改').click()
  await card.getByText(/每天 10:15/).waitFor()
  await card.getByText('打开').click()
  await panel.getByText('恢复', { exact: true }).click()
  await panel.getByText('暂停', { exact: true }).waitFor()
  await shot('schedule')
  await panel.getByText('立即运行').click()
  await ok('R')
  await panel.getByText('删除', { exact: true }).click()
  await panel.getByText('确认删除').click()
  await card.getByText('已删除').waitFor()
  await page.getByTitle('新建定时任务').click()
  await panel.getByPlaceholder('任务名称').fill('手动创建')
  await panel.locator('textarea').fill('CASE_R')
  await panel.getByLabel('重复方式').selectOption('interval')
  await panel.getByLabel('间隔数值').fill('2')
  await panel.getByText('创建任务').click()
  await page.locator('.schedule-row').getByText('每隔 2 小时').waitFor()
  await page.locator('.schedule-row').filter({ hasText: '手动创建' }).click()
  await panel.getByLabel('重复方式').selectOption('monthly')
  await panel.getByLabel('每月日期').selectOption('31')
  await panel.locator('input[type=time]').fill('09:30')
  await panel.getByText('保存修改').click()
  await page.locator('.schedule-row').getByText('每月 31 日 09:30').waitFor()
  await page.locator('.schedule-row').filter({ hasText: '手动创建' }).waitFor()
  await open('测试加速与重置')
  await page.getByTitle('模型和推理强度').click()
  const slider = page.getByRole('slider', { name: '推理强度' })
  const speed = page.getByRole('button', { name: '快速模式', exact: true })
  // The bundled default model advertises two extra task behaviors beyond max.
  const initial = await slider.inputValue()
  assert.equal(await page.locator('.effort-track i').count(), 5)
  await slider.press('Home')
  await slider.press('ArrowRight')
  await slider.press('ArrowRight')
  assert.equal(await slider.getAttribute('aria-valuetext'), '高')
  assert.equal(await slider.getAttribute('max'), '4')
  await slider.press(initial === '0' ? 'End' : 'Home')
  assert.notEqual(await slider.inputValue(), initial)
  await speed.hover()
  await speed.getByRole('tooltip').waitFor()
  await speed.click()
  await page.locator('.speed-toggle[aria-pressed=true]').waitFor()
  await page.getByRole('button', { name: '重置为默认' }).click()
  await page.locator('.speed-toggle[aria-pressed=false]').waitFor()
  assert.equal(await slider.inputValue(), initial)
  await speed.click()
  await page.locator('.speed-toggle[aria-pressed=true]').waitFor()
  await page.keyboard.press('Escape')
  await input('F')
  await ok('F')
  assert.equal(readFileSync(legacy, 'utf8'), 'ignored legacy fixture')
  // Fork an older reply, not the tip. Keep the original draft and later answer.
  const forkParent = page.locator('.projects .session').filter({ hasText: '扫码登录', hasNotText: '分支' }).first()
  await forkParent.click()
  await page.locator('footer textarea').fill('原会话草稿')
  // The timestamp belongs to the original answer, even when copied to a fork.
  const time = page.locator('.reply-footer:has(.reply-actions) time').first()
  await time.waitFor()
  assert.match(await time.innerText(), /^星期[日一二三四五六] \d{1,2}:\d{2}$/)
  const originalInstant = await time.getAttribute('datetime')
  assert(Number.isFinite(Date.parse(originalInstant)))
  await page.getByRole('button', { name: '更多回复操作' }).first().click()
  await page.getByText('分支到新聊天', { exact: true }).click()
  await page.locator('.session.selected').filter({ hasText: '扫码登录 · 分支' }).waitFor({ timeout: 90000 })
  assert.equal(await page.locator('footer textarea').inputValue(), '')
  await ok('B')
  assert.equal(await time.getAttribute('datetime'), originalInstant)
  assert.equal(await page.getByText('OK_D', { exact: true }).count(), 0)
  await input('Y')
  await ok('Y')
  await forkParent.click()
  await ok('D')
  assert.equal(await page.locator('footer textarea').inputValue(), '原会话草稿')
  assert.equal(await page.getByText('OK_Y', { exact: true }).count(), 0)
  console.log('GUI PASS')
}
test()
  .catch(async (e) => {
    console.error(e)
    process.exitCode = 1
    try {
      console.log((await page.locator('body').innerText({ timeout: 1200 })).slice(-580))
      await shot('failure')
    } catch {}
  })
  .finally(async () => {
    finishMessage()
    if (app) await app.close().catch(() => {})
    server.closeAllConnections()
    server.close()
  })
