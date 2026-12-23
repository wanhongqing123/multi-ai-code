import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { createHash } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { StudioLogin, installation, type Identity } from './auth'
import { CodexServer, type Json } from './codex'
import { connectIm } from './relay'
import { Studio, initial, type State } from './studio'
import type { Action, Login, Snapshot } from './types'

// Keep both application state and Codex homes separate from 2.x, the global
// CLI, and other owners. The userData override is only for development QA.
app.setName('MaiStudio')
const dir =
  !app.isPackaged && process.env.MAISTUDIO_TEST_DIR
    ? resolve(process.env.MAISTUDIO_TEST_DIR)
    : join(app.getPath('appData'), 'MaiStudio')
app.setPath('userData', dir)
if (!app.requestSingleInstanceLock()) {
  app.exit()
  process.exit(0)
}
mkdirSync(dir, { recursive: true, mode: 0o700 })
const device = installation(dir)
// A development-only local profile lets the connector be tested before the
// account service ships. Packaged builds cannot opt in through renderer IPC.
const localAllowed =
  !app.isPackaged && (!process.env.MAISTUDIO_AUTH_ORIGIN || !!process.env.MAISTUDIO_TEST_DIR)
let win: BrowserWindow
let studio: Studio | undefined, server: CodexServer | undefined
let login: Login = { status: 'offline' },
  problem = '',
  model = ''
let expires: NodeJS.Timeout | undefined
const picked = new Set<string>()
// Keep the login window compact. Preserve the user's workspace size on logout.
let workspaceSize = [1340, 840]
function sizeWindow(signedIn: boolean) {
  if (!win || win.isDestroyed() || win.isFullScreen()) return
  if (!signedIn) workspaceSize = win.getSize()
  win.setMinimumSize(signedIn ? 780 : 640, signedIn ? 600 : 430)
  win.setSize(signedIn ? workspaceSize[0] : 780, signedIn ? workspaceSize[1] : 480)
  win.center()
}
const auth = new StudioLogin(
  process.env.MAISTUDIO_AUTH_ORIGIN,
  device,
  hostname(),
  (l) => {
    login = l
    update()
  },
  activate
)

function update() {
  if (!win || win.isDestroyed()) return
  const snapshot: Snapshot = {
    deviceName: hostname(),
    login: studio ? undefined : { ...login, localAllowed: localAllowed && login.status === 'offline' },
    account: studio?.self.owner,
    device: studio?.self.device,
    connected: studio?.box.connected,
    models: studio?.models,
    problem,
    codex: model,
    threads: studio?.data.threads ?? [],
    contacts: studio?.box.contacts() ?? []
  }
  win.webContents.send('studio:update', snapshot)
}
function shutdown() {
  auth.stop()
  clearTimeout(expires)
  studio?.close()
  studio = undefined
  server = undefined
  model = ''
  problem = ''
  picked.clear()
}
function home(identity: Identity) {
  const hash = createHash('sha256')
    .update(JSON.stringify([identity.im ? 'cloud' : 'local', identity.owner, identity.device]))
    .digest('hex')
  return join(dir, 'profiles', hash)
}
function activate(identity: Identity) {
  shutdown()
  const root = home(identity)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const path = join(root, 'workspace.json')
  const data: State = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : initial()
  // A crash cannot leave a partially written session/receipt map.
  const active = new Studio(
    identity,
    data,
    (state) => {
      writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600 })
      renameSync(path + '.tmp', path)
    },
    update
  )
  studio = active
  sizeWindow(true)
  if (identity.im) {
    const expire = () => {
      if (studio !== active) return
      const remaining = identity.im!.expires - Date.now()
      if (remaining > 0) {
        expires = setTimeout(expire, Math.min(remaining, 86400000))
        return
      }
      shutdown()
      sizeWindow(false)
      login = { status: 'expired' }
      update()
    }
    expire()
    void connectIm(
      identity,
      (from, data) => {
        if (studio === active) active.box.receive(from, data)
      },
      (ready) => active.box.onlineChanged(ready)
    )
      .then((t) => active.box.attach(t))
      .catch(() => {
        if (studio === active) {
          problem = 'MaiChat 未连接，请重新扫码'
          update()
        }
      })
  }
  update()
  void connect(active)
}

