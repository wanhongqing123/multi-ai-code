import { openDeliveryLog, flushDeliveryLog } from './deliveryLog'
import { mkdtemp, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import { imageInput, pickLocal, readRegular } from './attachments'
import { canOpenDocument, replyTarget, workspaceFile } from './replyFiles'
import { imageMime } from '../remote-im/attachment'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, safeStorage, shell } from 'electron'
import { replyWebUrl } from '../util/externalUrl'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { StudioLogin, installation, type Identity } from './auth'
import { StudioPreferences } from './preferences'
import { StudioRenewal } from './renewal'
import { CodexServer, type Json } from './codex'
import { QuotaMonitor } from './quota'
import { CodexAccess } from './access'
import { startupRoute, workstation } from './workstationFactory'
import type { WorkstationChannel, WorkstationIdentity } from './workstation'
import { confirmFullAccess, dismissFullAccess } from './fullAccess'
import { saveSkill } from './additions'
import { Studio } from './studio'
import { StudioDatabase } from './database'
import type { Action, Login, OwnerProfile, Snapshot } from './types'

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
openDeliveryLog(dir, app.getVersion())
app.on('will-quit', flushDeliveryLog)
const device = installation(dir)
// A development-only local profile lets the connector be tested before the
// account service ships. Packaged builds cannot opt in through renderer IPC.
const isolated = !app.isPackaged && !!process.env.MAISTUDIO_TEST_DIR
const authOrigin =
  process.env.MAISTUDIO_AUTH_ORIGIN || (app.isPackaged ? 'https://ichat.life/api' : undefined)
const localAllowed = !app.isPackaged && (!authOrigin || isolated)
let win: BrowserWindow
let storage: StudioDatabase | undefined
let studio: Studio | undefined, server: CodexServer | undefined
let login: Login = { status: 'offline' },
  problem = ''
let access: CodexAccess | undefined
let workspaceVisible = false
const route = startupRoute(process.env.MAISTUDIO_IM_TRANSPORT)
let channel: WorkstationChannel | undefined
let imStarted = false
let ownerProfile: OwnerProfile | undefined
const preferences = new StudioPreferences(
  join(dir, 'protected'), JSON.stringify([authOrigin, device, route]), safeStorage
)
const picked = new Set<string>()
const quota = new QuotaMonitor(update)
// Keep the login window compact. Preserve the user's workspace size on logout.
let workspaceSize = [1340, 840]
function sizeWindow(signedIn: boolean) {
  if (!win || win.isDestroyed() || signedIn === workspaceVisible) return
  workspaceVisible = signedIn
  if (win.isFullScreen()) return
  if (!signedIn) workspaceSize = win.getSize()
  win.setMinimumSize(signedIn ? 780 : 640, signedIn ? 600 : 430)
  win.setSize(signedIn ? workspaceSize[0] : 780, signedIn ? workspaceSize[1] : 480)
  win.center()
}
const auth = new StudioLogin(
  authOrigin,
  device,
  hostname(),
  (l) => {
    login = l
    update()
  },
  identity => renewal.signedIn(identity),
  // Route QR request, polling and cancellation through the same system
  // network settings as Electron. Never retry a one-time claim on another path.
  (url, init) => net.fetch(url, init),
  route
)

const renewal = new StudioRenewal(auth, preferences, refreshWorkspace, status => {
  shutdown()
  sizeWindow(false)
  login = { status }
  update()
})

// A renewed token must not tear down Codex, approvals, running turns or
// the SQLite outbox. Only the authenticated transport has to be replaced.
function refreshWorkspace(identity: Identity) {
  const active = studio
  if (!active) return activate(identity)
  const current = active.self.im
  if (!current || !authOrigin || !identity.im || active.self.owner !== identity.owner ||
      active.self.device !== identity.device || current.grant_id !== identity.im.grant_id) return
  const next = workstation(route, authOrigin, identity, home(identity), (url, init) => net.fetch(url, init))
  channel = next
  imStarted = false
  active.box.detach()
  current.expires = identity.im.expires
  active.box.updatePeers(identity.im.peers, identity.im.grants)
  if (access?.phase === 'ready') startIm(active)
  update()
}

