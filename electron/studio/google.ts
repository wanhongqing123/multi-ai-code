import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { localAntigravity } from './localAntigravity'
import { Antigravity } from './antigravity'
import type { GoogleStatus } from './types'
import type { Studio } from './studio'

// Pin the ACP registry archive, including its build number. The installer
// never executes a remote install script or changes the user's PATH.
const build = '1.6.2-5702762789470208'
const binaries: Record<string, [string, string]> = {
  'win32-x64': ['windows-x64/cli_windows_x64.exe',
    '3f01a04dff7563f0d88090016de55a3efcbc30fce91b129b0e74565474eb1054'],
  'win32-arm64': ['windows-arm/cli_windows_arm64.exe',
    'ca742caff430143c711c7d8742351ec5a40683a6160f6b9649d47fb36ccc8e3e'],
  'darwin-arm64': ['darwin-arm/cli_mac_arm64.tar.gz',
    '4efcdc73c64d8b4021f0eab2b448da902fad8d7398c632fc32de66964e82e59a'],
  'darwin-x64': ['darwin-x64/cli_mac_x64.tar.gz',
    'a721cb3281d1e503a5e176f2ad6747f163e4a9c89b2293fcc5b2105f1967c2e3']
}
const platform = process.platform + '-' + process.arch
const binary = binaries[platform]
const mac = process.platform === 'darwin'

async function verify(path: string, signal: AbortSignal) {
  const hash = createHash('sha256')
  for await (const data of createReadStream(path, { signal })) hash.update(data)
  return hash.digest('hex') === binary[1]
}

export class GoogleConnection {
  private pending?: AbortController
  private client?: Antigravity
  private exe: string
  private archive: string
  private local?: string
  status: GoogleStatus

  constructor(private studio: Studio, private home: string, private publish: () => void,
    private fetchFile: (url: string, signal: AbortSignal) => Promise<Response>) {
    const dir = join(home, build, platform)
    this.exe = join(dir, mac ? 'antigravity' : 'agy.exe')
    this.archive = mac ? join(dir, 'cli.tar.gz') : this.exe
    // The first snapshot can arrive before connect(false) begins.
    const installed = existsSync(this.archive)
    this.status = { phase: !binary ? 'unsupported' : mac && !installed ? 'detecting' : 'idle', installed,
      size: platform === 'win32-x64' ? '约 333 MB' : undefined }
  }

  private set(phase: GoogleStatus['phase'], error?: string, progress?: number) {
    this.status = { ...this.status, phase, installed: !!this.local || existsSync(this.archive), error, progress }
    this.publish()
  }

  private async install(signal: AbortSignal, interactive: boolean) {
    const dir = join(this.home, build, platform)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = await mkdtemp(join(dir, 'install-'))
    try {
      if (!existsSync(this.archive) || !await verify(this.archive, signal)) {
        signal.throwIfAborted()
        if (!interactive) throw Error('digest')
        this.set('downloading', undefined, 0)
        const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/' + build + '/' + binary[0]
        const response = await this.fetchFile(url, signal)
        if (!response.ok || !response.body) throw Error('download')
        const reader = response.body.getReader()
        const size = Number(response.headers.get('content-length'))
        const path = join(tmp, 'payload')
        const file = await open(path, 'wx', 0o600)
        let bytes = 0
        try {
          for (;;) {
            const { done, value } = await reader.read()
            signal.throwIfAborted()
            if (done) break
            bytes += value.length
            if (bytes > 600 * 1024 * 1024) throw Error('size')
            await file.writeFile(value)
            const progress = size > 0 ? Math.min(99, Math.floor(bytes * 100 / size)) : undefined
            if (progress !== this.status.progress && !signal.aborted) this.set('downloading', undefined, progress)
          }
        } finally { await file.close() }
        if (!await verify(path, signal)) throw Error('digest')
        signal.throwIfAborted()
        await rename(path, this.archive)
      }
      // Re-extract from the verified archive on macOS, never from a partial download.
      if (mac) {
        await promisify(execFile)('/usr/bin/tar', ['-xzf', this.archive, '-C', tmp, './antigravity'], { signal })
        await chmod(join(tmp, 'antigravity'), 0o700)
        signal.throwIfAborted()
        await rename(join(tmp, 'antigravity'), this.exe)
      }
    } finally { await rm(tmp, { recursive: true, force: true }) }
  }

  async connect(interactive: boolean) {
    if (!binary || this.pending || this.client || (!mac && !interactive && !this.status.installed)) return
    const request = this.pending = new AbortController()
    const { signal } = request
    try {
      // Prefer the managed build when present. Recheck the signed executable
      // on each connect because Homebrew upgrades replace its versioned path.
      if (mac && !existsSync(this.archive)) {
        const wasInstalled = this.status.installed
        this.set('detecting')
        const local = await localAntigravity(signal)
        signal.throwIfAborted()
        this.local = local
        // A click on Connect must never silently turn into a download.
        // Discovery alone must not start a new profile or a login flow.
        if ((wasInstalled && !local) || (!interactive && (!local || !existsSync(this.home)))) {
          this.set('idle')
          return
        }
      } else this.local = undefined
      this.set('checking')
      signal.throwIfAborted()
      if (this.local) await mkdir(this.home, { recursive: true, mode: 0o700 })
      else await this.install(signal, interactive)
      signal.throwIfAborted()
      this.set('checking')
      const client: Antigravity = new Antigravity(this.local ?? this.exe, this.home, reason => {
        if (this.client !== client) return
        this.client = undefined
        if (client.events) this.studio.disconnect(reason, client.id)
        this.set('idle', reason)
      })
      this.client = client
      if (!await client.check()) {
        signal.throwIfAborted()
        if (!interactive) {
          client.close()
          this.client = undefined
          this.set('idle')
          return
        }
        this.set('authorizing')
        await client.login()
      }
      if (this.client !== client || signal.aborted) return
      client.events = this.studio.attachAgent(client)
      this.set('ready')
    } catch {
      if (signal.aborted) return
      this.client?.close()
      this.client = undefined
      this.set('idle', this.status.installed ? '连接失败，请重试' : '安装失败，请检查网络后重试')
    } finally {
      if (this.pending === request) this.pending = undefined
    }
  }

  close() {
    this.pending?.abort()
    this.pending = undefined
    this.client?.close()
    this.client = undefined
  }

  cancel() {
    if (!this.pending || this.status.phase === 'ready') return
    this.close()
    this.set('idle')
  }
}
