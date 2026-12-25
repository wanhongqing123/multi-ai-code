import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import Database from 'better-sqlite3'
import {
  formatSummaryDay, summaryEntry, summaryGroupHeader, summaryHeader, summaryPeer
} from '../../src/remote-im/messageSummary.js'
import { mapRemoteImMessageRow, type RemoteImMessageRow } from './messageStore.js'
import { getRemoteImPeerRelation } from './rolePermissions.js'
import type { RemoteImConfig } from './types.js'

type Group = { peer: string; count: number; first: number; firstId: number; last: number }
const batchSize = 512

// Build only the ordering keys in a connection-private SQLite table. The ordinary
// message table has no peer index; scanning it once per friend would be quadratic.
// Keep the same order as the dialog, including groups tied on their last timestamp.
async function indexHistory(db: Database.Database, checkCurrent: () => void) {
  db.exec(`CREATE TEMP TABLE capsule_order (
    peer TEXT NOT NULL, created_at INTEGER NOT NULL, id INTEGER NOT NULL,
    PRIMARY KEY(peer, created_at, id)
  ) WITHOUT ROWID`)
  const index = db.prepare('INSERT INTO capsule_order VALUES (?, ?, ?)')
  const page = db.prepare<[number, number], Pick<RemoteImMessageRow,
    'id' | 'created_at' | 'direction' | 'from_user_id' | 'to_user_id'>>(`
    SELECT id, created_at, direction, from_user_id, to_user_id FROM remote_im_messages
    WHERE id > ? AND role <> 'system' ORDER BY id LIMIT ?
  `)
  const groups = new Map<string, Group>()
  let total = 0
  let firstAt = Infinity
  let lastAt = -Infinity
  let cursor = Number.MIN_SAFE_INTEGER
  while (true) {
    checkCurrent()
    const rows = page.all(cursor, batchSize)
    for (const row of rows) {
      const { id, created_at: time, direction, from_user_id: fromUserId, to_user_id: toUserId } = row
      const peer = summaryPeer({ direction, fromUserId, toUserId })
      index.run(peer, time, id)
      const group = groups.get(peer)
      if (!group) groups.set(peer, { peer, count: 1, first: time, firstId: id, last: time })
      else {
        group.count++
        if (time < group.first) {
          group.first = time
          group.firstId = id
        }
        group.last = Math.max(group.last, time)
      }
      cursor = id
      firstAt = Math.min(firstAt, time)
      lastAt = Math.max(lastAt, time)
      total++
    }
    if (rows.length < batchSize) break
    await setImmediate()
  }
  if (!total) throw Error('暂无可发送的时光胶囊消息记录')
  const ordered = [...groups.values()].sort((a, b) => b.last - a.last || a.first - b.first || a.firstId - b.firstId)
  return { total, firstAt, lastAt, sessionCount: groups.size, ordered }
}

// The key table drives an ordered scan and each row is looked up by its
// primary key. No sort or JS array ever holds every message body at once.
async function writeHistory(
  file: FileHandle,
  reader: Database.Database,
  summary: Awaited<ReturnType<typeof indexHistory>>,
  ownerUserId: string,
  checkCurrent: () => void
) {
  const messages = reader.prepare<[string], RemoteImMessageRow>(`
    SELECT m.* FROM capsule_order c CROSS JOIN remote_im_messages m
    WHERE c.peer = ? AND m.id = c.id ORDER BY c.created_at, c.id
  `)
  let buffer = summaryHeader(summary)
  let written = 0
  for (const group of summary.ordered) {
    buffer += summaryGroupHeader(group.peer, group.count)
    let lastDay = ''
    for (const row of messages.iterate(group.peer)) {
      const message = mapRemoteImMessageRow(row)
      buffer += summaryEntry(message, lastDay, ownerUserId)
      lastDay = formatSummaryDay(message.createdAt)
      if (++written % batchSize === 0 || buffer.length >= 256 * 1024) {
        checkCurrent()
        await file.writeFile(buffer, 'utf8')
        buffer = ''
      }
    }
  }
  if (written !== summary.total) throw Error('时光胶囊记录不完整')
  if (buffer) await file.writeFile(buffer, 'utf8')
}

// Use a dedicated WAL reader: yielding to the event loop must neither lock the
// app's writer nor allow a concurrent insert/delete to change this snapshot.
export async function exportTimeCapsule(
  rootDir: string, projectId: string, ownerUserId: string, dbPath: string,
  checkCurrent: () => void
): Promise<string> {
  const dir = join(rootDir, 'remote-im-summaries')
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const project = projectId.replace(/[^\w-]/g, '_')
  const path = join(dir, `messages-summary-${project}-${date}-${time}-${randomUUID()}.md`)
  const reader = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    reader.exec('PRAGMA temp_store = FILE; BEGIN')
    const summary = await indexHistory(reader, checkCurrent)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    // Only publish a complete file. On cancellation or disk errors remove
    // our own partial export; successful files back the local attachment card.
    const temp = path + '.part'
    const file = await fs.open(temp, 'wx', 0o600)
    try {
      try {
        await writeHistory(file, reader, summary, ownerUserId, checkCurrent)
      } finally {
        await file.close()
      }
      checkCurrent()
      await fs.rename(temp, path)
      return path
    } catch (error) {
      await fs.rm(temp, { force: true })
      throw error
    }
  } finally {
    reader.close()
  }
}

// Validate the recipient before reading any private history. The project
// identifies the authorized caller, never a filter for the account's records.
export async function sendRemoteImTimeCapsule(input: {
  projectId: string
  toUserId: string
  config: RemoteImConfig
  exportCapsule: (projectId: string, ownerUserId: string) => Promise<string>
  sendFile: (projectId: string, path: string, toUserId: string) =>
    Promise<{ ok: boolean; error?: string; toUserId?: string }>
}) {
  const { projectId, config } = input
  const peer = input.toUserId.trim()
  if (!peer || peer === config.desktopUserId || !getRemoteImPeerRelation(config, peer)) {
    return { ok: false, error: '请选择已添加的 IM 好友' }
  }
  const path = await input.exportCapsule(projectId, config.desktopUserId)
  return input.sendFile(projectId, path, peer)
}