// Fetch the provider's advertised options instead of hardcoding a model from the mockup.
async function catalog(client: CodexServer, active: Studio) {
  try {
    const result = await client.call('model/list', { limit: 100 })
    if (client !== server) return
    active.models = result.data
      .filter((m: Json) => !m.hidden)
      .map((m: Json) => ({
        id: m.model,
        label: m.displayName || m.model,
        defaultEffort: m.defaultReasoningEffort,
        efforts: m.supportedReasoningEfforts.map((e: Json) => e.reasoningEffort)
      }))
    update()
  } catch {
    /* A provider without a catalog can still use its default model. */
  }
}
async function connect(active: Studio) {
  if (server) return
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const runtime = app.isPackaged
    ? join(process.resourcesPath, 'codex')
    : join(app.getAppPath(), 'bin/aicli/studio', process.platform + '-' + process.arch)
  if (!existsSync(join(runtime, exe))) {
    problem = '未找到官方内核，请先构建 Codex'
    update()
    return
  }
  model = '连接中'
  problem = ''
  update()
  const client = new CodexServer(
    join(runtime, exe),
    join(home(active.self), 'codex'),
    (method, params, respond, id) => {
      if (studio !== active || server !== client) return
      if (method === 'account/login/completed' || method === 'account/updated') {
        if (method === 'account/login/completed' && params.success) {
          active.attach(client)
          void catalog(client, active)
        }
        if (method === 'account/login/completed' && !params.success) problem = 'Codex 登录未完成'
        else if (method === 'account/login/completed' || params.authMode) model = 'Codex 已连接'
        update()
      }
      active.receive(method, params, respond, id)
    },
    (reason) => {
      if (studio !== active || server !== client) return
      server = undefined
      model = ''
      problem = reason
      active.disconnect(reason)
      update()
    }
  )
  server = client
  try {
    await client.initialize()
    const r = await client.call('account/read', {})
    if (server !== client) return
    if (r.account || !r.requiresOpenaiAuth) {
      model = 'Codex 已连接'
      active.attach(client)
      void catalog(client, active)
    } else model = '登录 Codex'
    update()
  } catch {
    if (server === client) {
      client.close()
      server = undefined
      problem = '无法连接 Codex'
      model = ''
      update()
    }
  }
}

async function invoke(a: Action): Promise<string | undefined> {
  if (a.type === 'snapshot') {
    update()
    return
  }
  if (a.type === 'logout') {
    shutdown()
    sizeWindow(false)
    login = { status: 'offline' }
    void auth.start()
    return
  }
  if (!studio) {
    if (a.type === 'qr') {
      void auth.start()
      return
    }
    if (a.type === 'local' && localAllowed) {
      activate({ owner: '本地工作区', device })
      return
    }
    throw Error('请先登录')
  }
  const active = studio
  if (a.type === 'reconnect') {
    await connect(active)
    return
  }
  if (a.type === 'modelLogin') {
    if (!server) throw Error('未连接 Codex')
    const r = await server.call('account/login/start', { type: 'chatgpt' })
    if (active !== studio) return
    const url = new URL(r.authUrl)
    if (url.protocol !== 'https:' || !['auth.openai.com', 'chatgpt.com'].includes(url.hostname))
      throw Error('登录地址无效')
    await shell.openExternal(url.href)
    return
  }
  if (a.type === 'workspace') {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: homedir()
    })
    if (result.canceled || studio !== active) return
    const path = realpathSync(result.filePaths[0])
    picked.add(path)
    return path
  }
  if (a.type === 'create') {
    if (!picked.has(a.cwd) && !active.data.threads.some((t) => t.cwd === a.cwd))
      throw Error('请先选择项目文件夹')
    return active.create(a.cwd, a.name)
  }
  if ('id' in a) await active.handle(a)
}

app.on('second-instance', () => {
  win?.show()
  win?.focus()
})
app.on('before-quit', shutdown)
app.on('window-all-closed', () => app.quit())
app.whenReady().then(() => {
  const mac = process.platform === 'darwin'
  const icon = join(app.getAppPath(), 'build/icon-256.png')
  if (mac && existsSync(icon)) app.dock?.setIcon(icon)
  win = new BrowserWindow({
    width: 780,
    height: 480,
    minWidth: 640,
    minHeight: 430,
    show: false,
    icon,
    title: 'MaiStudio',
    titleBarStyle: mac ? 'hiddenInset' : 'default',
    ...(mac ? { trafficLightPosition: { x: 18, y: 24 } } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(import.meta.dirname, '../preload/preload.cjs')
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  ipcMain.handle('studio:action', (e, a: Action) => {
    if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame)
      throw Error('访问被拒绝')
    return invoke(a)
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => {
    if (!studio) void auth.start()
    else update()
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
})
