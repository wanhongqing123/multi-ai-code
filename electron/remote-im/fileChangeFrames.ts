// The TUI already sends structured patch snapshots. Use only the terminal
// snapshot, never terminal text, attachment names, git or a later disk read.
import { createHash, randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { AicliJsonValue, AicliToolEvent } from '../aicli/toolEvents.js'
import type { StudioFileChange } from '../conversation/MaiConversationWire'
import { snapshot, toolState } from '../conversation/steps.js'
import { encodeRemoteImToolFrames } from './toolForwarding.js'

function record(value: AicliJsonValue) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

// Lexical conversion only. Do not recover a rejected absolute path by
// dropping its directory, or normalize a traversal into a plausible label.
function projectPath(value: AicliJsonValue, root: string) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value)) return
  const path = /^[a-z]:[\\/]|^\\\\/i.test(root) ? win32 : posix
  if (!path.isAbsolute(root) || (path === posix && value.includes('\\'))) return
  const raw = value.replaceAll('\\', '/')
  if (raw.split('/').some(s => s === '.' || s === '..')) return
  if (path === win32 && raw.startsWith('/') && !raw.startsWith('//')) return
  const label = path.isAbsolute(value) ? path.relative(root, value).replaceAll('\\', '/') : raw
  if (label.includes(':') || label.split('/').some(s => !s || s === '.' || s === '..')) return
  return label
}

function projectChange(value: AicliJsonValue, root: string) {
  const change = record(value)
  const kind = change && record(change.kind)
  if (!change || !kind || typeof change.diff !== 'string') return
  const path = projectPath(change.path, root)
  if (!path) return
  const action = kind.type
  let content = change.diff
  if (action === 'add' || action === 'delete') {
    // These are verbatim source files, even when lines look like a patch.
    const count = content ? content.split('\n').length - Number(content.endsWith('\n')) : 0
    const file: StudioFileChange = { path, action, additions: action === 'add' ? count : 0,
      deletions: action === 'delete' ? count : 0 }
    return { file, content }
  }
  if (action !== 'update') return
  const move = kind.move_path ?? kind.movePath
  const target = move == null ? path : projectPath(move, root)
  if (!target) return
  // Codex appends this display-only trailer to a rename's unified diff.
  if (move != null) {
    const trailer = '\n\nMoved to: ' + move
    if (content.endsWith(trailer)) content = content.slice(0, -trailer.length)
  }
  let additions = 0, deletions = 0, hunk = false
  for (const line of content.split('\n')) {
    if (line.startsWith('@@ ')) hunk = true
    else if (hunk && line.startsWith('+')) additions++
    else if (hunk && line.startsWith('-')) deletions++
  }
  const file: StudioFileChange = { path: target, additions, deletions,
    ...(move == null ? { action: 'update' } : { action: 'rename', oldPath: path }) }
  return { file, content }
}

/** Keep the original TIM carrier, sender binding and per-frame rechecks. The
 * ordinary IM receiver copies item directly into the same FC1 card as Studio.
 * Content travels once in this private transfer, outside the public header. */
export function encodeTaskToolFrames(
  event: AicliToolEvent, root: string | null | undefined, task: { fileSeq?: number }
): string[] {
  if (event.toolType !== 'fileChange') return encodeRemoteImToolFrames(event, randomUUID())
  if (event.kind !== 'tool_completed') return []
  const state = toolState(event.item)
  if (state === 'running' || state === 'pending') return []
  const rows = event.item.changes
  const frames: string[] = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!root) break
    const change = projectChange(row, root)
    if (!change) continue
    const { file, content } = change
    // A replay needs the same logical card key but a fresh transfer ID.
    const id = createHash('sha256').update(JSON.stringify([
      'FC1', event.sessionId, event.threadId, event.turnId, event.itemId, file.oldPath, file.path
    ])).digest('hex')
    // Each file is a complete single-event tool. An explicit empty stdout
    // tells the portable receiver no earlier output chunks are missing.
    const item = { id, type: 'fileChange' as const, status: state, file, path: file.path,
      content, truncated: event.truncated, aggregatedOutput: '' }
    const seq = task.fileSeq = (task.fileSeq ?? 0) + 1
    const step = snapshot(event.sessionId, event.turnId, {
      id, created: 0, kind: 'tool', tool: 'fileChange', state, file
    }, seq)
    frames.push(...encodeRemoteImToolFrames({
      ...event, itemId: id, item, sequence: 0, originalBytes: Buffer.byteLength(JSON.stringify(item))
    }, randomUUID(), step))
  }
  if (frames.length) return frames
  // Oversize TUI snapshots can omit changes altogether. Retain a single
  // ordinary status row, without guessing a file or forwarding raw paths.
  return encodeRemoteImToolFrames({ ...event, truncated: true,
    item: { id: event.itemId, type: event.toolType, status: state } }, randomUUID())
}
