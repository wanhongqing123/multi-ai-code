# Codex IM IPC tool events v1

This is an additive extension of the local, token-authenticated JSONL TCP bridge
selected by `--multi-ai-code-im-ipc`. It does not change Tencent IM metadata,
MaiChat wire messages, app-server, or remote UI rendering.

## Events and identity

| kind | Payload | Meaning |
| --- | --- | --- |
| `tool_started` | `item`, `truncated`, `originalBytes` | Upstream tool item at start |
| `tool_output_delta` | `delta`, `outputKind` | Command/file output or MCP progress |
| `tool_completed` | `item`, `truncated`, `originalBytes` | Authoritative completed item, including failure/decline |

All events carry `protocolVersion: 1`, `messageId`, `threadId`, `turnId`,
`itemId`, `toolType`, and a per-call monotonic `sequence`, starting at zero.
The existing originating route supplies `replyId` and optional `taskId`.
The host adds `sessionId` and `provider: 'codex'`. Use the complete
`(sessionId, threadId, turnId, itemId)` identity, not tool name or process ID.

`item` is the existing camelCase `ThreadItemPayload`, preserving its fields:

- `commandExecution`: command, cwd, processId, source, commandActions, status,
  aggregatedOutput (combined stdout/stderr), exitCode, durationMs.
- `mcpToolCall`: server, tool, arguments, status, result, error, durationMs.
- `dynamicToolCall`: namespace, tool, arguments, status, contentItems, success.
- `fileChange`, `webSearch`, `imageGeneration`, `collabAgentToolCall`,
  `imageView`, `sleep`: their upstream item fields, without an invented second schema.

A failed command is a `tool_completed` item with failed status/exit code, not a
turn-level `turn_error`. A completion can arrive without a start and is usable
on its own. Tools with no incremental output still have lifecycle snapshots.
MCP progress has `outputKind: 'progress'`; command/file text has `'output'`.
Command deltas are the server's combined stream, not separately labeled stdout
and stderr. Unified exec subscribes after process creation, so very early output
may exist only in the completed snapshot; short commands may produce no deltas.
Do not treat concatenated deltas alone as the authoritative captured output. The legacy file-output notification is supported if received,
though upstream no longer normally emits it. This extension does not fabricate
streaming output for tools that only provide a completed result.

## Routing, delivery and limits

Only live items for a currently bound remote-IM turn are forwarded, following the
same input-owned route as assistant replies. History/resume replay, local takeover,
foreign threads, unbound turns, duplicate lifecycle events and output after
completion are excluded. This is not a global subscription to all local TUI work.
Per-call sender state is removed with its route; finishing a turn does not alter
normal TUI rendering.

Messages use the existing ack/reconnect transport. `ack` means the host received
the IPC frame, not that a phone received it. The new host acknowledges authenticated
unsupported/malformed tool extensions but does not publish them. A nonempty
compatibility `text` label allows older hosts to ack and discard unknown kinds;
it is not assistant output. Old kernels continue to work without emitting tool events.

Output is split at UTF-8 boundaries into at most 16 KiB chunks. Snapshots larger
than 256 KiB explicitly set `truncated: true`, retaining identity and small
presentation/status fields; `originalBytes` is the original serialized size.
The flag describes bridge-side truncation only; upstream may already limit captured
command output. Never interpret an omitted large result as an empty successful result. The host
rejects tool frames larger than 512 KiB.

Output ingress and the unacked tool queue are bounded. Lifecycle snapshots normally share that FIFO, falling back to the existing normal
ingress when it is full so stdout saturation alone does not reject a completion.
Pending telemetry is shed before lifecycle snapshots; neither can evict ordinary
assistant replies or security approvals. Under saturation, tool detail can be shed; sequence
gaps make that visible. There is no unlimited or disk-backed delivery guarantee.
The host suppresses retransmissions using message IDs and per-call sequence
watermarks/completion barriers, retaining the most recent 4096 call identities
and 4096 message IDs per bridge. Deduplication outside that bounded history is
not promised. Keep callbacks short; observer exceptions are isolated.

On output-ingress saturation, lifecycle snapshots may overtake waiting output. A
completed snapshot closes that call; late deltas are ignored. When `truncated`
is true, that means the full output may be unavailable and must not be presented
as complete. Lifecycle snapshots can themselves be shed at the pending-queue
limit, so terminal delivery is not unconditional.

Tool events and assistant text are independent subscriptions. In particular, an
`assistant_final` can arrive before queued tool events: do not unsubscribe from
tool events merely because an assistant response completed. A complete snapshot
is authoritative over accumulated deltas; a truncated snapshot explicitly limits
that recovery guarantee.

## Ordinary host subscription

```ts
import { addAicliToolEventListener } from '../../electron/aicli/structuredOutputBridge.js'

const unsubscribe = addAicliToolEventListener(event => {
  if (event.sessionId !== selectedSessionId) return
  if (event.kind === 'tool_output_delta') {
    consumeToolOutput(event.itemId, event.sequence, event.delta, event.outputKind)
  } else {
    consumeToolSnapshot(event.item, event.kind, event.truncated)
  }
})
// Call when this consumer is disposed, not on each assistant_final.
unsubscribe()
```

This API shares the same production notification path as model-invoked tools;
ordinary host consumers need not invoke an LLM tool to subscribe. The subscription itself does not forward or persist tool contents. The separately
authorized [remote-IM forwarder](remote-im-tool-forwarding.md) now carries them as
display-only custom messages to MaiChat, without mixing them into ordinary replies.
