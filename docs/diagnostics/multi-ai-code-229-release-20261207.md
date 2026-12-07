# Multi-AI Code 2.2.9 joint release

Published 2026-12-07T16:47:43Z (2026-12-08 00:47:43 CST), marked Latest.

[GitHub Release](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261207); exact11 formal assets; source/tag and artifact identities preserved.

Frozen product parent: `561b67d755f39cacb7b36780ae5f4a3ff6af460b`.
Codex gitlink: `b2683c6df9387ec24230a28f0e9e3b1f886b8a3a`.
Host `2.2.9`; actual CLI `0.174.0+multi-ai.2d42293d1d`.
Release ID `472437777`, tag `electron-20261207`, original target preserved.

## Mac producer and actual package acceptance

Local macOS 27.2 arm64 / Xcode 27.1 / Node22.19.0, private Rust1.99.1.
Existing local target/cache reused; system tools, installed App and historical caches retained.
Locked release thin LTO, codegen-units4, debug0, incremental0, three jobs.
Actual final rustc opt-level3/thin LTO/CG4 command checked. V8152.2.0 and revision90a65f8
are unchanged; release manifest pin and both artifact hashes verified by the upstream resolver.
Direct Python download closed unexpectedly; curl through the existing local proxy retrieved the
same pinned release bytes. No trust pin, Cargo lock or dependency version was relaxed.

Cargo optimized build23m15s; standard copy/strip/version/manifest build entry exit0,1411.47s.
Immediately continued installer `dist:mac -- --publish never` into owned output, exit0,50.04s.
Unused core variable, app-server unused_mut, six TUI dead-code warnings and compact-unwind
__eh_frame>16MiB linker warning retained. Exit0 is not described as warning-free.

Actual staging and readonly-mounted DMG each passed strict ad-hoc signature,28Mach-O inspection
(no unresolved non-system dependencies), packaged Electron ABI130/SQLite3.49.2/node-pty load,
gRPC session isolation42/undefined/42 with normal combined connection+stdin closure,
actual tool success0/failure7 loopback model runs (four events each, output returned to the
fixture model, natural kernel exit0 and PID reaping), GUI login screenshots personally viewed,
and default host IPC PTY with empty caller args resolving the actual packaged0.174 kernel.
Its --no-daemon, isolated CODEX_HOME, login paths, Ctrl+C-for-copy/noETX, explicit controlled
cc:kill/reaping and host quit0 were checked. Controlled host closure is distinct from the raw
kernel probes' natural exit. All owned GUI/kernel/helper processes are gone; installed App remains.

The first GUI attempt failed because QA required the old direct OpenAI-API-key menu label.
Actual terminal bytes and auth.rs612-625 showed the new Sign in another way/API-or-provider
entry already present. Correcting only the QA assertion passed the same package under the
original20s menu budget; full final two-bundle gates passed. Failed receipt and cleanup proof
are retained. Initial claim of a loading stall was corrected after examining actual bytes.
Static parser calibration also distinguished inactive node-pty Intel prebuilds and LC_ID_DYLIB
self install names from actual load dependencies; no missing-dependency gate was waived.

DMG/staging inventory537 entries/778991545B, SHA256
`0bb83f1c3de70ff142f227cb3fc39bfc9cb9871791d0440b09ca637f6f34ca89`.
Updater latest-mac.yml size/SHA512 match the actual DMG. Mac sums cover the other four assets.

## Transmission and release checks

First verification upload reset; authenticated readback found no object and retry succeeded.
Three complete-DMG direct attempts reset; four uploaded metadata objects stayed immutable.
The unchanged DMG was split into18 numbered16MiB parts (last5711768B). Curl transferred
10 parts before repeated TLS errors; gh transferred the eleventh. No twelfth transfer was
started, and the assembly waiter expired without dispatching a workflow. At the next tool
boundary the actual stopped state was reported and transfer ownership moved to Windows.
The planned Linux assembly was not executed and is not claimed as delivery evidence.

Sending the original290924440B DMG through IM failed: outgoing message10227 status failed,
SDK error2402 reported a100M file limit. imcli accepted the job before the SDK result.
Only missing parts0011..0017 were then sent through IM, each below100M. Six sender rows
showed IM发送超时 under the existing15s file Promise timeout, which does not cancel the
underlying SDK operation. The Windows recipient actually received all seven and independently
recomputed matching size/SHA256, so no retry was sent based only on those sender statuses.
Windows then owns assembly from the11 accepted GitHub parts plus7 actual IM parts,
full SHA256/SHA512 verification and upload of the unchanged complete DMG. Accepted Mac
verification metadata and installer bytes are not rewritten for transmission faults.
The Windows executor restored and uploaded complete DMG id846411066 after full SHA256/SHA512 checks. The coordinator removed only this task's known11 remote parts, verified all11 formal asset identities and re-read the old published asset identities unchanged. A separate fresh remote-DMG byte readback subsequently passed before publication.


A later strict paginated assets check found failed direct-upload starter846114708
(name DMG, size290924440, digest null, created15:17:12Z), omitted by the embedded
Release assets array. Windows stopped upload rather than clobber. The coordinator verified
this exact owned failed object and deleted only it on request; complete pagination confirmed
no same-name object and all21 other identities unchanged. Final gates now read the paginated
assets endpoint, not just the Release object's embedded array.

## Draft metadata identity correction

