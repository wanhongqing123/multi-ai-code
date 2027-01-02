import { messageEvent, remoteEvent, type RemoteEvent } from '../conversation/remote'
import type { ConversationSnapshot } from '../conversation/MaiConversationWire'
import { randomUUID } from 'node:crypto'
import { validId } from './auth'
import type { IncomingFile } from './phoneFiles'
import type { WorkstationIdentity as Identity } from './workstation'
import type { AgentId, Contact } from './types'

// Authenticated session frames and verified file envelopes only. Never interpret ordinary chat, 2.x text tags,
// guessed senders, project names or a missing session as a routing instruction.
export const namespace = 'maistudio.session'
export type Address = { device: string; session: string }
export type Packet = {
  ns: typeof namespace
  v: 1
  id: string
  from: Address
  to: Address
  kind: 'list' | 'session' | 'input' | 'receipt' | 'result' | 'error' | 'end' | 'changed' | 'progress' | 'approval_decision'
  text: string
  replyTo?: string
  approvalId?: string
  // Optional display hint on a session listing only. Never used for routing.
  agent?: AgentId
  conversation?: RemoteEvent
}
// A definitive refusal must not block unrelated messages behind the failed
// frame. Network errors stay retryable with the exact same frame ID.
export class DeliveryRejected extends Error {}
export const phone: Address = { device: 'owner', session: 'inbox' }
export function frame(
  from: Address,
  to: Address,
  kind: Packet['kind'],
  text: string,
  replyTo?: string
): Packet {
  return { ns: namespace, v: 1, id: randomUUID(), from, to, kind, text, replyTo }
}
export function same(a: Address, b: Address) {
  return a.device === b.device && a.session === b.session
}
export function contactAddress(c: Contact) {
  return { device: c.device, session: c.id }
}
export function checkText(t: unknown): t is string {
  return typeof t === 'string' && !!t.trim() && Buffer.byteLength(t) <= 8000
}
// The application header is independent of the IM address. A text body,
// file reference or ordered parts is serialized only once in its carrier.
export function conversationFor(p: Packet): RemoteEvent | undefined {
  const origin = p.kind === 'input' || same(p.from,phone) ? p.to : p.from
  const turn = p.replyTo ?? p.id
  if (p.kind === 'progress') {
    const step = JSON.parse(p.text)
    if (step.messageVersion === 1) {
      const event = messageEvent(step as ConversationSnapshot)
      if (event.sessionId !== origin.session || event.turnId !== turn) throw Error('会话步骤归属不一致')
      if (step.fragment) event.fragment = step.fragment
      return event
    }
    const type = step.state === 'approval' || step.state === 'question' ? step.state : 'activity'
    return remoteEvent(type, origin.session, turn, p.id, step.state)
  }
  if (p.kind === 'input' || p.kind === 'receipt' || p.kind === 'result' || p.kind === 'error')
    return remoteEvent(p.kind,origin.session,turn,p.id,
      p.kind === 'result' ? 'completed' : p.kind === 'error' ? 'error' : undefined)
}

export function encode(p: Packet) {
  const data = JSON.stringify({ ...p, conversation:conversationFor(p) })
  if (Buffer.byteLength(data) > 10000 || !checkText(p.text)) throw Error('协作消息过长或为空')
  return data
}
function address(a: unknown): a is Address {
  const x = a as Address
  return (
    !!x && typeof x === 'object' && Object.keys(x).length === 2 && validId(x.device) && validId(x.session)
  )
}
export function parse(wire: string, sender: string, self: Identity, file?: IncomingFile): Packet | null {
  if (
    typeof wire !== 'string' ||
    Buffer.byteLength(wire) > 10000 ||
    !self.im ||
    self.im.expires <= Date.now()
  )
    return null
  let p: Packet
  try {
    p = JSON.parse(wire)
  } catch {
    return null
  }
  // The transport binds validated metadata to this exact wire. An attachment
  // field inside a text packet cannot confer permission to omit the caption.
  if (file && (file.wire !== wire || sender !== self.im.human || p?.kind !== 'input')) return null
  if (
    p?.ns !== namespace ||
    p.v !== 1 ||
    !validId(p.id) ||
    (!checkText(p.text) && !(file && p.text === '')) ||
    !address(p.from) ||
    !address(p.to) ||
    p.to.device !== self.device ||
    !['list', 'session', 'input', 'receipt', 'result', 'error', 'end', 'changed', 'approval_decision'].includes(p.kind)
  )
    return null
  // Only the authenticated owner may answer. Controls never pass through
  // text input parsing, history, model dispatch, or attachment handling.
  if (p.kind === 'approval_decision') {
    return self.im.transport === 'maiim' && !!self.im.grant_id && sender === self.im.human &&
      same(p.from, phone) && p.to.session !== 'catalog' && validId(p.replyTo) && !p.replyTo.startsWith('desktop-') &&
      typeof p.approvalId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(p.approvalId) &&
      ['deny', 'allow_once'].includes(p.text) && Object.keys(p).length === 9 ? p : null
  }
  if (p.approvalId !== undefined) return null
  if (p.kind === 'input' || p.kind === 'list' || p.kind === 'changed') {
    if (p.replyTo !== undefined) return null
  } else if (!validId(p.replyTo)) return null
  // Identity comes from the authenticated transport sender and the owner's roster,
  // never the packet alone. Device sessions cannot impersonate the phone.
  if (sender === self.im.human) {
    if (!same(p.from, phone) || !['list', 'input'].includes(p.kind)) return null
  } else if (
    p.from.device === 'owner' ||
    !Object.hasOwn(self.im.peers, p.from.device) ||
    self.im.peers[p.from.device] !== sender ||
    same(p.from, phone)
  )
    return null
  if (
    (p.kind === 'list' || p.kind === 'session' || p.kind === 'end' || p.kind === 'changed') !==
    (p.to.session === 'catalog')
  )
    return null
  // Application identity cannot change the authenticated transport route.
  if (p.conversation) {
    const expected = conversationFor(p)
    if (!expected || p.conversation.ns !== expected.ns || p.conversation.v !== expected.v ||
        p.conversation.kind !== expected.kind || p.conversation.id !== expected.id ||
        p.conversation.turnId !== expected.turnId || p.conversation.sessionId !== expected.sessionId) return null
  }
  if (p.kind === 'changed') return p.to.session === 'catalog' && p.from.session === 'catalog' ? p : null
  if (p.kind === 'list' && sender !== self.im.human && p.from.session !== 'catalog') return null
  if (
    (p.kind === 'input' || p.kind === 'receipt' || p.kind === 'result' || p.kind === 'error') &&
    p.from.session === 'catalog'
  )
    return null
  return p
}

