import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validId, validRefresh, type Renewal } from './auth'
import type { ApprovalMode, Thread } from './types'

type Protection = Pick<typeof import('electron').safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString' | 'getSelectedStorageBackend'>

// Only the main process can read these records. Do not take an approval
// from an imported workspace, transcript, remote packet or model argument.
export class StudioPreferences {
  constructor(private root: string, private scope: string, private protection: Protection) {}
  private path(key: string) {
    return join(this.root, createHash('sha256').update(JSON.stringify([this.scope, key])).digest('hex'))
  }
  private supported() {
    return this.protection.isEncryptionAvailable() &&
      (process.platform !== 'linux' || this.protection.getSelectedStorageBackend() !== 'basic_text')
  }
  private read(key: string) {
    try {
      const content = readFileSync(this.path(key))
      if (!this.supported()) return
      const saved = JSON.parse(this.protection.decryptString(content))
      if (saved.scope === this.scope && saved.key === key) return saved.value
    } catch {
      // Missing, corrupt or foreign records never confer access.
    }
  }
  private write(key: string, value: unknown) {
    const path = this.path(key)
    if (value === undefined) return rmSync(path, { force: true })
    if (!this.supported()) throw Error('系统安全存储不可用')
    const bytes = this.protection.encryptString(JSON.stringify({ scope: this.scope, key, value }))
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const tmp = path + '.' + randomUUID()
    try {
      writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
      renameSync(tmp, path)
    } finally {
      rmSync(tmp, { force: true })
    }
  }
  login(): Renewal | undefined {
    const record = this.read('login')
    if (record && validRefresh(record.token) && [record.owner, record.grant, record.self, record.human].every(validId))
      return record
  }
  remember(record?: Renewal) {
    this.write('login', record)
  }
  // Bind the approval to the original installation, owner, session and
  // folder. If the project changes, require a new local confirmation.
  private session(owner: string, thread: Thread) {
    return JSON.stringify([owner, thread.id, thread.cwd])
  }
  restore(owner: string, threads: Thread[]) {
    const choices = new Map<string, ApprovalMode>()
    for (const thread of threads) {
      const mode = this.read(this.session(owner, thread))
      if (mode === 'full' || mode === 'review') choices.set(thread.id, mode)
    }
    return choices
  }
  select(owner: string, thread: Thread, mode: ApprovalMode) {
    const key = this.session(owner, thread)
    try {
      this.write(key, mode === 'ask' ? undefined : mode)
    } catch {
      // Never leave a stale full-access grant after selecting a lower mode.
      this.write(key, undefined)
      throw Error('无法安全保存权限，请检查系统安全存储')
    }
  }
}
