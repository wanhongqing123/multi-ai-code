# Codex tool IPC → remote IM

The dedicated tool subscription remains independent of assistant replies. A separate
forwarder now sends tool events to the originating remote-IM peer, for MaiChat tool
card rendering. It does not send tool detail as ordinary assistant text or introduce
an execution/control API on the receiving client.

## Authority and transport

`toolForwarding.ts` requires exact session/task/reply/project identity, a current
account security generation and renderer runtime, allowed peer, enabled automatic
reply and no local takeover/revocation. There is no sole-task fallback. Async config
reads preserve their original generation/task object; renderer and SDK refresh
paths authorize again before every fragment. No old-account queue is replayed into
a new account. Main and renderer have independent bounded tool queues (32 events /
2 MiB plus one in-flight operation), protecting ordinary replies and approvals.

Persistent C2C custom data uses namespace `multi-ai-code-tool`, version 1:

```json
{"namespace":"multi-ai-code-tool","version":1,"transferId":"message-id:nonce","sourceSessionId":"session-id","partIndex":0,"partCount":1,"data":"BASE64_BYTES"}
```

Each part contains at most 5120 raw UTF-8 bytes and at most 8192 serialized custom
bytes; the full original AicliToolEvent is at most 512 KiB/128 parts. Identity is
nonblank, valid Unicode and at most 256 UTF-8 bytes; Base64 is canonical. Serialized
JSON containers are limited to 64 levels. Assemble raw bytes before decoding UTF-8,
including when a multibyte character crosses a fragment boundary.

SDK `messageControlInfo.excludedFromUnreadCount/excludedFromLastMessage` is set only
for tool fragments. They remain in roaming history, without inflating SDK/server
unread or replacing ordinary chat previews per fragment. Custom description is
empty, so no per-fragment offline push is requested. Ordinary text/approval sends
are unchanged. These options and the 12 KB SDK message budget are documented in
[the official Web SDK guide](https://www.tencentcloud.com/document/product/1047/47993).

## Receiver and limits

MaiChat's portable `SessionIM/MaiRemoteToolEvents` shares the codec/reducer across
platforms. The current Mac Desktop consumer recognizes live and roaming frames,
upserts one display-only card, restores partial transfers/cards from its own store,
and excludes the protocol from Agent input, search and context import. It reuses
existing collapsible tool widgets and updates them in place.

[MaiChat receiver/UI contract](https://github.com/wanhongqing123/MaiChat/blob/main/docs/design/remote-im-tool-cards.md)
contains card identity, receiver budgets, bounded roaming completion and UI rules.

Tool queue pressure or SDK errors can discard updates, including lifecycle events;
there is no unlimited/guaranteed terminal delivery. Incomplete fragments are not a
successful completed card. Old clients ignore unknown custom messages rather than
turning them into model input. Source status/sequence and truncation flags are kept.

## Verification scope

Typecheck, production host build and remote-IM tests pass. Real newly built Codex
Shell success/exit7 events were encoded by this TypeScript encoder and consumed by
the actual C++ receiver executable. A reversed 17-fragment / 77 KB Chinese+emoji
payload roundtripped; 64-level arguments pass both codecs and 65 levels are rejected
before sending. SDK tests verify persistent custom creation, per-fragment authority,
message-control flags, and unchanged ordinary/approval sends.

Mac receiver build/UI/screenshots/recording and receiver regression tests are recorded
in the MaiChat diagnostic. Real Tencent Cloud two-account delivery remains pending
specified test usernames; installed applications/accounts were not replaced. No
mobile UI, Windows/older-macOS execution, model/paid request or new Release is claimed.