// Only a user turn may invoke a new collaboration. Agent results go to the
// initiating session's inbox and do not recursively start another model turn.
export const communicationTools = [
  {
    type: 'function',
    name: 'studio_send_message',
    description:
      'Send text or Markdown now to the owner’s MaiChat in this session, only when the user requests it. ' +
      'Ordinary answers sync automatically. Identical text in this turn reuses the same message. ' +
      'queued means pending automatic retry, accepted means server acceptance only, never phone read. ' +
      'Do not repeat the sent body in your answer. Use studio_send_file for attachments.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    type: 'function',
    name: 'studio_send_file',
    description:
      'Send a workspace file or current-thread generated image directly to the owner’s MaiChat phone. ' +
      'When the user asks for a file, pass its workspace-relative path or exact generated image path in name. ' +
      'No desktop interaction is needed. Markdown links alone do not transfer files. Wait for success.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    type: 'function',
    name: 'studio_session_list',
    description: 'List contactable MaiStudio sessions under this owner.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    type: 'function',
    name: 'studio_session_send',
    description: 'Send one task to a session. Acknowledgement is not completion.',
    inputSchema: {
      type: 'object',
      properties: { device: { type: 'string' }, id: { type: 'string' }, text: { type: 'string' } },
      required: ['device', 'id', 'text'],
      additionalProperties: false
    }
  },
  {
    type: 'function',
    name: 'studio_session_inbox',
    description: 'Read collaboration replies for this session only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
]

// All providers share this communication catalog. Keep native-only
// operations out of the portable tool transport.
export const tools = [
  ...communicationTools,
  {
    type: 'function',
    name: 'studio_session_fork',
    description: 'List recent completed fork points or create an independent chat through the chosen message. ' +
      'Only create on explicit request. Does not start a task or change files.',
    inputSchema: {
      type: 'object',
      properties: { operation: { enum: ['list', 'create'], type: 'string' }, message: { type: 'string' } },
      required: ['operation'],
      additionalProperties: false
    }
  },
  {
    type: 'function',
    name: 'studio_schedule',
    description:
      'List or manage recurring local tasks for this session. Use when the user requests a schedule. ' +
      'Changes require user confirmation. Never claim success before confirmation. ' +
      'Use operation=list first. For create/update include name, prompt and one recurrence: intervalMinutes ' +
      '(elapsed from confirmation or resume), monthDay + time (skip missing dates), or days + time. ' +
      'Include timeZone for calendar schedules. Daily is days [1,2,3,4,5,6,7]. Use scheduleId for existing tasks. ' +
      'Runs always continue in this chat. The user may edit a proposal before accepting. Report the saved result.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['operation'],
      properties: {
        operation: {
          type: 'string',
          enum: ['list', 'create', 'update', 'pause', 'resume', 'delete', 'run']
        },
        scheduleId: { type: 'string' },
        name: { type: 'string' },
        prompt: {
          type: 'string',
          description: 'The task instruction to repeat, not a request to schedule another task.'
        },
        intervalMinutes: { type: 'integer', minimum: 1, maximum: 525600 },
        monthDay: { type: 'integer', minimum: 1, maximum: 31 },
        days: {
          type: 'array',
          items: { type: 'integer', minimum: 1, maximum: 7 },
          description: 'Monday=1 through Sunday=7'
        },
        time: { type: 'string', description: 'Local 24 hour HH:mm' },
        timeZone: { type: 'string', description: 'IANA time zone, omit to use the device time zone' }
      }
    }
  }
]
