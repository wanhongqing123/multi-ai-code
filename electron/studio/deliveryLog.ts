// Single-instance main process only. Keep the last two 2 MiB files outside
// profiles, so a replacement login can still diagnose previously flushed events.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const limit = 2 * 1024 * 1024
let file = ''
let version = ''
let dropped = 0
let pending: string[] = []
let scheduled: NodeJS.Immediate | undefined
const ops = new Set([
  'create', 'roster', 'poll', 'send', 'upload', 'download', 'PUT', 'GET', 'ack', 'defer', 'detail-reply'
])
const codes = new Set(['invalid_message', 'invalid_attachment', 'refresh_roster', 'invalid_route', 'expired',
  'unknown_ticket', 'unauthorized', 'forbidden', 'conflict', 'throttled', 'transport', 'size_mismatch',
  'invalid_response', 'identity_mismatch', 'stale_roster', 'stale_page', 'busy', 'invalid_url',
  'invalid_headers', 'invalid_ack', 'invalid_delay', 'unsupported', 'invalid_json', 'invalid_operation'])
const kinds = new Set([
  'input', 'result', 'progress', 'error', 'attachment', 'receipt', 'session', 'list', 'end', 'changed'
])

// FNV-1a matches the SDK and relay. Only use on opaque IDs, never content.
function tag(id: unknown) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_:@.-]{1,96}$/.test(id)) return
  let value = 14695981039346656037n
  for (const c of id) value = BigInt.asUintN(64, (value ^ BigInt(c.charCodeAt(0))) * 1099511628211n)
  return value.toString(16).padStart(16, '0')
}

export function openDeliveryLog(dir: string, build: string) {
  flushDeliveryLog()
  file = join(dir, 'logs', 'delivery.jsonl')
  version = /^[0-9.]{1,32}$/.test(build) ? build : 'dev'
  try { mkdirSync(join(dir, 'logs'), { recursive: true, mode: 0o700 }) } catch { /* handled by flush */ }
  deliveryLog('startup')
}

// Batch within one event loop turn. Bound pending memory even if the disk
// fills and report lost records on recovery. Never log filesystem exceptions.
export function flushDeliveryLog() {
  if (scheduled) clearImmediate(scheduled)
  scheduled = undefined
  if (!pending.length) return
  try {
    const batch = pending.join('')
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) + Buffer.byteLength(batch) > limit)
      renameSync(file, file + '.1')
    appendFileSync(file, batch, { mode: 0o600 })
    dropped = 0
  } catch {
    if (!dropped) console.error('MaiStudio delivery log unavailable')
    dropped += pending.length
  }
  pending = []
}

type Fields = {
  packet?: { id?: string; replyTo?: string; kind?: string }
  request?: string; receipt?: string; group?: string; job?: string; op?: string; code?: string
  status?: number; depth?: number; ms?: number; retry_ms?: number; count?: number; unknown?: boolean
}
type Event = 'startup' | 'final' | 'intermediate' | 'closed' | 'no_grant' | 'expired' | 'invalid_group'
  | 'oversize' | 'queued' | 'offline' | 'online' | 'attempt' | 'accepted' | 'rejected' | 'retry'
  | 'missing_peer' | 'route_changed' | 'source_changed' | 'target_changed' | 'local_warning'
  | 'sdk_failed' | 'completion' | 'socket_open' | 'socket_error' | 'socket_closed' | 'socket_overflow'
  | 'socket_offline' | 'socket_busy' | 'timeout' | 'write_failed' | 'late_response' | 'invalid_response'
  | 'setup_failed' | 'inbound' | 'listener_failed' | 'acknowledged' | 'poll_retry' | 'save_failed'
  | 'hint_failed' | 'detail_failed' | 'discarded_parts' | 'request' | 'response' | 'unconfirmed'
  | 'thread_missing' | 'bridge_failed' | 'roster_invalid'
export function deliveryLog(event: Event, fields: Fields = {}) {
  if (!file) return
  try {
    if (pending.length >= 512) { pending.shift(); dropped++ }
    const { packet, op, code } = fields
    const number = (value?: number) => Number.isSafeInteger(value) ? value : undefined
    // Construct explicitly. Even a typed Packet can carry credentials or text.
    pending.push(JSON.stringify({
      component: 'maistudio.delivery', time_ms: Date.now(), version, event,
      dropped: dropped || undefined, frame: tag(packet?.id), group: tag(fields.group ?? packet?.replyTo),
      kind: packet?.kind && kinds.has(packet.kind) ? packet.kind : undefined,
      request: tag(fields.request), receipt: tag(fields.receipt), job: tag(fields.job),
      op: op && ops.has(op) ? op : undefined, code: code && codes.has(code) ? code : undefined,
      status: number(fields.status), depth: number(fields.depth), ms: number(fields.ms),
      retry_ms: number(fields.retry_ms), count: number(fields.count), unknown: fields.unknown === true || undefined
    }) + '\n')
    scheduled ??= setImmediate(flushDeliveryLog)
  } catch { dropped++ }
}
