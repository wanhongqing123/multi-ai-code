// Run after the production build with node_modules/.bin/electron scripts/test-studio-performance.cjs 300.
// A synthetic workspace through the production preload exercises the IPC clone,
// React commit and scroll handlers without opening user sessions or starting Codex.
// Timings are median and p95, not machine-independent pass/fail thresholds.
const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('node:path')
const fs = require('node:fs')
const root = join(__dirname, '..')
const temp = join(root, '.cache', 'maistudio')
fs.mkdirSync(temp, { recursive: true })
app.setPath('userData', fs.mkdtempSync(join(temp, 'perf-')))
const count = Number(process.argv[2] || 100)
if (!Number.isInteger(count) || count < 50 || count > 2000) throw Error('Expected 50 to 2000 turns')
const thread = {
  id: 'current',
  threadId: 't',
  name: '长会话',
  cwd: '/sample',
  project: 'sample',
  task: '检查记录',
  updated: 1,
  status: 'running',
  run: { jobId: 'active', startedAt: Date.now() },
  prompts: [],
  items: []
}
const state = {
  codex: 'ready',
  device: 'd',
  account: 'test',
  contacts: [],
  deviceName: 'local',
  fullScreen: false,
  threads: [
    thread,
    { ...thread, id: 'other', threadId: 'o', items: [], name: '其他会话', status: 'idle', run: undefined }
  ]
}
for (let i = 0; i < count; i++) {
  const jobId = 'j' + i,
    common = { jobId, turnId: jobId, status: 'completed', source: 'codex' }
  thread.items.push(
    { ...common, id: jobId, kind: 'user', text: '查看文件变更 ' + i, source: 'local', status: '' },
    { ...common, id: jobId + '/cmd', kind: 'command', title: 'git diff --stat', text: 'test'.repeat(200) },
    {
      ...common,
      id: jobId + '/a',
      kind: 'assistant',
      phase: 'final_answer',
      timestamp: Date.now() - (count - i) * 60000,
      turnDurationMs: 2300,
      text:
        '**验证结果 ' +
        i +
        '**\n\n- 打包测试通过\n- 一条较长的消息用于测试界面的输入响应。\n\n' +
        '| 文件 | 修改 |\n|---|---|\n| 文件名 | 新增 |\n| 说明 | 修改 |\n\n' +
        '```ts\nfunction foo() { return 1 }\n```'
    }
  )
}
thread.items.push({ id: 'active', jobId: 'active', kind: 'user', text: '你好' })
let win
ipcMain.handle('studio:action', (e, a) => {
  if (a.type === 'snapshot' || a.type === 'profile') {
    if (a.type === 'profile') {
      thread.updated++
      if (a.cmd === 'append')
        thread.items.push({
          id: 'active/' + a.i,
          jobId: 'active',
          source: 'codex',
          kind: 'assistant',
          phase: 'commentary',
          status: 'completed',
          text: '进度 **' + a.i + '**'
        })
    }
    win.webContents.send('studio:update', state)
  }
})
app
  .whenReady()
  .then(async () => {
    win = new BrowserWindow({
      show: false,
      width: 1400,
      height: 900,
      webPreferences: { backgroundThrottling: false, preload: join(root, 'out/preload/preload.cjs') }
    })
    const wc = win.webContents
    wc.on('console-message', (_, l, m) => {
      if (l > 1) console.log(String(m).slice(0, 130))
    })
    await win.loadFile(join(root, 'out/renderer/index.html'))
    // This callback runs inside the isolated renderer, without Node access.
    const run = async () => {
      const $ = (s) => document.querySelector(s),
        next = () => new Promise((r) => requestAnimationFrame(() => r(performance.now())))
      async function wait(fn) {
        for (let i = 0; i < 240; i++) {
          if (fn()) return
          await next()
        }
        throw Error(document.body.innerText.slice(-180))
      }
      await wait(() => $('.projects .session'))
      $('.projects .session').click()
      await wait(() => $('article .prose'))
      const el = $('footer textarea'),
        panel = $('.stream')
      el.focus()
      const stats = {},
        record = (key, data) => {
          data.sort((a, b) => a - b)
          stats[key] = [data[Math.floor(data.length / 2)], data[Math.floor(data.length * 0.95)]].map(
            (n) => +n.toFixed(1)
          )
        }
      for (let i = 0; i < 6; i++) await next()
      const type = [],
        rect = Element.prototype.getBoundingClientRect
      let reads = 0
      Element.prototype.getBoundingClientRect = function () {
        if (this.classList.contains('bubble')) reads++
        return rect.call(this)
      }
      // Native editing includes the controlled textarea's synchronous React work.
      for (let i = 0; i < 13; i++) {
        await next()
        const start = performance.now()
        document.execCommand('insertText', false, '字')
        if (i) type.push(performance.now() - start)
      }
      record('inputMs', type)
      if (el.value !== '字'.repeat(13)) throw Error('draft')
      panel.scrollTop = 0
      await next()
      await next()
      const scroll = [],
        update = []
      reads = 0
      for (let i = 1; i <= 36; i++) {
        const t = performance.now()
        panel.scrollTop = (panel.scrollHeight * (i <= 18 ? i : 36 - i)) / 24
        scroll.push((await next()) - t)
      }
      stats.scrollReads = reads
      Element.prototype.getBoundingClientRect = rect
      const users = document.querySelectorAll('article .bubble').length
      if (!reads || reads > 40 * Math.ceil(Math.log2(users + 1)))
        throw Error('Unexpected navigation measurement count')
      await wait(
        () => $('.message-rail [aria-current=true]')?.getAttribute('aria-label') === '跳到第 1 条消息'
      )
      const details = $('article .turn-work')
      details.open = true
      await next()
      record('scrollMs', scroll)
      await next()
      // Appending commentary must neither duplicate nor remount historical clocks.
      const clocks = document.querySelectorAll('article .reply-footer time')
      if (clocks.length !== users - 1) throw Error('Missing reply timestamp')
      const n = document.querySelectorAll('article .prose').length
      for (let i = 0; i < 10; i++) {
        const start = performance.now()
        await window.studio.invoke({ type: 'profile', cmd: 'append', i })
        await wait(() => document.querySelectorAll('article .prose').length === n + i + 1)
        update.push(performance.now() - start)
      }
      record('appendMs', update)
      const current = document.querySelectorAll('article .reply-footer time')
      if (current.length !== clocks.length || [...clocks].some((el, i) => el !== current[i]))
        throw Error('Unexpected reply timestamp update')
      if (!details.open || !details.isConnected) throw Error('Disclosure reset by update')
      if (panel.scrollTop > 1 || el.value !== '字'.repeat(13)) throw Error('scroll or draft lost')
      panel.scrollTop = panel.scrollHeight
      await next()
      await next()
      await window.studio.invoke({ type: 'profile', cmd: 'append', i: 10 })
      await wait(() => document.querySelectorAll('article .prose').length === n + 11)
      await next()
      await next()
      stats.bottomGap = panel.scrollHeight - panel.scrollTop - panel.clientHeight
      if (Math.abs(stats.bottomGap) > 1) throw Error('Lost bottom anchor')
      await wait(
        () =>
          $('.message-rail [aria-current=true]')?.getAttribute('aria-label') === '跳到第 ' + users + ' 条消息'
      )
      if ($('.thinking')?.innerText !== '正在思考') throw Error('Missing wait indicator')
      return stats
    }
    console.log(JSON.stringify({ count, ...(await wc.executeJavaScript('(' + run.toString() + ')()')) }))
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
