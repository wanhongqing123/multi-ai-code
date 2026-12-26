import { randomUUID } from 'node:crypto'
import net from 'node:net'
import { isAicliToolKind, parseAicliToolEvent, type AicliToolEvent } from './toolEvents.js'
export type { AicliToolEvent, AicliToolItem, AicliToolType } from './toolEvents.js'

export type AicliStructuredOutputProvider = 'codex'
export type AicliControlMode = 'plan' | 'build'
export type AicliUserMessageInputOrigin = 'remote-im' | 'remote-im-machine' | 'local'
export type AicliApprovalDecision = 'accept' | 'accept-persistent' | 'cancel'

export interface AicliUserMessageAttachment {
  type: 'image' | 'audio'
  localPath: string
  mimeType: string
  fileName?: string
}

export interface AicliAutoDeclinedApproval {
  approvalId: string
  commandSummary: string
}

export interface AicliApprovalResolutionResult {
  applied: boolean
  winnerDecision: string
  winnerSource: string
}

export interface AicliStructuredOutputEvent {
  sessionId: string
  provider: AicliStructuredOutputProvider
  kind?: string
  text: string
  messageId?: string
  partId?: string
  replyId?: string
  taskId?: string
  approvalId?: string
  threadId?: string
  turnId?: string
  cwd?: string
  reason?: string
  persistentApprovalCommand?: string
  resolutionSource?: string
  approvalDecision?: string
}

export interface AicliStructuredOutputBridge {
  endpoint: string
  args: string[]
  isReady(): boolean
  waitUntilReady(timeoutMs?: number): Promise<boolean>
  requestControlCommand(
    input: AicliRequestControlCommand,
    timeoutMs?: number
  ): Promise<AicliControlCommandResult>
  /**
   * Fire-and-forget: push the host's light/dark theme to a running TUI so it
   * repaints without a session restart. codex 用 bg/fg 判定明暗。
   * 无 requestId、不等 control_result（切主题是广播、不需要逐条回执）。
   */
  notifyTheme(input: { mode: 'light' | 'dark'; bg: string; fg: string }): number
  close(): Promise<void>
}

type AicliStructuredOutputListener = (event: AicliStructuredOutputEvent) => void

interface WireEvent extends Record<string, unknown> {
  token?: unknown
  kind?: unknown
  text?: unknown
  messageId?: unknown
  partId?: unknown
  command?: unknown
  mode?: unknown
  requestId?: unknown
  ok?: unknown
  error?: unknown
  model?: unknown
  reasoning?: unknown
  goal?: unknown
  task?: unknown
  replyId?: unknown
  taskId?: unknown
  approvalId?: unknown
  threadId?: unknown
  turnId?: unknown
  cwd?: unknown
  reason?: unknown
  persistentApprovalCommand?: unknown
  resolutionSource?: unknown
  approvalDecision?: unknown
  autoDeclinedApprovals?: unknown
  approvalResolution?: unknown
}

// 所有控制命令统一走 requestId RPC：switch_mode 也等待 AICLI 回 control_result，
// 避免“字节写进 socket 就报成功”而 TUI 侧实际拒绝（协作模式未启用等）的假成功。
export type AicliRequestControlCommand =
  | { command: 'status' }
  | { command: 'model'; model?: string; reasoning?: string }
  | { command: 'goal'; goal?: string }
  | { command: 'btw'; task: string; replyId?: string; taskId?: string }
  | {
      command: 'submit_user_message'
      text: string
      displayText: string
      attachments?: AicliUserMessageAttachment[]
      inputOrigin: AicliUserMessageInputOrigin
      replyId?: string
      taskId?: string
    }
  | { command: 'interrupt' }
  | { command: 'compact' }
  | { command: 'clear' }
  | {
      command: 'resolve_approval'
      approvalId: string
      threadId: string
      taskId: string
      turnId: string
      decision: AicliApprovalDecision
    }
  | { command: 'switch_mode'; mode: AicliControlMode }

export type AicliControlCommandResult =
  | {
      ok: true
      text: string
      autoDeclinedApprovals?: AicliAutoDeclinedApproval[]
      approvalResolution?: AicliApprovalResolutionResult
    }
  | { ok: false; error: string; text?: string }