function update() {
  if (!win || win.isDestroyed()) return
  const ready = access?.phase === 'ready' ? studio : undefined
  if (!ready) dismissFullAccess()
  const snapshot: Snapshot = {
    fullScreen: win.isFullScreen(),
    codexHome: ready ? join(home(ready.self), 'codex') : undefined,
    deviceName: hostname(),
    login: studio ? undefined : { ...login, localAllowed: localAllowed && login.status === 'offline' },
    account: studio?.self.owner,
    ownerProfile: ready ? ownerProfile : undefined,
    device: studio?.self.device,
    connected: studio?.box.connected,
    retrying: ready ? Object.fromEntries(ready.retrying) : undefined,
    models: ready?.models,
    weekly: ready ? quota.value : undefined,
    modelChanges: ready && Object.fromEntries(ready.data.threads.map(({ id }) => [id, ready.modelChange(id)])),
    approvals: ready
      ? Object.fromEntries(ready.data.threads.map(({ id }) => [id, ready.approvalFor(id)]))
      : undefined,
    problem: access?.error || problem,
    codex: access?.phase ?? 'disconnected',
    threads: ready?.data.threads ?? [],
    contacts: ready?.box.contacts() ?? []
  }
  win.webContents.send('studio:update', snapshot)
}
function shutdown() {
  dismissFullAccess()
  quota.reset()
  auth.stop()
  access?.close()
  access = undefined
  imStarted = false
  channel = undefined
  ownerProfile = undefined
  server?.close()
  try {
    studio?.close()
  } finally {
    storage?.close()
    storage = undefined
  }
  studio = undefined
  server = undefined
  problem = ''
  picked.clear()
}
function home(identity: WorkstationIdentity) {
  const hash = createHash('sha256')
    .update(JSON.stringify([identity.im ? 'cloud' : 'local', identity.owner, identity.device]))
    .digest('hex')
  return join(dir, 'profiles', hash)
}
function activate(identity: Identity) {
  shutdown()
  // Each installation/owner pair opens a new Studio schema. Never import
  // legacy workspace snapshots, Codex rollouts, or another account's mailbox.
  const db = new StudioDatabase(home(identity))
  let active: Studio
  try {
    if (identity.im && authOrigin) {
      channel = workstation(route, authOrigin, identity, home(identity), (url, init) => net.fetch(url, init))
    }
    active = new Studio(
      channel?.identity ?? { owner: identity.owner, device: identity.device },
      db.load(),
      (state, writes) => db.save(state, writes),
      update,
      // A login recheck can temporarily close the gate without disconnecting the server.
      () => studio === active && access?.phase === 'ready',
      async (thread, name) => {
        // An assistant suggestion is not a grant to upload. Freeze its
        // bytes before asking, so consent never applies to a replacement.
        if (name !== undefined) {
          const path = await workspaceFile(thread.cwd, name)
          const data = await readRegular(path)
          if (active !== studio || access?.phase !== 'ready') throw Error('请求已失效')
          const answer = await dialog.showMessageBox(win, {
            type: 'question',
            message: '发送到本人 MaiChat 手机？',
            detail: [thread.name, path, data.length.toLocaleString() + ' 字节'].join('\n'),
            buttons: ['取消', '发送到手机'],
            defaultId: 0,
            cancelId: 0,
            noLink: true
          })
          if (answer.response === 1 && active === studio && access?.phase === 'ready') return { path, data }
          return
        }
        const result = await dialog.showOpenDialog(win, {
          title: '发送到 MaiChat 手机 · ' + thread.name,
          buttonLabel: '发送到手机',
          message: '将所选文件发送至当前账号的 MaiChat 手机会话。',
          defaultPath: thread.cwd,
          properties: ['openFile']
        })
        if (!result.canceled && active === studio && access?.phase === 'ready') return result.filePaths[0]
      },
      preferences
    )
  } catch (error) {
    db.close()
    throw error
  }
  studio = active
  storage = db
  if (studio === active) void connect(active)
}

function startIm(active: Studio) {
  if (!channel || imStarted) return
  imStarted = true
  const source = channel
  const current = () => studio === active && channel === source
  const transport = source.subscribe({
    readCommand: target => current() ? active.readCommand(target) : undefined,
    profile(value) {
      if (!current()) return
      ownerProfile = value
      update()
    },
    online: ready => {
      if (!current()) return
      if (active.self.im?.transport === 'maiim') renewal.connection(ready)
      active.box.onlineChanged(ready)
    },
    roster: (peers, grants) => { if (current()) active.box.updatePeers(peers, grants) },
    expired: () => {
      if (current()) renewal.expired()
    },
    receive(from, data, file) {
      // Leave delivery unacknowledged if Codex needs a fresh sign-in.
      if (!current() || access?.phase !== 'ready') throw Error('工作区暂不可用')
      return active.box.receive(from, data, file)
    }
  })
  active.box.attach(transport)
}

