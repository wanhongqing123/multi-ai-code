/** Additive IM IPC protocol. Snapshots retain Codex's camelCase ThreadItemPayload fields. */
export const AICLI_TOOL_TYPES = [
  'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall',
  'webSearch', 'imageGeneration', 'collabAgentToolCall', 'imageView', 'sleep'
] as const
export type AicliToolType = typeof AICLI_TOOL_TYPES[number]
export type AicliJsonValue = null | boolean | number | string |
  AicliJsonValue[] | { [key: string]: AicliJsonValue }
export interface AicliToolItem {
  id: string
  type: AicliToolType
  [key: string]: AicliJsonValue
}

interface AicliToolEventBase {
  sessionId: string
  provider: 'codex'
  protocolVersion: 1
  messageId: string
  threadId: string
  turnId: string
  itemId: string
  toolType: AicliToolType
  /** Monotonic per call, including output chunks; gaps are observable after bounded queue overflow. */
  sequence: number
  replyId?: string
  taskId?: string
}

export type AicliToolEvent = AicliToolEventBase & (
  | { kind: 'tool_started' | 'tool_completed'; item: AicliToolItem; truncated: boolean;
      originalBytes: number }
  | { kind: 'tool_output_delta'; delta: string; outputKind: 'output' | 'progress' }
)

export function isAicliToolKind(kind: unknown): boolean {
  return kind === 'tool_started' || kind === 'tool_output_delta' || kind === 'tool_completed'
}

/** Reject malformed/foreign versions without routing tool text into ordinary assistant replies. */
export function parseAicliToolEvent(
  raw: Record<string, unknown>, sessionId: string
): AicliToolEvent | undefined {
  const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  if (!isAicliToolKind(raw.kind) || raw.protocolVersion !== 1 ||
      !nonempty(raw.messageId) || !nonempty(raw.threadId) || !nonempty(raw.turnId) ||
      !nonempty(raw.itemId) || !AICLI_TOOL_TYPES.includes(raw.toolType as AicliToolType) ||
      !Number.isSafeInteger(raw.sequence) || Number(raw.sequence) < 0) return undefined
  const base: AicliToolEventBase = {
    sessionId, provider: 'codex', protocolVersion: 1, messageId: raw.messageId,
    threadId: raw.threadId, turnId: raw.turnId, itemId: raw.itemId,
    toolType: raw.toolType as AicliToolType, sequence: Number(raw.sequence),
    ...(nonempty(raw.replyId) ? { replyId: raw.replyId } : {}),
    ...(nonempty(raw.taskId) ? { taskId: raw.taskId } : {})
  }
  if (raw.kind === 'tool_output_delta') {
    if (typeof raw.delta !== 'string' || !raw.delta ||
        (raw.outputKind !== 'output' && raw.outputKind !== 'progress')) return undefined
    return { ...base, kind: raw.kind, delta: raw.delta, outputKind: raw.outputKind }
  }
  const item = raw.item
  if (!item || typeof item !== 'object' || Array.isArray(item) ||
      (item as Record<string, unknown>).id !== raw.itemId ||
      (item as Record<string, unknown>).type !== raw.toolType ||
      typeof raw.truncated !== 'boolean' || !Number.isSafeInteger(raw.originalBytes) ||
      Number(raw.originalBytes) < 0) return undefined
  return { ...base, kind: raw.kind as 'tool_started' | 'tool_completed',
    item: item as AicliToolItem, truncated: raw.truncated, originalBytes: Number(raw.originalBytes) }
}