const listeners = new Set<AicliStructuredOutputListener>()
const toolListeners = new Set<(event: AicliToolEvent) => void>()

/** Tool details are a separate stream: existing assistant/IM observers must never forward them as replies. */
export function addAicliToolEventListener(listener: (event: AicliToolEvent) => void): () => void {
  toolListeners.add(listener)
  return () => toolListeners.delete(listener)
}

export function addAicliStructuredOutputListener(
  listener: AicliStructuredOutputListener
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emitStructuredOutput(event: AicliStructuredOutputEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {
      /* keep AICLI output observers isolated */
    }
  }
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asAutoDeclinedApprovals(value: unknown): AicliAutoDeclinedApproval[] {
  if (!Array.isArray(value)) return []
  return value
    .flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Record<string, unknown>
      const approvalId = asOptionalString(record.approvalId)
      const commandSummary = asOptionalString(record.commandSummary)
      return approvalId && commandSummary ? [{ approvalId, commandSummary }] : []
    })
    .slice(0, 32)
}

function asApprovalResolution(value: unknown): AicliApprovalResolutionResult | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const winnerDecision = asOptionalString(record.winnerDecision)
  const winnerSource = asOptionalString(record.winnerSource)
  if (typeof record.applied !== 'boolean' || !winnerDecision || !winnerSource) return undefined
  return { applied: record.applied, winnerDecision, winnerSource }
}

