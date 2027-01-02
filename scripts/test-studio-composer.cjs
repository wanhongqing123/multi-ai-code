// Run after electron-vite build with electron scripts/test-studio-composer.cjs.
// Use the built renderer and preload, without signing in or touching any live session.
const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const root = join(__dirname, '..')
const temp = join(root, '.cache', 'maistudio')
fs.mkdirSync(temp, { recursive: true })
const dir = fs.mkdtempSync(join(temp, 'composer-'))
app.setPath('userData', dir)
const agents = [
  { id: 'antigravity', models: [], audio: true, sessionSettings: true },
  { id: 'codex', models: [{ id: 'gpt', label: 'GPT', audio: true, isDefault: true, efforts: [] }] }
]
const threads = agents.map(({ id }) => ({
  id, agent: id, name: 'mac-' + id, project: 'example', cwd: '/example', status: 'idle', items: [], prompts: []
}))
const state = { agents, threads, contacts: [], account: 'test', device: 'local', codex: 'ready' }
const settings = {
  model: { current: 'a', options: [{ value: 'a', name: 'Gemini A' }, { value: 'b', name: 'Gemini B' }] },
  effort: { current: 'high', options: ['low', 'high'].map(value => ({ value, name: value })) },
  mode: { current: 'default', options: ['default', 'plan'].map(value => ({ value, name: value })) },
  context: 37
}
const changes = []
ipcMain.handle('studio:action', ({ sender }, a) => {
  if (a.type === 'agentSetting') {
    assert.equal(a.id, 'antigravity')
    changes.push([a.key, a.value])
    if (a.key) settings[a.key].current = a.value
    state.settings = { antigravity: settings }
    sender.send('studio:update', state)
  }
  if (a.type === 'snapshot') sender.send('studio:update', state)
})

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1512, height: 940,
    webPreferences: { backgroundThrottling: false, preload: join(root, 'out/preload/preload.cjs') }
  })
  const wc = win.webContents
  await win.loadFile(join(root, 'out/renderer/index.html'))
  console.log(dir)
  // Wait for React to apply both the selected thread and the native snapshot.
  const measure = async (id, title, width) => {
    const get = selector => document.querySelector(selector)
    for (let n = 0; n < 150; n++) {
      const row = get('.projects .session .agent-mark.' + id)
      if (row && !row.closest('.selected')) row.closest('button').click()
      const bar = get('footer .toolbar')
      const button = bar?.querySelector('.round')
      if (innerWidth === width && get('header .agent-mark.' + id) && button?.title === title) {
        return {
          gap: bar.getBoundingClientRect().right - button.getBoundingClientRect().right,
          text: bar.innerText, mic: !!bar.querySelector('[aria-label="录制语音"]'),
          logo: !!get('.empty .agent-mark.' + id)
        }
      }
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    throw Error('Composer did not appear: ' + id + ' ' + title)
  }
  for (const width of [1512, 900]) {
    win.setSize(width, 940)
    for (const t of threads) {
      // Include the no-catalog fallback and a label longer than the available width.
      if (t.agent === 'antigravity' && width === 900) t.modelLabel = 'Gemini '.repeat(30)
      for (const status of ['idle', 'running']) {
        t.status = status
        wc.send('studio:update', state)
        const title = status === 'idle' ? '发送' : '停止'
        const args = [t.id, title, width].map(x => JSON.stringify(x)).join(',')
        const result = await wc.executeJavaScript('(' + measure.toString() + ')(' + args + ')')
        console.log(width, t.id, title, result)
        if (width === 1512 && status === 'idle')
          fs.writeFileSync(join(dir, t.id + '.png'), (await wc.capturePage()).toPNG())
        assert(Math.abs(result.gap) < 1, 'Send/stop must stay at the trailing edge')
        assert(!/Antigravity|Codex/.test(result.text))
        assert(result.mic && result.logo)
        if (t.agent === 'antigravity') assert(result.text.includes(t.modelLabel ? 'Gemini' : '默认模型'))
      }
    }
  }
  // Start with an empty chat and exercise both menus through the built preload.
  const t = threads[0]
  t.status = 'idle'
  wc.send('studio:update', state)
  await wc.executeJavaScript('(' + measure.toString() + ')("antigravity","发送",900)')
  const interact = async () => {
    const find = async (selector, text = '') => {
      for (let i = 0; i < 100; i++) {
        const found = [...document.querySelectorAll(selector)].find(el => el.innerText?.includes(text))
        if (found) return found
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
      throw Error('Missing ' + selector + ' ' + text)
    }
    const click = async (selector, text) => (await find(selector, text)).click()
    await click('.permissions > button')
    await click('.permissions .option', '计划模式')
    await find('.permissions > button', '计划模式')
    await find('.context[title="上下文已用 37%"]')
    await click('.model-picker > button', 'Gemini A')
    const slider = await find('.effort-track input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '0')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    await find('.model-picker > button', '低')
    await click('.change-model')
    await click('.model-list .option', 'Gemini B')
    await find('.model-picker > button', 'Gemini B')
  }
  await wc.executeJavaScript('(' + interact.toString() + ')()')
  assert.deepEqual(changes, [[undefined, undefined], ['mode', 'plan'], ['effort', 'low'], ['model', 'b']])
  console.log('Native mode, effort, context and model controls passed')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
