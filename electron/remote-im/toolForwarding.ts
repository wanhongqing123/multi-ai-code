import { remoteEvent } from '../conversation/remote.js'
import { snapshot, toolPart } from '../conversation/steps.js'
import type { AicliToolEvent } from '../aicli/toolEvents.js'
import type { RemoteImConfig, RemoteImRuntimeIdentity } from './types.js'

export const REMOTE_IM_TOOL_NAMESPACE = 'multi-ai-code-tool'
export const REMOTE_IM_TOOL_EVENT_MAX_BYTES = 512 * 1024
export const REMOTE_IM_TOOL_PART_BYTES = 5120
export const REMOTE_IM_TOOL_FRAME_MAX_BYTES = 8192
export const REMOTE_IM_TOOL_MAX_PARTS = 128
const TOOL_IDENTITY_MAX_BYTES = 256
const TOOL_JSON_MAX_CONTAINER_DEPTH = 64

/** Match the portable receiver's owned UTF-8 identity budget before sending any parts. */
function validToolIdentity(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false
  const bytes = new TextEncoder().encode(value)
  // TextEncoder replaces lone UTF-16 surrogates; do not send an identity that the
  // C++ JSON parser would reject or that changes when converted to UTF-8.
  return bytes.byteLength <= TOOL_IDENTITY_MAX_BYTES && new TextDecoder().decode(bytes) === value
}

/** Scan serialized JSON iteratively so hostile nesting never recurses in the sender guard. */
function withinToolJsonDepthBudget(json: string): boolean {
  let depth = 0, quoted = false, escaped = false
  for (const character of json) {
    if (quoted) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') quoted = false
    } else if (character === '"') quoted = true
    else if (character === '{' || character === '[') {
      if (++depth > TOOL_JSON_MAX_CONTAINER_DEPTH) return false
    } else if (character === '}' || character === ']') depth--
  }
  // JSON.stringify supplies valid grammar; quoted braces/backslashes are data.
  return depth === 0 && !quoted
}

/** Independent frames are persisted SDK custom messages, not online-only activity leases. */
export interface RemoteImToolFrame {
  namespace: typeof REMOTE_IM_TOOL_NAMESPACE
  version: 1
  transferId: string
  sourceSessionId: string
  partIndex: number
  partCount: number
  data: string
}

export interface RemoteImToolDeliveryIdentity {
  projectId: string
  toUserId: string
  sourceSessionId: string
  taskId: string
  replyId: string
  securityGeneration: number
  runtimeIdentity: RemoteImRuntimeIdentity
}

export interface RemoteImOutgoingToolEvent extends RemoteImToolDeliveryIdentity {
  kind: AicliToolEvent['kind']
  frames: string[]
}

/** Same public item contract as Studio. No raw Codex properties are copied. */
export function completedToolStep(event: AicliToolEvent) {
  if (event.kind !== 'tool_completed') return
  return snapshot(event.sessionId, event.turnId, toolPart(event.itemId, event.toolType, event.item))
}

/** Raw UTF-8 bytes may split a codepoint; receivers concatenate bytes before UTF-8 decoding. */
export function encodeRemoteImToolFrames(event: AicliToolEvent, nonce: string): string[] {
  // Native deltas are detail traffic only. Keep their per-call sequence;
  // it is not the turn's display order. The existing IM detail carrier owns
  // arguments and output, never the public snapshot.
  const step = completedToolStep(event)
  const part = step?.parts[0]
  const state = part?.kind === 'tool' ? part.state : 'running'
  // Every transfer keeps the original detail stream. A native chunk's
  // sequence is scoped to that one call, not the whole conversation.
  const conversation = remoteEvent(event.kind === 'tool_output_delta' ? 'tool.delta' : 'tool',
    event.sessionId,event.turnId,event.itemId,state)
  const json = JSON.stringify({ ...event, conversation })
  if (!withinToolJsonDepthBudget(json)) {
    throw new Error('Remote IM tool event exceeds the 64-level JSON nesting budget')
  }
  const bytes = new TextEncoder().encode(json)
  const identities = [nonce, event.messageId, event.sessionId, event.threadId, event.turnId, event.itemId]
  if (event.replyId !== undefined) identities.push(event.replyId)
  if (event.taskId !== undefined) identities.push(event.taskId)
  if (!identities.every(validToolIdentity) || bytes.byteLength > REMOTE_IM_TOOL_EVENT_MAX_BYTES) {
    throw new Error('Remote IM tool event exceeds the transfer contract')
  }
  const partCount = Math.ceil(bytes.byteLength / REMOTE_IM_TOOL_PART_BYTES)
  if (partCount < 1 || partCount > REMOTE_IM_TOOL_MAX_PARTS) throw new Error('Invalid tool part count')
  const frames: string[] = []
  for (let partIndex = 0; partIndex < partCount; partIndex++) {
    const part = bytes.subarray(partIndex * REMOTE_IM_TOOL_PART_BYTES,
      (partIndex + 1) * REMOTE_IM_TOOL_PART_BYTES)
    const data = btoa(Array.from(part, byte => String.fromCharCode(byte)).join(''))
    const frame: RemoteImToolFrame = {
      namespace: REMOTE_IM_TOOL_NAMESPACE, version: 1,
      transferId: `${event.messageId}:${nonce}`, sourceSessionId: event.sessionId,
      partIndex, partCount, data
    }
    const json = JSON.stringify(frame)
    // This also checks the composed transfer ID, not only each component.
    if (!isRemoteImToolFrame(json)) {
      throw new Error('Remote IM tool frame exceeds the SDK message budget')
    }
    frames.push(json)
  }
  return frames
}

