import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { FileChangeSummary } from '../conversation/MaiConversationWire'
import type { Json } from './codex'
import type { CommandTarget } from './commandDetails'

export type Patch = {
  key: string
  file: FileChangeSummary
  publishable: boolean
  text: string
  truncated: boolean
}

// Never use a remote path as a read capability. Bind the stored event to
// its authenticated route without putting grants or raw target IDs in IPC.
export function fileRef({ device, grant, session, turn, item }: CommandTarget) {
  return createHash('sha256').update(JSON.stringify([device, grant, session, turn, item])).digest('hex')
}

// Codex supplies full bodies for add/delete. A leading '+' in a new source
// file is literal code. Only count diff marks inside a unified hunk.
function counts(action: FileChangeSummary['action'], text: string) {
  let additions = 0, deletions = 0
  if (action === 'add' || action === 'delete') {
    let lines = text && !text.endsWith('\n') ? 1 : 0
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') lines++
    if (action === 'add') additions = lines
    else deletions = lines
  } else {
    let inHunk = !text.includes('@@ ')
    for (const line of text.split('\n')) {
      if (line.startsWith('@@ ')) inHunk = true
      else if (inHunk && line.startsWith('+')) additions++
      else if (inHunk && line.startsWith('-')) deletions++
    }
  }
  return { additions, deletions }
}

// Resolve names lexically using the workspace's path syntax. An external
// path is displayable locally, but neither its location nor its body is sent.
function relativeName(cwd: string, path: string) {
  const api = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd) ? win32 : posix
  const name = api.relative(cwd, api.resolve(cwd, path)).split(api.sep).join('/')
  // Match the relay's labels exactly, including lone surrogates and C1
  // control characters. A rejected label must not block later outbox rows.
  if (!name || name.split('/').some(p => !p.trim() || p === '..' || p === '.') ||
      /[:\\\p{Cc}\p{Cs}\u2028\u2029]/u.test(name) || Buffer.byteLength(name) > 1024) return
  return name
}

// Only the native fileChange event calls this adapter. Never classify an
// outgoing attachment by its extension, the sender, or prior edits.
export function patches(cwd: string, changes: Json[]): Patch[] {
  if (!Array.isArray(changes)) return []
  const rows: Patch[] = []
  for (const change of changes) {
    const { path, kind, diff } = change ?? {}
    if (typeof path !== 'string' || !path || typeof diff !== 'string' ||
        !['add', 'delete', 'update'].includes(kind?.type)) return []
    const move = kind.type === 'update' ? kind.move_path ?? kind.movePath : undefined
    if (move != null && (typeof move !== 'string' || !move)) return []
    const from = relativeName(cwd, path)
    const to = move ? relativeName(cwd, move) : from
    const action = move ? 'rename' : kind.type
    // Codex 0.179 appends the move destination a second time in the diff.
    // Remove just that suffix to avoid exposing an absolute local path.
    const suffix = move && '\n\nMoved to: ' + move
    const body = suffix && diff.endsWith(suffix) ? diff.slice(0, -suffix.length) : diff
    const file: FileChangeSummary = {
      path: to ?? move ?? path, action, ...counts(action, body),
      ...(move ? { oldPath: from ?? path } : {})
    }
    // Keep the beginning of the patch, including its hunk header. Never
    // split a surrogate pair or claim the bounded preview is a full file.
    const text = body.slice(0, 64000).replace(/[\uD800-\uDBFF]$/, '')
    const key = createHash('sha256').update(from ?? path).digest('hex')
    rows.push({ key, file, publishable: !!from && !!to, text, truncated: text.length !== body.length })
  }
  return rows
}
