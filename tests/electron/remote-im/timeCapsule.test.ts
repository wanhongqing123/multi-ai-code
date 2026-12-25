import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, expect, it, vi } from 'vitest'
import { createRemoteImMessageStore, mapRemoteImMessageRow } from '../../../electron/remote-im/messageStore.js'
import type { RemoteImDatabase, RemoteImMessageRow } from '../../../electron/remote-im/messageStore.js'
import { exportTimeCapsule } from '../../../electron/remote-im/timeCapsule.js'
import { buildRemoteImMessageSummaryMarkdown } from '../../../src/remote-im/messageSummary.js'

// The native addon targets Electron's ABI. In plain Node 22 run the same SQL
// on its built-in SQLite driver, with the equivalent read-only option.
vi.mock('better-sqlite3', async (original) => {
  if (process.versions.electron) return original()
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  if (!sqlite) return original()
  const { DatabaseSync } = sqlite as typeof import('node:sqlite')
  return {
    default: class extends DatabaseSync {
      constructor(path: string, options?: { readonly: boolean }) {
        super(path, { readOnly: options?.readonly ?? false })
      }
    }
  }
})

const fixtures: { db: Database.Database; root: string }[] = []
function account() {
  const root = mkdtempSync(join(tmpdir(), 'im-history-'))
  const db = new Database(join(root, 'history.sqlite'))
  fixtures.push({ db, root })
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE remote_im_messages (
      id INTEGER PRIMARY KEY, created_at INTEGER, project_id TEXT, role TEXT,
      direction TEXT, from_user_id TEXT, to_user_id TEXT, content TEXT, status TEXT, kind TEXT
    );
  `)
  return {
    db, root,
    exportAll: (check = () => {}) => exportTimeCapsule(root, 'project-a', 'owner', join(root, 'history.sqlite'), check)
  }
}

afterEach(() => {
  for (const { db, root } of fixtures.splice(0)) {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('exports a stable account snapshot beyond both preview limits with timestamp ties and late inserts', async () => {
  const { db, exportAll } = account()
  // Messages arrive out of chronological order. Every timestamp is shared
  // across peers and across batches, including the first and last days.
  db.exec(`
    WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM ids WHERE n < 6201)
    INSERT INTO remote_im_messages
    SELECT n, 1700000000000 + n % 5 * 86400000, 'project-' || CASE n%2 WHEN 0 THEN 'b' ELSE 'a' END,
      CASE n%17 WHEN 0 THEN 'system' ELSE 'remote-user' END,
      CASE n%2 WHEN 0 THEN 'outgoing' ELSE 'incoming' END, 'friend-a', 'friend-b',
      'hello🙂 #' || n || '!', 'received', 'text' FROM ids
  `)
  const all = db.prepare<[], RemoteImMessageRow>('SELECT * FROM remote_im_messages').all().map(mapRemoteImMessageRow)
  const expected = buildRemoteImMessageSummaryMarkdown(all, { ownerUserId: 'owner' })
  const preview = createRemoteImMessageStore(db as unknown as RemoteImDatabase)
  expect(preview.listRecent('project-a')).toHaveLength(3000)
  expect(preview.listRecent('project-a', 9999)).toHaveLength(5000)

  const pending = exportAll()
  db.exec("UPDATE remote_im_messages SET content='changed' WHERE id=6201")
  db.exec("DELETE FROM remote_im_messages WHERE id=1")
  db.exec("INSERT INTO remote_im_messages VALUES (6202, 1, 'project-b','aicli','internal',NULL,NULL,'late','','text')")
  const text = readFileSync(await pending, 'utf8')
  expect(text).toBe(expected)
  expect(text).toContain('#1!')
  expect(text).toContain('#6201!')
  expect(text).not.toContain('#17!')
  expect(text).not.toContain('late')
  const next = readFileSync(await exportAll(), 'utf8')
  expect(next).toContain('late')
  expect(next).not.toContain('#1!')
  expect(next).toContain('changed')
})

it('rejects empty accounts and removes partial files when an account switch interrupts writing', async () => {
  const { db, root, exportAll } = account()
  db.exec("INSERT INTO remote_im_messages VALUES (1,2,NULL,'system','internal',NULL,NULL,'receipt','','text')")
  await expect(exportAll()).rejects.toThrow('暂无可发送')
  db.exec("UPDATE remote_im_messages SET role='aicli', content=hex(zeroblob(180000))")
  const dir = join(root, 'remote-im-summaries')
  let checked = false
  await expect(exportAll(() => {
    if (!checked) {
      checked = true
      return
    }
    if (readdirSync(dir).some(name => name.endsWith('.part'))) throw Error('account changed')
  })).rejects.toThrow('account changed')
  expect(readdirSync(dir)).toEqual([])
  const path = await exportAll()
  expect(readFileSync(path, 'utf8')).toContain('共 1 条消息')
})

it('keeps old conversations even when the entire preview consists of system receipts', async () => {
  const { db, exportAll, root } = account()
  const other = account()
  db.exec(`
    INSERT INTO remote_im_messages VALUES (1, 1, 'old-project', 'remote-user', 'incoming', 'old-peer',
      'owner', 'early history', 'received', 'text');
    WITH RECURSIVE ids(n) AS (VALUES(2) UNION ALL SELECT n + 1 FROM ids WHERE n < 5500)
    INSERT INTO remote_im_messages
    SELECT n, n, NULL, 'system', 'internal', NULL, NULL, 'system receipt', 'sent-to-im', 'text' FROM ids
  `)
  other.db.exec("INSERT INTO remote_im_messages VALUES (1,1,NULL,'aicli','internal',NULL,NULL,'other owner','','text')")
  const path = await exportAll()
  expect(path.startsWith(join(root, 'remote-im-summaries'))).toBe(true)
  const text = readFileSync(path, 'utf8')
  expect(text).toContain('early history')
  expect(text).not.toContain('system receipt')
  expect(text).not.toContain('other owner')
})

it('does not publish a truncated file after a failed write', async () => {
  const { db, root, exportAll } = account()
  db.exec("INSERT INTO remote_im_messages VALUES (1,1,NULL,'aicli','internal',NULL,NULL,'content','','text')")
  const fs = await import('node:fs')
  const open = fs.promises.open.bind(fs.promises)
  const failure = vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
    const file = await open(...args)
    vi.spyOn(file, 'writeFile').mockRejectedValueOnce(new Error('disk full'))
    return file
  })
  try {
    await expect(exportAll()).rejects.toThrow('disk full')
    expect(readdirSync(join(root, 'remote-im-summaries'))).toEqual([])
  } finally {
    failure.mockRestore()
  }
})