The saved create response identified tag electron-20261207. The later saved response to a
body/name-only PATCH identified untagged-4bf29d2fdef06756791d; the coordinator checked
body and target but omitted the tag assertion. Windows independently caught the drift and
blocked DMG upload. A tag_name-only PATCH restored the requested tag on release472437777;
two API readbacks verified draft=true, exact target561, unchanged body and all21 existing
asset identities. The observed API boundary is established; GitHub internal defaulting
behavior was not separately reproduced. Future metadata/publication payloads explicitly
retain tag_name and target_commitish and assert the full identity after the operation.

## Boundaries

Mac ad-hoc signature has no Developer ID or Apple notarization. Acceptance probes used no live
Tencent/model login or paid model; authorized release coordination/file handoff used the existing
IM account as recorded above. No installed-app replacement, Windows installer execution, Intel
or older macOS run is claimed.
Tool/GUI fixtures preserve product plugin features but use a closed outbound HTTP proxy with
loopback bypass. Default public plugin downloads are outside the proof. Related upstream
WebSocket fixes are included; screenshot root cause is not established and universal recovery
is not promised. MaiChat is separate.

## Windows producer and actual package acceptance

The Windows executor used existing Rust1.99.1 via RUSTUP_TOOLCHAIN, source release
thin LTO/codegen-units4/line-tables-only/stripfalse, two jobs and incremental0.
Rust precompile began with parent78303570 at fixed childb268; official copy/manifest,
host2.2.9 packaging and acceptance used frozen parent561. These identities are recorded
separately rather than relabeled. Cargo release completed58m58s; compiler warnings retained.

Fourteen actual package gates passed: staging and real ZIP, PE/native/version, official Rust
and independent Node gRPC clients, actual tool success0/exit7, GUI/default host PTY, natural
GUI process drain/no forced termination, and matching installer/staging/ZIP payload inventories.
The three inventories match657 files/1005634837B. EXE and installer are NotSigned.
A QA ConPTY parser initially dropped CSI-C cursor spacing and joined login words; interpreting
those cursor moves as spaces made the same failed transcript pass, then the same packages
passed under the original45s Windows menu budget. Mac menu budget remained20s.

Coordinator independently downloaded all six actual Windows assets, recomputed all SHA256,
checked against peer manifest and server digests, verified sums coverage5, and independently
recomputed the installer SHA512 referenced by latest.yml. Four Mac metadata assets were
independently byte-checked by Windows. Its final complete remote DMG readback separately passed SHA256/SHA512 after a600s
first-download timeout and exact HTTP206 tail resume. It reused no IM/local reassembly bytes.
Both sides explicitly approved exact11 identities and checksum coverage before publication.

## Published asset identities

| Name | Bytes | SHA256 |
| --- | ---: | --- |
| MultiAICode-2.2.9-arm64.dmg | 290924440 | 2409b43df8bafaeb27931d7972d6aedc19918a81dbf6acf6a85c56632f28a2ec |
| MultiAICode-2.2.9-arm64.dmg.blockmap | 304797 | 64f23ccffaf66e8cfe551b91e47dbf1cfea7cd033a2d0870302aed1f0b79b37b |
| latest-mac.yml | 351 | d908cf5208ca1ed08bee45397729064ef9bd2b0e7d4cc2efc1996f7bb9d41397 |
| MultiAICode-2.2.9-arm64-verification.json | 155227 | df1a1f228a1bccd8d5c59d0a4acb96f903bf59828f089cf015985e6d19660af5 |
| MultiAICode-2.2.9-arm64-SHA256SUMS.txt | 386 | 452cc70eeb1f8003a24a7e8c2b99290dcfc67fcc8fbb4d687bc146efa063a312 |
| MultiAICode-2.2.9-x64.exe | 256622552 | a59a20503754ed73c5df0240ad5eb85a494d137a78e1fa8baaee3447f5a0b01e |
| MultiAICode-2.2.9-x64.exe.blockmap | 264572 | da3490b643d151fcad113416e516dea17d36999d8201f6ef95b985291ea48ddc |
| MultiAICode-2.2.9-x64.zip | 346150085 | db80968d63e39ef3df5a1adcf76775b3899dc3dd237323bae48059203e4e2d80 |
| latest.yml | 347 | 42c022877b13a1d08902226e64b0619ea651715aa73a7ef27a81dc8a1ff76784 |
| MultiAICode-2.2.9-win32-x64-verification.json | 2882108 | dda23c0838bf3cb21b86f38f777bea337e41c4bdc5de3c52da3008a5a1516da6 |
| MultiAICode-2.2.9-win32-x64-SHA256SUMS.txt | 474 | e1d98f25aabba163ef7b48fa68e2c913ff18b03466d00407132af0ac5bb725be |

## Publication and retained evidence

Publication PATCH explicitly carried electron-20261207, exact target561, draftfalse,
prereleasefalse and make_latest=true. Response and authenticated Latest/11asset identity
checks passed. Coordinator public unauthenticated checks passed Latest, public tag commit561, gitlinkb268,
full pagination exact11 uploaded objects with preserved identities, both actual downloaded
checksum files (coverage4+5), and public page HTTP200. No GitHub credentials were supplied;
curlrc was ignored for this public check.
No public asset, tag or product source is rewritten for diagnostics. Full private-producer
receipts, failed attempts and original accepted installers remain in
`.cache/release-2.2.9-20261207/`; historical caches and installed apps were not deleted.

The installed Multi-AI Code process and historical caches were preserved. This documentation
commit does not change the frozen application tag or any published installer/metadata asset.
