import Database from 'better-sqlite3'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { initial, type State, type Writes } from './studio'
import type { Item, Schedule, Thread } from './types'
import type { Packet } from './protocol'

// One file per authenticated profile. The legacy workspace and Codex's own
// databases are not inputs. A different schema version must fail closed.
const schema = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL, project TEXT NOT NULL,
    codex_thread_id TEXT UNIQUE, updated_at_ms INTEGER NOT NULL, state_json TEXT NOT NULL
  );
  CREATE INDEX sessions_project ON sessions(cwd, updated_at_ms);
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL,
    status TEXT, title TEXT, job_id TEXT, turn_id TEXT, phase TEXT, schedule_id TEXT, scheduled_for_ms INTEGER,
    meta_json TEXT NOT NULL, UNIQUE(session_id,id)
  );
  CREATE INDEX messages_time ON messages(created_at_ms,seq);
  CREATE INDEX messages_session_time ON messages(session_id,created_at_ms,seq);
  CREATE INDEX messages_job ON messages(session_id,job_id);
  CREATE INDEX messages_schedule ON messages(schedule_id,created_at_ms) WHERE schedule_id IS NOT NULL;
  CREATE TABLE attachments (
    session_id TEXT NOT NULL, message_id TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY(session_id,message_id), FOREIGN KEY(session_id,message_id) REFERENCES messages(session_id,id)
  );
  CREATE TABLE schedules (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
    next_run_ms INTEGER, spec_json TEXT NOT NULL
  );
  CREATE INDEX schedules_due ON schedules(next_run_ms) WHERE next_run_ms IS NOT NULL;
  CREATE TABLE jobs (
    session_id TEXT NOT NULL REFERENCES sessions(id), position INTEGER NOT NULL,
    job_json TEXT NOT NULL, PRIMARY KEY(session_id,position)
  );
  CREATE TABLE mail (
    bucket TEXT NOT NULL, key TEXT NOT NULL, packet_json TEXT NOT NULL, PRIMARY KEY(bucket,key)
  );
  -- The capsule reader can use a half-open time range and order by created_at_ms,seq.
  -- Activity logs, credentials, raw tool output and hidden reasoning aren't chat messages.
  CREATE VIEW conversation AS
    SELECT m.seq,m.session_id,s.name AS session_name,s.project,s.cwd,m.id,m.created_at_ms,m.kind,m.source,
      m.text,m.status,m.title,m.job_id,m.turn_id,m.phase,m.schedule_id,m.scheduled_for_ms,
      json_extract(m.meta_json,'$.link.direction') AS direction,
      json_extract(m.meta_json,'$.link.device') AS peer_device,
      json_extract(m.meta_json,'$.link.session') AS peer_session,
      json_extract(m.meta_json,'$.link.packetId') AS packet_id,
      json_extract(m.meta_json,'$.link.replyTo') AS reply_to,
      a.mime AS attachment_mime
    FROM messages m JOIN sessions s ON m.session_id=s.id
    LEFT JOIN attachments a ON m.session_id=a.session_id AND m.id=a.message_id
    WHERE m.kind IN ('user','assistant','peer');
  PRAGMA user_version = 1;