// The multiplier comes from the catalog and varies by model. Do not infer
// availability or a speed promise from a particular model's display name.
function fastSpeed(m: Json) {
  const tier = m.serviceTiers?.find((t: Json) => t.id === 'priority')
  if (!tier && (m.serviceTiers != null || !m.additionalSpeedTiers?.includes('fast'))) return
  const multiplier = tier?.description?.match(/(\d+(?:\.\d+)?)\s*(?:x|×|倍)/i)?.[1]
  return multiplier ? multiplier + ' 倍速度' : '快速模式'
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
        isDefault: m.isDefault,
        audio: Array.isArray(m.inputModalities) && m.inputModalities.includes('audio'),
        // Keep the provider ID intact when formatting the display name.
        label: (m.displayName || m.model).replace(/^(GPT-[0-9.]+)-(?=[A-Za-z])/, '$1 '),
        fastSpeed: fastSpeed(m),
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
  problem = ''
  const client = new CodexServer(
    join(runtime, exe),
    join(home(active.self), 'codex'),
    (method, params, respond, id) => {
      if (studio !== active || server !== client) return
      if (method === 'account/updated') quota.reset()
      if (method === 'account/rateLimits/updated') quota.push(params.rateLimits)
      access?.notify(method, params)
      active.receive(method, params, respond, id)
    },
    (reason) => {
      if (studio !== active || server !== client) return
      quota.reset()
      access?.close()
      access = undefined
      server = undefined
      problem = reason
      active.disconnect(reason)
      sizeWindow(false)
      update()
    }
  )
  server = client
  let attached = false
  const gate = new CodexAccess(
    client,
    () => {
      if (server !== client || active !== studio) return
      if (gate.phase === 'ready') quota.reset(client)
      else quota.reset()
      if (gate.phase === 'ready' && !attached) {
        attached = true
        active.attach(client, catalog(client, active))
        startIm(active)
        sizeWindow(true)
      } else if (gate.phase === 'required' && attached) {
        attached = false
        active.disconnect('Codex 登录已失效')
        sizeWindow(false)
      }
      update()
    },
    (url) => shell.openExternal(url)
  )
  access = gate
  update()
  try {
    await client.initialize(app.getVersion())
    if (server === client) await gate.start()
  } catch {
    if (server === client) {
      gate.close()
      access = undefined
      client.close()
      server = undefined
      problem = '无法连接 Codex'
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
    renewal.logout()
    shutdown()
    sizeWindow(false)
    login = { status: 'offline' }
    void auth.start()
    return
  }
  if (!studio) {
    if (a.type === 'qr') {
      renewal.logout()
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
    await access?.login()
    return
  }
  if (a.type === 'cancelModelLogin') {
    await access?.cancel()
    return
  }
  // UI readiness is not an authorization boundary. Reject all work while
  // the account is unknown, including calls from a stale renderer snapshot.
  if (access?.phase !== 'ready') throw Error('请先登录 Codex')
  if (a.type === 'replyFile') {
    const thread = active.thread(a.id)
    const name = replyTarget(thread, a.message, a.href)
    if (a.operation === 'share') return (await active.share(thread, undefined, name)) ? 'sent' : 'cancelled'
    const path = await workspaceFile(thread.cwd, name)
    if (a.operation === 'preview') {
      // Only validated raster images become data URLs. Neither file URLs
      // nor signed object addresses are exposed to the renderer.
      if (!imageMime(basename(path))) throw Error('不支持的图片类型')
      const image = imageInput(basename(path), await readRegular(path))
      if (studio === active && access?.phase === 'ready') return image.url
      return
    }
    if (a.operation !== 'open' || studio !== active || access?.phase !== 'ready') throw Error('请求已失效')
    if (!canOpenDocument(path)) shell.showItemInFolder(path)
    else if (await shell.openPath(path)) throw Error('无法打开该文件')
    return
  }
  if (a.type === 'openReplyLink') {
    // Recheck IPC input here before handing it to the OS. Keep private URLs
    // out of error messages and never navigate the conversation window.
    const url = replyWebUrl(a.url)
    if (!url) throw Error('仅支持 HTTP 和 HTTPS 网页链接')
    try {
      await shell.openExternal(url)
    } catch {
      throw Error('浏览器打开失败，请右键复制链接地址')
    }
    return
  }
  if (a.type === 'audio') {
    active.thread(a.id)
    if (!Number.isInteger(a.index) || a.index < 0 || a.index >= 12) throw Error('语音不存在')
    return storage!.audio(a.id, a.message, a.index)
  }
  if (a.type === 'picture') {
    active.thread(a.id)
    return storage!.picture(a.id, a.message, a.index)
  }
  if (a.type === 'sketch') {
    // Only host-created local message IDs may address this profile's private drawings.
    const item = active.thread(a.id).items.find((x) => x.id === a.message && x.kind === 'user' && x.sketch)
    if (!item || !/^[a-f0-9-]{36}$/.test(item.id)) throw Error('草图不存在')
    return storage!.sketch(a.id, item.id)
  }
  if (a.type === 'refreshQuota') {
    await quota.refresh()
    return
  }
  // Only a deliberate click in the separate host-owned view may elevate
  // the exact local session shown in the prompt. Reject stale login changes.
  if (a.type === 'approvalMode' && a.mode === 'full') {
    const target = active.thread(a.id)
    const name = target.name
    const current = access
    const change = active.fullAccessChange(target)
    const decision = await confirmFullAccess(win, name, change.effect)
    if (
      !decision ||
      studio !== active ||
      access !== current ||
      access.phase !== 'ready' ||
      target.name !== name ||
      active.thread(a.id) !== target
    )
      return
    await change.confirm()
    return
  }
  if (a.type === 'openCodexHome') {
    const error = await shell.openPath(join(home(active.self), 'codex'))
    if (error) throw Error('无法打开 Codex 目录')
    return
  }
  if (a.type === 'branch') {
    // Only query a known workspace, never a directory supplied by the renderer.
    const { cwd } = active.thread(a.id)
    return new Promise((resolveName) =>
      execFile(
        'git',
        ['branch', '--show-current'],
        { cwd, timeout: 2500, windowsHide: true, encoding: 'utf8' },
        (error, out) =>
          resolveName(!error && studio === active && access?.phase === 'ready' ? out.trim() : undefined)
      )
    )
  }
  if (a.type === 'catalog') {
    const result = await active.catalog(active.thread(a.id))
    if (active === studio && access?.phase === 'ready') return JSON.stringify(result)
    return
  }
  if (a.type === 'saveSkill') {
    active.thread(a.id)
    await saveSkill(join(home(active.self), 'codex'), a.name, a.description, a.steps)
    return
  }
  if (a.type === 'captureWindow') {
    active.thread(a.id)
    if (process.platform !== 'darwin') throw Error('请粘贴系统截图')
    // macOS owns the interactive picker. Escape discards the draft. The
    // temporary file is removed even if the user logs out during capture.
    const temp = await mkdtemp(join(app.getPath('temp'), 'studio-capture-'))
    try {
      const image = join(temp, '窗口截图.png')
      try {
        await promisify(execFile)('/usr/sbin/screencapture', ['-iW', '-t', 'png', image])
      } catch (e) {
        if ((e as { code?: number }).code === 1 && !existsSync(image)) return
        throw Error('截屏失败，请检查系统录屏权限或粘贴截图')
      }
      if (!existsSync(image)) return
      const files = await pickLocal([image])
      if (studio === active && access?.phase === 'ready') return JSON.stringify(files)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  }
  if (a.type === 'reference') {
    const { cwd } = active.thread(a.id)
    // Windows uses separate file and folder dialogs. macOS supports both together.
    const properties: Electron.OpenDialogOptions['properties'] = ['multiSelections']
    if (process.platform === 'darwin' || !a.folder) properties.push('openFile')
    if (process.platform === 'darwin' || a.folder) properties.push('openDirectory')
    const result = await dialog.showOpenDialog(win, { properties, defaultPath: cwd })
    if (!result.canceled && active === studio && access?.phase === 'ready') {
      const files = await pickLocal(result.filePaths)
      if (active === studio && access?.phase === 'ready') return JSON.stringify(files)
    }
    return
  }
  if (a.type === 'workspace') {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: homedir()
    })
    if (result.canceled || studio !== active || access?.phase !== 'ready') return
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
app.on('before-quit', () => {
  renewal.stop()
  shutdown()
})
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
  win.on('enter-full-screen', update)
  win.on('leave-full-screen', update)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // A named link can hide a long dashboard URL. Copy the destination
  // directly without opening it or copying the surrounding Markdown.
  win.webContents.on('context-menu', (_, params) => {
    const url = replyWebUrl(params.linkURL)
    if (!url) return
    Menu.buildFromTemplate([{ label: '复制链接地址', click: () => clipboard.writeText(url) }]).popup({ window: win })
  })
  ipcMain.handle('studio:action', (e, a: Action) => {
    if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) throw Error('访问被拒绝')
    return invoke(a)
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => {
    if (studio) update()
    else if (route !== 'maiim' || !authOrigin || !renewal.restore()) void auth.start()
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
})