export async function createAicliStructuredOutputBridge(
  sessionId: string,
  provider: AicliStructuredOutputProvider,
  observeControl?: (command: AicliRequestControlCommand['command']) => void
): Promise<AicliStructuredOutputBridge> {
  const token = randomUUID()
  const controlSockets = new Set<net.Socket>()
  // A lost ack can survive thousands of subsequently acked chunks. Keep a
  // per-call high-water mark as well as recent IDs, including across reconnects.
  // Both histories are bounded; callers must use completed snapshots as truth
  // after a sequence gap, not assume unlimited exactly-once historical replay.
  const receivedToolMessages = new Set<string>()
  const receivedToolCalls = new Map<string, {
    sequence: number
    toolType: AicliToolEvent['toolType']
    completed: boolean
  }>()
  // Old control listeners accept text and silently discard non-image
  // attachments. Require explicit support on the current socket generation.
  let audioInput = false
  let ready = false
  const readyWaiters = new Set<(ready: boolean) => void>()
  const pendingControlRequests = new Map<
    string,
    {
      resolve: (result: AicliControlCommandResult) => void
      timeout: NodeJS.Timeout
    }
  >()
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    const forgetControlSocket = () => {
      controlSockets.delete(socket)
      if (controlSockets.size === 0) {
        ready = false
        audioInput = false
      }
    }
    socket.on('close', forgetControlSocket)
    socket.on('error', forgetControlSocket)

    socket.on('data', (chunk) => {
      buffer += chunk
      for (;;) {
        const lineEnd = buffer.indexOf('\n')
        if (lineEnd < 0) break
        const rawLine = buffer.slice(0, lineEnd).trim()
        buffer = buffer.slice(lineEnd + 1)
        if (!rawLine) continue

        let parsed: WireEvent
        try {
          parsed = JSON.parse(rawLine) as WireEvent
        } catch {
          continue
        }
        if (parsed.token !== token) continue
        if (parsed.kind === 'control_ready') {
          // The Codex listener reconnects with a fresh control socket. Keep a
          // single authoritative generation so a late failure from an older
          // socket cannot win the race against a successful approval response.
          for (const previous of controlSockets) {
            if (previous === socket) continue
            controlSockets.delete(previous)
            previous.destroy()
          }
          controlSockets.add(socket)
          audioInput = parsed.audioInput === true
          ready = true
          for (const resolve of readyWaiters) resolve(true)
          readyWaiters.clear()
          continue
        }
        if (parsed.kind === 'control_result') {
          // Codex intentionally uses independent TCP connections for host -> TUI
          // control and TUI -> host structured data. A control result therefore
          // normally arrives on a token-authenticated data socket, not on the
          // socket that sent `control_ready`. The unguessable requestId below is
          // the correlation boundary; requiring the control socket here would
          // discard every real Codex response and turn approvals into timeouts.
          const requestId = asOptionalString(parsed.requestId)
          const pending = requestId ? pendingControlRequests.get(requestId) : undefined
          if (!requestId || !pending) continue
          pendingControlRequests.delete(requestId)
          clearTimeout(pending.timeout)
          const text = typeof parsed.text === 'string' ? parsed.text : ''
          if (parsed.ok === true) {
            const autoDeclinedApprovals = asAutoDeclinedApprovals(parsed.autoDeclinedApprovals)
            const approvalResolution = asApprovalResolution(parsed.approvalResolution)
            pending.resolve({
              ok: true,
              text,
              ...(autoDeclinedApprovals.length ? { autoDeclinedApprovals } : {}),
              ...(approvalResolution ? { approvalResolution } : {})
            })
          } else {
            pending.resolve({
              ok: false,
              error:
                typeof parsed.error === 'string' && parsed.error.trim()
                  ? parsed.error
                  : 'AICLI control command failed',
              ...(text ? { text } : {})
            })
          }
          continue
        }
        if (isAicliToolKind(parsed.kind)) {
          const messageId = asOptionalString(parsed.messageId)
          // Ack authenticated receipts, including duplicates/unsupported versions:
          // rejecting a bad tool extension must not jam the kernel's resend queue.
          if (messageId && !socket.destroyed) {
            socket.write(`${JSON.stringify({ token, kind: 'ack', messageId })}\n`)
          }
          const event = Buffer.byteLength(rawLine) <= 512 * 1024
            ? parseAicliToolEvent(parsed, sessionId) : undefined
          if (event && !receivedToolMessages.has(event.messageId)) {
            // Tuple encoding avoids aliasing IDs that contain a chosen separator.
            const callKey = JSON.stringify([event.threadId, event.turnId, event.itemId])
            const previous = receivedToolCalls.get(callKey)
            if (previous && (previous.completed || previous.toolType !== event.toolType ||
                event.sequence <= previous.sequence)) continue
            // The sender preserves FIFO on reconnect. Accept gaps from bounded
            // telemetry shedding, but never append stale output after completion.
            receivedToolCalls.delete(callKey)
            receivedToolCalls.set(callKey, {
              sequence: event.sequence, toolType: event.toolType,
              completed: event.kind === 'tool_completed'
            })
            if (receivedToolCalls.size > 4096) {
              receivedToolCalls.delete(receivedToolCalls.keys().next().value!)
            }
            receivedToolMessages.add(event.messageId)
            if (receivedToolMessages.size > 4096) {
              receivedToolMessages.delete(receivedToolMessages.values().next().value!)
            }
            for (const listener of toolListeners) {
              try { listener(event) } catch { /* isolate independent tool consumers */ }
            }
          }
          continue
        }
        if (typeof parsed.text !== 'string') continue
        if (!parsed.text) continue

        const messageId = asOptionalString(parsed.messageId)
        const replyId = asOptionalString(parsed.replyId)
        const taskId = asOptionalString(parsed.taskId)
        const approvalId = asOptionalString(parsed.approvalId)
        const threadId = asOptionalString(parsed.threadId)
        const turnId = asOptionalString(parsed.turnId)
        const cwd = asOptionalString(parsed.cwd)
        const reason = asOptionalString(parsed.reason)
        const persistentApprovalCommand = asOptionalString(parsed.persistentApprovalCommand)
        const resolutionSource = asOptionalString(parsed.resolutionSource)
        const approvalDecision = asOptionalString(parsed.approvalDecision)
        emitStructuredOutput({
          sessionId,
          provider,
          text: parsed.text,
          kind: asOptionalString(parsed.kind),
          messageId,
          partId: asOptionalString(parsed.partId),
          ...(replyId ? { replyId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(approvalId ? { approvalId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(turnId ? { turnId } : {}),
          ...(cwd ? { cwd } : {}),
          ...(reason ? { reason } : {}),
          ...(persistentApprovalCommand ? { persistentApprovalCommand } : {}),
          ...(resolutionSource ? { resolutionSource } : {}),
          ...(approvalDecision ? { approvalDecision } : {})
        })

        // 回执：AICLI 侧靠这条 ack 判定数据连接“还活着”。收不到 ack（半死 socket、
        // write 写进黑洞）时 AICLI 会重连并补发，从根上消除“回传一旦丢就一直丢、
        // 必须重启 AICLI”的粘滞故障。assistant_text / turn_error 等带
        // messageId 的可靠事件共用这套回执。
        if (messageId && !socket.destroyed) {
          socket.write(`${JSON.stringify({ token, kind: 'ack', messageId })}\n`)
        }
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('failed to bind AICLI structured output bridge')
  }

  const endpoint = `tcp://127.0.0.1:${address.port}?token=${encodeURIComponent(token)}`

  function writeControlPayload(payload: object): number {
    const line = `${JSON.stringify({ token, kind: 'control', ...payload })}\n`
    let sent = 0
    for (const socket of Array.from(controlSockets)) {
      if (socket.destroyed) {
        controlSockets.delete(socket)
        continue
      }
      socket.write(line)
      sent += 1
    }
    return sent
  }

  return {
    endpoint,
    args: ['--multi-ai-code-im-ipc', endpoint],
    isReady: () => ready,
    notifyTheme: (input) =>
      writeControlPayload({
        command: 'theme',
        mode: input.mode,
        bg: input.bg,
        fg: input.fg
      }),
    waitUntilReady: (timeoutMs = 5000) => {
      if (ready) return Promise.resolve(true)
      return new Promise<boolean>((resolve) => {
        const finish = (value: boolean) => {
          clearTimeout(timeout)
          readyWaiters.delete(finish)
          resolve(value)
        }
        const timeout = setTimeout(() => finish(false), timeoutMs)
        readyWaiters.add(finish)
      })
    },
    requestControlCommand: (input, timeoutMs = 5000) => {
      if (input.command === 'submit_user_message' && input.attachments?.some(a => a.type === 'audio')) {
        if (!audioInput || input.attachments.length !== 1) {
          return Promise.resolve({ ok: false, error: '当前 Codex 内核未启用原声输入，请更新并重启会话' })
        }
      }
      try { observeControl?.(input.command) } catch { /* diagnostics must not affect control */ }
      const requestId = randomUUID()
      return new Promise<AicliControlCommandResult>((resolve) => {
        const timeout = setTimeout(() => {
          pendingControlRequests.delete(requestId)
          resolve({ ok: false, error: 'AICLI control command timed out' })
        }, timeoutMs)
        pendingControlRequests.set(requestId, { resolve, timeout })
        const sent = writeControlPayload({
          requestId,
          command: input.command,
          ...(input.command === 'switch_mode' ? { mode: input.mode } : {}),
          ...(input.command === 'model' && input.model ? { model: input.model } : {}),
          ...(input.command === 'model' && input.reasoning ? { reasoning: input.reasoning } : {}),
          ...(input.command === 'btw'
            ? {
                task: input.task,
                ...(input.replyId ? { replyId: input.replyId } : {}),
                ...(input.taskId ? { taskId: input.taskId } : {})
              }
            : {}),
          ...(input.command === 'submit_user_message'
            ? {
                text: input.text,
                displayText: input.displayText,
                inputOrigin: input.inputOrigin,
                ...(input.attachments?.length ? { attachments: input.attachments } : {}),
                ...(input.replyId ? { replyId: input.replyId } : {}),
                ...(input.taskId ? { taskId: input.taskId } : {})
              }
            : {}),
          ...(input.command === 'goal' && input.goal ? { goal: input.goal } : {}),
          ...(input.command === 'resolve_approval'
            ? {
                approvalId: input.approvalId,
                threadId: input.threadId,
                taskId: input.taskId,
                turnId: input.turnId,
                decision: input.decision
              }
            : {})
        })
        if (sent > 0) return
        clearTimeout(timeout)
        pendingControlRequests.delete(requestId)
        resolve({ ok: false, error: 'AICLI control bridge is not connected' })
      })
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const pending of pendingControlRequests.values()) {
          clearTimeout(pending.timeout)
          pending.resolve({ ok: false, error: 'AICLI control bridge closed' })
        }
        pendingControlRequests.clear()
        for (const resolve of readyWaiters) resolve(false)
        readyWaiters.clear()
        for (const socket of controlSockets) socket.destroy()
        controlSockets.clear()
        server.close(() => resolve())
      })
  }
}