`

// The row aliases match the app's in-memory types. Optional fields are
// omitted rather than reintroduced as nulls in subsequent Codex requests.
type Stored<T> = T & { extra: string }
function unpack<T extends object>({ extra, ...fields }: Stored<T>): T {
  return Object.assign(
    JSON.parse(extra),
    Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null))
  )
}

export class StudioDatabase {
  private db: Database.Database
  private statements = new Map<string, Database.Statement>()
  private sql(text: string) {
    let stmt = this.statements.get(text)
    if (!stmt) {
      stmt = this.db.prepare(text)
      this.statements.set(text, stmt)
    }
    return stmt
  }
  constructor(root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const path = join(root, 'maistudio.sqlite')
    const db = (this.db = new Database(path))
    try {
      if (process.platform !== 'win32') chmodSync(path, 0o600)
      const version = db.pragma('user_version', { simple: true })
      if (version !== 0 && version !== 1) throw Error('不支持的 MaiStudio 数据库版本')
      db.pragma('foreign_keys = ON')
      db.pragma('journal_mode = WAL')
      db.pragma('synchronous = FULL')
      if (version === 0) db.transaction(() => db.exec(schema))()
      // Audio is indexed independently of interleaved photos and sketches.
      // Existing profiles acquire an empty table without rewriting history.
      db.exec(`CREATE TABLE IF NOT EXISTS message_audio (
        session_id TEXT NOT NULL, message_id TEXT NOT NULL, position INTEGER NOT NULL,
        mime TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(session_id,message_id,position),
        FOREIGN KEY(session_id,message_id) REFERENCES messages(session_id,id))`)
      // Keep the one-sketch table intact. Ordered images must not multiply
      // rows in the conversation view or require rewriting existing history.
      db.exec(`CREATE TABLE IF NOT EXISTS message_images (
        session_id TEXT NOT NULL, message_id TEXT NOT NULL, position INTEGER NOT NULL,
        mime TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(session_id,message_id,position),
        FOREIGN KEY(session_id,message_id) REFERENCES messages(session_id,id))`)
    } catch (error) {
      db.close()
      throw error
    }
  }
  close() {
    this.db.close()
  }

  sketch(sessionId: string, messageId: string) {
    const data = this.sql('SELECT data FROM attachments WHERE session_id=? AND message_id=?')
      .pluck()
      .get(sessionId, messageId) as Buffer | undefined
    if (!data) throw Error('草图不存在')
    return 'data:image/png;base64,' + data.toString('base64')
  }

  audio(session: string, message: string, index: number) {
    const row = this.sql(
      'SELECT mime,data FROM message_audio WHERE session_id=? AND message_id=? AND position=?'
    ).get(session, message, index) as { mime: string; data: Buffer } | undefined
    if (!row) throw Error('语音不存在')
    return 'data:' + row.mime + ';base64,' + row.data.toString('base64')
  }
  picture(session: string, message: string, index: number) {
    const row = this.sql(
      'SELECT mime,data FROM message_images WHERE session_id=? AND message_id=? AND position=?'
    ).get(session, message, index) as { mime: string; data: Buffer } | undefined
    if (!row) throw Error('图片不存在')
    return 'data:' + row.mime + ';base64,' + row.data.toString('base64')
  }

  load(): State {
    const state = initial()
    const sessions = new Map<string, Thread>()
    for (const row of this.sql(
      `SELECT id,name,cwd,project,codex_thread_id AS threadId,
      updated_at_ms AS updated,state_json AS extra FROM sessions ORDER BY rowid DESC`
    ).iterate()) {
      const thread = unpack(row as Stored<Thread>)
      thread.items = []
      thread.prompts = []
      state.queues[thread.id] = []
      state.threads.push(thread)
      sessions.set(thread.id, thread)
    }
    for (const row of this.sql(
      `SELECT session_id,id,kind,source,text,title,status,created_at_ms AS timestamp,
      job_id AS jobId,turn_id AS turnId,phase,schedule_id AS scheduleId,scheduled_for_ms AS scheduledFor,
      meta_json AS extra FROM messages ORDER BY seq`
    ).iterate()) {
      const { session_id, ...item } = row as Stored<Item> & { session_id: string }
      sessions.get(session_id)!.items.push(unpack(item))
    }
    for (const row of this.sql(
      'SELECT id,session_id,next_run_ms,spec_json FROM schedules ORDER BY rowid'
    ).iterate()) {
      const { id, session_id, next_run_ms, spec_json } = row as {
        id: string
        session_id: string
        next_run_ms: number | null
        spec_json: string
      }
      const t = sessions.get(session_id)!
      const task: Schedule = { ...JSON.parse(spec_json), id, nextRun: next_run_ms }
      this.saved.set(JSON.stringify(['schedules', id]), JSON.stringify([next_run_ms, JSON.parse(spec_json)]))
      ;(t.schedules ??= []).push(task)
    }
    for (const row of this.sql('SELECT * FROM jobs ORDER BY position').iterate()) {
      const { session_id, position, job_json } = row as {
        session_id: string
        position: number
        job_json: string
      }
      const job: State['active'][string] = JSON.parse(job_json)
      if (position === -1) state.active[session_id] = job
      else {
        // Prior queued jobs without the new flag can only contain one sketch.
        let sketch = job.additions?.sketch ?? true
        let index = 0,
          audio = 0
        for (const part of job.additions?.parts ?? []) {
          if (part.type === 'audio') part.url = this.audio(session_id, job.id, audio++)
          if (part.type !== 'image') continue
          part.url = sketch ? this.sketch(session_id, job.id) : this.picture(session_id, job.id, index++)
          sketch = false
        }
        state.queues[session_id].push(job)
      }
    }
    for (const row of this.sql('SELECT * FROM mail ORDER BY rowid').iterate()) {
      const { bucket, key, packet_json } = row as {
        bucket: keyof State['mail']
        key: string
        packet_json: string
      }
      const packet: Packet = JSON.parse(packet_json)
      this.saved.set(JSON.stringify([bucket, key]), packet)
      if (bucket === 'pending') state.mail.pending.push(packet)
      else state.mail[bucket][key] = packet
    }
    return state
  }

  // Keep the small mutable control state in sync without rewriting historical
  // messages. Checkpoints, outbox entries and acknowledgements commit together.
  private saved = new Map<string, string | Packet>()
  save(state: State, writes: Writes) {
    const next = new Map<string, string | Packet>()
    const changed = (table: string, id: string, json: string | Packet) => {
      const key = JSON.stringify([table, id])
      next.set(key, json)
      return this.saved.get(key) !== json
    }
    this.db.transaction(() => {
      for (const t of [...state.threads].reverse()) {
        // Live prompts, approval modes and login secrets never go to disk.
        const { id, name, cwd, project, threadId, updated, items, prompts, schedules, ...meta } = t
        // Preserve the legacy UNIQUE Codex column and all old rows. Other
        // namespaces keep their native ID in state_json, restored by unpack().
        const codexId = t.agent === undefined || t.agent === 'codex' ? threadId : undefined
        if (codexId === undefined && threadId) Object.assign(meta, { threadId })
        if (changed('sessions', id, JSON.stringify([name, cwd, project, threadId, updated, meta])))
          this.sql(
            `INSERT INTO sessions VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name,cwd=excluded.cwd,project=excluded.project,
           codex_thread_id=excluded.codex_thread_id,updated_at_ms=excluded.updated_at_ms,state_json=excluded.state_json`
          ).run(id, name, cwd, project, codexId ?? null, updated, JSON.stringify(meta))
        for (const { id: taskId, nextRun, ...spec } of schedules ?? []) {
          if (changed('schedules', taskId, JSON.stringify([nextRun, spec])))
            this.sql(
              `INSERT INTO schedules VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
              next_run_ms=excluded.next_run_ms,spec_json=excluded.spec_json`
            ).run(taskId, id, nextRun, JSON.stringify(spec))
        }
        // Position -1 marks a submitted job. Recovery interrupts it rather
        // than rerunning side effects. Only waiting jobs need their payload.
        const active = state.active[id]
        const running = active && JSON.stringify({ ...active, answer: undefined, additions: undefined })
        const queued = state.queues[id].map((job) =>
          JSON.stringify(job, (key, value) =>
            key === 'url' && typeof value === 'string' && /^data:(image|audio)\//.test(value)
              ? undefined
              : value
          )
        )
        // JSON escapes literal line breaks, so the key preserves row boundaries.
        if (changed('jobs', id, [running ?? '', ...queued].join('\n'))) {
          this.sql('DELETE FROM jobs WHERE session_id=?').run(id)
          const put = this.sql('INSERT INTO jobs VALUES (?,?,?)')
          if (running) put.run(id, -1, running)
          queued.forEach((job, n) => put.run(id, n, job))
        }
      }
      for (const [item, { sessionId, copyFrom, png, images, audio }] of writes) {
        const {
          id,
          timestamp,
          kind,
          source,
          text,
          status,
          title,
          jobId,
          turnId,
          phase,
          scheduleId,
          scheduledFor,
          ...meta
        } = item
        // A queued input can join an existing job when its turn ID becomes known.
        this.sql(
          `INSERT INTO messages
          (session_id,id,created_at_ms,kind,source,text,status,title,job_id,turn_id,phase,
           schedule_id,scheduled_for_ms,meta_json)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(session_id,id) DO UPDATE SET text=excluded.text,status=excluded.status,
          title=excluded.title,job_id=excluded.job_id,turn_id=excluded.turn_id,meta_json=excluded.meta_json`
        ).run(
          sessionId,
          id,
          timestamp,
          kind,
          source,
          text,
          status ?? null,
          title ?? null,
          jobId ?? null,
          turnId ?? null,
          phase ?? null,
          scheduleId ?? null,
          scheduledFor ?? null,
          JSON.stringify(meta)
        )
        // A fork retains message IDs in its own namespace. Copy only
        // media of included inputs, transactionally, without decoding it.
        if (copyFrom && kind === 'user') {
          if (item.sketch) this.sql(`INSERT INTO attachments
            SELECT ?,message_id,mime,data FROM attachments WHERE session_id=? AND message_id=?`)
            .run(sessionId, copyFrom, id)
          if (item.attachments?.length) {
            for (const table of ['message_images', 'message_audio'])
              this.sql(`INSERT INTO ${table}
                SELECT ?,message_id,position,mime,data FROM ${table} WHERE session_id=? AND message_id=?`)
                .run(sessionId, copyFrom, id)
          }
        }
        audio?.forEach((url, index) => {
          this.sql('INSERT INTO message_audio VALUES (?,?,?,?,?)').run(
            sessionId,
            id,
            index,
            url.slice(5, url.indexOf(';')),
            Buffer.from(url.split(',')[1], 'base64')
          )
        })
        images?.forEach((url, index) => {
          this.sql('INSERT INTO message_images VALUES (?,?,?,?,?)').run(
            sessionId,
            id,
            index,
            url.slice(5, url.indexOf(';')),
            Buffer.from(url.split(',')[1], 'base64')
          )
        })
        if (png)
          this.sql('INSERT INTO attachments VALUES (?,?,?,?)').run(
            sessionId,
            id,
            'image/png',
            Buffer.from(png.split(',')[1], 'base64')
          )
      }
      for (const bucket of ['seen', 'outgoing', 'pending'] as const) {
        for (const [key, packet] of Object.entries(state.mail[bucket])) {
          // Mailbox replaces immutable packets. Avoid re-encoding old reply
          // bodies on every save as receipt history grows.
          if (changed(bucket, key, packet))
            this.sql(
              `INSERT INTO mail VALUES (?,?,?)
            ON CONFLICT(bucket,key) DO UPDATE SET packet_json=excluded.packet_json`
            ).run(bucket, key, JSON.stringify(packet))
        }
      }
      for (const k of this.saved.keys())
        if (!next.has(k)) {
          const [bucket, key] = JSON.parse(k)
          if (bucket === 'schedules') this.sql('DELETE FROM schedules WHERE id=?').run(key)
          else if (bucket === 'seen' || bucket === 'pending' || bucket === 'outgoing')
            this.sql('DELETE FROM mail WHERE bucket=? AND key=?').run(bucket, key)
        }
    })()
    this.saved = next
  }
}
