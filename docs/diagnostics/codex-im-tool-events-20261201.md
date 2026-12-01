# Codex tool IM IPC integration (2026-12-01)

## Scope and acceptance

User requested tool type, command/arguments, output and completion information
like a Codex Shell card. Confirmed scope: Codex-to-host protocol and subscription
only; remote IM UI/cards and Tencent message transport remain unchanged.

Baseline parent `e2f892fc0b844ec3372aeaf4136467ce7e841c64`, Codex
`6e09a1b58f759848942e3d5b7653ab714f045ada`. The user's explicit request requires
new sending points inside the Codex submodule; changes are isolated to its custom
TUI bridge and committed separately. No upstream core/model/agent architecture
or app-server protocol changes.

Expected operation: submit a remote-routed task, observe a tool start with original
item fields; receive real output deltas or MCP progress; receive a completed
snapshot preserving success/failure and exit code. Identify events by session,
thread, turn and item. Replay/foreign routes and retries must not duplicate work,
and existing replies, control results and approvals must retain their behavior.

## Implementation

- Added versioned `tool_started`, `tool_output_delta`, `tool_completed` events.
- Nine upstream tool item categories pass their existing camelCase fields through.
- Host `addAicliToolEventListener` is separate from ordinary assistant listeners;
  no tool contents are forwarded to Tencent IM or remote message history.
- Live source routing, lifecycle deduplication, per-call sequences, UTF-8 chunks,
  explicit snapshot truncation and bounded receipt/call history are documented in
  [the protocol](../design/codex-im-tool-events.md).
- Stdout ingress is bounded separately; pending tool details cannot evict ordinary
  replies or security approvals. Lifecycle can bypass queued deltas on ingress saturation; completed
  snapshots are authoritative, subject to the explicit truncation flag.
- Reconnect replays existing pending frames before fresh frames. The stale-stream
  watchdog runs even during continuous output and writes have a timeout.

## Reproduced implementation boundary

During review, a real TCP black-box test sent 4097 different output events then
retransmitted the first. A 4096-message receipt-only cache emitted that old event
again. Fixed by adding per-call sequence watermarks and a completion barrier,
retaining message-ID deduplication as additional protection. Regression verifies
old-ID and same-sequence/new-ID retries, late output, tool type conflicts and
session/thread/turn/item isolation. History remains explicitly bounded; there is
no unlimited exactly-once guarantee.

## Verification

Platform: macOS 27.2 arm64. Private Rust 1.99.1; dev profile debug=0,
incremental=0, three jobs, 8 MiB Rust test stack. Global Homebrew Rust remains
unchanged. Build/QA outputs are under `.cache/tool-ipc-20261201/`; no installed
application, real account or released binary is replaced.

- New Rust notification/capture tests: 7 passed, including all nine snapshots,
  actual command lifecycle/failure, MCP progress, nested dynamic results,
  replay/wrong-route/late-event suppression, Unicode chunks, route cleanup and
  explicit large-result truncation.
- Rust bridge/approval/control/reconnect/backpressure tests: 14 passed.
- Related Rust IM regressions: 47 passed (includes the new seven).
- Host bridge/tool protocol tests: 25 passed.
- Typecheck, host build and source line-width checks passed.
- Host remote-IM suite: 48 files, 507 passed / 2 skipped with two test workers.
  Initial default-parallel run during Rust/host compilation hit three 5-second
  Git Diff fixture timeouts and a cleanup ENOTEMPTY. The unchanged seven-case file
  passed alone at its original timeout, and the full suite passed with limited
  worker concurrency; no assertion/product/test timeout was weakened.

Actual new CLI compiled successfully with Rust 1.99.1. The final incremental
build exited 0 in 65.04s; warnings include pre-existing unused wrappers/Windows
helpers and the linker compact-unwind `__eh_frame` >16 MiB warning. These are not
reported as zero-warning builds. Actual executable:
`.cache/tool-ipc-20261201/target/debug/codex`, version
`codex-cli 0.172.0+multi-ai.3d86e43b07`, SHA256
`0ec78a1dbd43f730c3307bc81e8b8bc77544781d1d296883da15fde76a43569e`.

Two formal runs used that new executable and freshly bundled production host
bridge, the installed Electron/node-pty only as the PTY harness, isolated
HOME/CODEX_HOME/workspace, and a loopback-only Responses SSE fixture:

- Success: actual exec_command prints two markers, tool lifecycle sequences
  0/1/2/3 (start/two deltas/complete), original command and aggregated output,
  completed/exitCode0, consistent thread/turn/item/reply/task IDs.
- Failure: same actual command output followed by exit7; completed snapshot
  preserves failed/exitCode7, and the model follow-up receives the actual result.
- Both retain the ordinary assistant final; kernel Ctrl+C exits naturally 0,
  owned PID is reaped, no timeout/forced kill. Outer runs took 9.044s/9.15s.
- The first formal probe incorrectly required immediate startup stdout to appear
  in deltas. All three IPC phases and complete output already arrived, but the
  initial prefix appeared only in aggregatedOutput. Upstream unified_exec
  async_watcher subscribes after process creation; a broadcast subscription does
  not replay earlier bytes. The local test command now waits 0.3s before printing,
  keeping both original live-marker and final-output assertions intact. No
  production behavior or assertion was removed to hide the boundary. Consumers
  must use completed snapshots rather than assume deltas are a complete log.
- Earlier old-kernel runs only calibrated the fixture/model provider and do not
  count as new-protocol verification. No real account/model/paid call was made.

Verified implementation is committed in Codex
`0d9fd1cd1684d28f470769552113c23a4bb377f8` and pushed to its existing
`multi-ai/im-bridge` branch. Runtime binaries were built from the identical
working-tree implementation before the commit; this is a dev acceptance build,
not a new packaged release or an installed-app update.

## Compatibility and boundaries

Reviewed MaiChat desktop `TimSdkRemoteIMClient.cpp` metadata/activity namespaces;
the Tencent wire format is unchanged. Older hosts acknowledge/discard unknown
kinds via the compatibility label; older kernels emit no new tool events. Old
assistant/control/approval tests remain in the verification selection.

No remote UI rendering, Tencent delivery, Windows runtime execution, production
model/account call, installer or GitHub release is claimed by this change.