/** Runtime guard for the SDK entry point; never accept arbitrary custom protocols here. */
export function isRemoteImToolFrame(value: string): boolean {
  if (new TextEncoder().encode(value).byteLength > REMOTE_IM_TOOL_FRAME_MAX_BYTES) return false
  try {
    const frame = JSON.parse(value) as Partial<RemoteImToolFrame>
    if (frame.namespace !== REMOTE_IM_TOOL_NAMESPACE || frame.version !== 1 ||
        !validToolIdentity(frame.transferId) || !validToolIdentity(frame.sourceSessionId) ||
        !Number.isInteger(frame.partCount) || frame.partCount! < 1 ||
        frame.partCount! > REMOTE_IM_TOOL_MAX_PARTS || !Number.isInteger(frame.partIndex) ||
        frame.partIndex! < 0 || frame.partIndex! >= frame.partCount! ||
        typeof frame.data !== 'string' || !frame.data ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(frame.data)) return false
    const decoded = atob(frame.data)
    // atob accepts nonzero padding bits. The portable receiver deliberately
    // rejects those alternate spellings, so require standard canonical Base64.
    return decoded.length <= REMOTE_IM_TOOL_PART_BYTES && btoa(decoded) === frame.data
  } catch { return false }
}

export interface RemoteImToolRoute {
  projectId: string
  toUserId: string
  taskId: string
  replyId?: string
  securityGeneration: number
  config: Pick<RemoteImConfig, 'desktopUserId' | 'sdkAppId'>
  autoReplyToIm?: boolean
  authorityRevoked?: boolean
}

export interface RemoteImToolRouteContext {
  securityGeneration: number
  sessionSecurityGeneration: number | undefined
  sessionProjectId: string | undefined
  accountCurrent: boolean
  sessionRevoked: boolean
  isLocallyTakenOver(taskId: string): boolean
  configForProject(projectId: string): Pick<RemoteImConfig, 'desktopUserId' | 'sdkAppId'>
  runtimeForProject(projectId: string): RemoteImRuntimeIdentity | null
  isPeerAllowed(projectId: string, toUserId: string): boolean
}

/** Strict causal routing. A single remaining task is never a substitute for missing IDs. */
export function resolveRemoteImToolRoute<T extends RemoteImToolRoute>(
  identity: { taskId?: string; replyId?: string }, tasks: readonly T[], context: RemoteImToolRouteContext
): { state: T; runtimeIdentity: RemoteImRuntimeIdentity } | undefined {
  if (!identity.taskId || !identity.replyId || !context.accountCurrent || context.sessionRevoked ||
      context.sessionSecurityGeneration !== context.securityGeneration) return undefined
  const matches = tasks.filter(task => task.taskId === identity.taskId && task.replyId === identity.replyId)
  if (matches.length !== 1) return undefined
  const state = matches[0]
  if (state.securityGeneration !== context.securityGeneration || state.authorityRevoked ||
      state.autoReplyToIm === false || context.isLocallyTakenOver(state.taskId) ||
      context.sessionProjectId !== state.projectId || !context.isPeerAllowed(state.projectId, state.toUserId)) {
    return undefined
  }
  const config = context.configForProject(state.projectId)
  const runtimeIdentity = context.runtimeForProject(state.projectId)
  if (!config.sdkAppId || !config.desktopUserId.trim() || !runtimeIdentity || !runtimeIdentity.connectionId ||
      runtimeIdentity.desktopUserId.trim() !== config.desktopUserId.trim() ||
      runtimeIdentity.sdkAppId !== config.sdkAppId || state.config.sdkAppId !== config.sdkAppId ||
      state.config.desktopUserId.trim() !== config.desktopUserId.trim()) return undefined
  return { state, runtimeIdentity }
}

/** Serialize asynchronous account checks without creating unbounded IPC/DB work from stdout. */
export function createRemoteImToolForwardingQueue(input: {
  deliver(event: AicliToolEvent, securityGeneration: number): Promise<void>
  onFailure?(event: AicliToolEvent): void
}) {
  const pending: { event: AicliToolEvent; securityGeneration: number; bytes: number }[] = []
  let bytes = 0, running: Promise<void> | null = null
  async function drain() {
    while (pending.length) {
      const next = pending.shift()!
      bytes -= next.bytes
      try { await input.deliver(next.event, next.securityGeneration) }
      catch { try { input.onFailure?.(next.event) } catch { /* isolate observers */ } }
    }
  }
  function start() {
    if (running) return
    running = drain().finally(() => {
      running = null
      if (pending.length) start()
    })
  }
  return {
    enqueue(event: AicliToolEvent, securityGeneration: number): boolean {
      const size = new TextEncoder().encode(JSON.stringify(event)).byteLength
      if (size > REMOTE_IM_TOOL_EVENT_MAX_BYTES) return false
      while (pending.length >= 32 || bytes + size > 2 * 1024 * 1024) {
        if (event.kind === 'tool_output_delta') return false
        const index = pending.findIndex(next => next.event.kind === 'tool_output_delta')
        const [removed] = pending.splice(index < 0 ? 0 : index, 1)
        bytes -= removed.bytes
      }
      pending.push({ event, securityGeneration, bytes: size }); bytes += size
      start()
      return true
    },
    async idle() { while (running) await running }
  }
}
