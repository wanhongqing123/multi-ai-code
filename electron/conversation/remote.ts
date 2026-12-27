import type { ConversationSnapshot } from './MaiConversationWire'

// The carrier supplies the content exactly once (an IM text element, an
// ordered parts array, a tool transfer or a status). Its delivery IDs and
// acknowledgement cursor never replace a logical session, turn or item.
export type EventKind = 'input' | 'message' | 'tool' | 'tool.delta' | 'activity' |
  'receipt' | 'result' | 'error' | 'approval' | 'question' | 'interrupt' | 'attachment' | 'remove'
export interface RemoteEvent {
  ns: 'mai.conversation'
  v: 1
  kind: EventKind
  sessionId: string
  turnId: string
  id: string
  seq?: number
  state?: string
  fragment?: {index: number; count: number}
}

export function remoteEvent(kind: EventKind, sessionId: string, turnId: string, id: string,
                            state?: string, seq?: number): RemoteEvent {
  if (!sessionId || !id || [sessionId,turnId,id].some(s => typeof s !== 'string' || s.length > 256) ||
      (seq !== undefined && (!Number.isSafeInteger(seq) || seq < 0)))
    throw new Error('Invalid conversation event identity')
  return {ns:'mai.conversation', v:1, kind, sessionId, turnId, id,
    ...(state ? {state} : {}), ...(seq !== undefined ? {seq} : {})}
}

export function messageEvent(step: ConversationSnapshot, kind?: EventKind): RemoteEvent {
  const single = step.parts.length === 1 ? step.parts[0] : undefined
  const tool = single?.kind === 'tool' ? single : undefined
  return remoteEvent(kind ?? (tool ? 'tool' : step.role === 'user' ? 'input' : 'message'),
    step.sessionId, step.turnId, step.id, tool?.state, step.seq)
}
