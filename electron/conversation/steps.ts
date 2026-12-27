// Public, provider-independent display values. Never spread a native item,
// task credentials, arguments or captured output into the message body.
import type { ConversationPart, ConversationSnapshot, ToolState } from './MaiConversationWire'

export function toolState(item: Record<string, unknown>): ToolState {
  const status = item.status
  if (status === 'declined') return 'declined'
  if (status === 'interrupted' || status === 'cancelled' || status === 'canceled') return 'canceled'
  if (status === 'pending') return 'pending'
  if (status === 'inProgress' || status === 'in_progress' || status === 'running') return 'running'
  if (status === 'failed' || status === 'error' || item.success === false || item.error ||
      (Number.isSafeInteger(item.exitCode) && item.exitCode !== 0)) return 'error'
  if (status === 'completed' || item.success === true ||
      (status == null && ['webSearch', 'sleep', 'imageView'].includes(String(item.type)))) return 'completed'
  return 'unknown'
}

export function toolPart(id: string, tool: string, item: Record<string, unknown>): ConversationPart {
  const { durationMs, exitCode } = item
  return {
    kind: 'tool', id, created: 0, tool, state: toolState(item),
    ...(typeof durationMs === 'number' && durationMs >= 0 && durationMs <= Number.MAX_SAFE_INTEGER ? {durationMs} : {}),
    ...(typeof exitCode === 'number' && Number.isInteger(exitCode) && exitCode >= -2147483648 && exitCode <= 2147483647
      ? {exitCode} : {})
  }
}

export function textPart(id: string, text: string): ConversationPart {
  return {kind: 'text', id, created: 0, text}
}

// The session and turn are supplied by the authenticated caller. seq is
// the owner's step position, never an IM transport or retransmission ID.
export function snapshot(sessionId: string, turnId: string, part: ConversationPart,
                         seq?: number): ConversationSnapshot {
  return {
    messageVersion: 1, sessionId, turnId, id: part.id, role: 'assistant',
    created: part.created, completed: 0, active: false, seq, parts: [part]
  }
}
