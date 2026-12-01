import type { RemoteImOutgoingToolEvent } from '../../electron/remote-im/toolForwarding.js'
import { isRemoteImToolFrame } from '../../electron/remote-im/toolForwarding.js'
import type { TencentImRuntime } from './tencentImClient.js'

const MAX_QUEUED_TOOL_EVENTS = 32
const MAX_QUEUED_TOOL_BYTES = 2 * 1024 * 1024

/** Independent bounded lane: SDK stdout transfers never join the ordinary reply/approval queue. */
export function createRemoteImToolDeliveryQueue(input: {
  getRuntime(): TencentImRuntime | null
  isCurrent(event: RemoteImOutgoingToolEvent, runtime: TencentImRuntime): boolean | Promise<boolean>
  onFailure?(event: RemoteImOutgoingToolEvent, reason: 'stale' | 'send-failed' | 'overflow'): void
  pause?: () => Promise<void>
}) {
  const pending: { event: RemoteImOutgoingToolEvent; bytes: number }[] = []
  let queuedBytes = 0, closed = false, running: Promise<void> | null = null
  const pause = input.pause ?? (() => new Promise(resolve => setTimeout(resolve, 50)))
  const failed = (event: RemoteImOutgoingToolEvent, reason: 'stale' | 'send-failed' | 'overflow') => {
    try { input.onFailure?.(event, reason) } catch { /* observers do not own the delivery queue */ }
  }
  async function drain() {
    while (!closed && pending.length) {
      const next = pending.shift()!
      queuedBytes -= next.bytes
      const { event } = next
      const runtime = input.getRuntime()
      let stale = false
      const isCurrent = async () => !closed && input.getRuntime() === runtime && runtime !== null &&
        await input.isCurrent(event, runtime)
      try {
        if (!runtime?.sendToolFrame || !await isCurrent()) {
          failed(event, 'stale'); continue
        }
        for (const frame of event.frames) {
          // Check both here and inside the runtime after an awaited credential refresh.
          if (!await isCurrent()) { stale = true; break }
          await runtime.sendToolFrame(event.toUserId, frame, { isCurrent })
          if (!await isCurrent()) { stale = true; break }
          await pause()
        }
        if (stale) failed(event, 'stale')
      } catch { failed(event, 'send-failed') }
    }
  }
  function start() {
    if (running || closed) return
    running = drain().finally(() => {
      running = null
      if (!closed && pending.length) start()
    })
  }
  return {
    enqueue(event: RemoteImOutgoingToolEvent): boolean {
      if (closed || !event.frames.length || !event.frames.every(isRemoteImToolFrame)) return false
      const bytes = event.frames.reduce((total, frame) => total + new TextEncoder().encode(frame).byteLength, 0)
      if (bytes > MAX_QUEUED_TOOL_BYTES) return false
      while (pending.length >= MAX_QUEUED_TOOL_EVENTS || queuedBytes + bytes > MAX_QUEUED_TOOL_BYTES) {
        // Prefer lifecycle snapshots over queued stdout. Overflow is explicit and
        // receivers still use sequence gaps / truncated completion snapshots.
        if (event.kind === 'tool_output_delta') { failed(event, 'overflow'); return false }
        const delta = pending.findIndex(item => item.event.kind === 'tool_output_delta')
        const [discarded] = pending.splice(delta < 0 ? 0 : delta, 1)
        queuedBytes -= discarded.bytes
        failed(discarded.event, 'overflow')
      }
      pending.push({ event, bytes }); queuedBytes += bytes; start()
      return true
    },
    close() { closed = true; pending.length = 0; queuedBytes = 0 },
    async idle() { while (running) await running },
    size() { return { events: pending.length, bytes: queuedBytes } }
  }
}
