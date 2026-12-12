# Multi-AI Code2.2.10 joint release

Published `2026-12-12T10:17:40Z` (2026-12-12 18:17:40 CST), marked Latest.

[GitHub Release](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261212); exact11 formal assets, frozen source/tag preserved.

Frozen product source82bc967f259853d3464073b2cb33dd4b73263b43;
Codex48d1c431f93a225bde1fc25e5465637fe86b5071; actual version
codex-cli0.177.3+multi-ai.58a34cdec0. Official stable peeled source is
58a34cdec07973026e933ce8ee6d436df11d22b9. New draft479314682/tag electron-20261212;
previous public472437777 is protected and not reused.

## Mac producer

macOS27.2 arm64, Xcode27.1, build Node22.19.0/npm10.9.3; existing user Rust1.99.1
selected by explicit path. Default Homebrew Rust1.96.1 unchanged. Source release thinLTO,
codegen-units4, debug0, incremental0, three jobs; actual final rustc opt3/thinLTO/4CG
observed. This repo's earlier target/private QA cache had been deleted with user consent,
so the formal build was cold; unrelated standalone Codex target was not overwritten.
Initial free disk33.2GiB; own producer guarded at4GiB. No unrelated data/cache was deleted.

Exact48d snapshot only preheated cargo fetch --locked arm64 and the pinned V8152.2.0/rev90a65f.
The candidate upstream resolver validated the committed manifest pin and original archive/binding.
The actual production checkout was then set to frozen82bc/48d, verified clean and exact versions.
The standard build entry copies/strips and actually runs the final binary before writing manifest.
A single producer automatically continued successful kernel to
`npm run dist:mac -- --publish never --config.directories.output=<owned mac-assets>`.
Warnings were retained, including unused/dead-code compatibility helpers and linker output;
exit0 is not described as warning-free. Existing installed App/accounts were retained.

## Actual Mac acceptance

Staging and the same readonly DMG App each passed strict ad-hoc signature, original-FD Mach-O
inspection with original bundle anchors (28 images, zero unresolved dependencies), actual
packaged SQLite/node-pty, Electron33.4.11/Node20.18.3/ABI130 gRPC client and exact helper hash,
two sessions42/undefined/42, raw real-kernel tool success0/exit7 with output returned to the
owned loopback model, natural kernel exit/reaping, actual GUI login screenshots personally
viewed, production preload app:version IPC, empty-caller-args default host PTY selecting the
new packaged kernel/isolated CODEX_HOME, --no-daemon, auth menu, Ctrl+C copy/noETX, controlled
cc:kill/reaping and GUI quit0. Owned runtime descendant identity/drain was tracked; all final
runtime gates had no timeout/forced cleanup/remaining owned PIDs. Host-controlled PTY closure
is not claimed as natural Ctrl+C exit; independent raw tool probes establish the latter.

The original Windows Node client fc8ea75e668cdbd67c7d98cf5b15d1d3fdfea7c97fcbd053e1f0156b2096400e
was archived. Darwin derivative changes platform/provenance comments only; every actual RPC,
ExecutionStarted/outcome/session/exit assertion was preserved. Protocol git blob is
b653a286d3e02ea7ea3d996161876720a184178b, same as the source and official stable candidate.
No V1 JSON probe, real model/account login or paid request was used. gRPC shutdown combines
connection close and stdin EOF; sole-EOF causality and full tool-protocol coverage are not claimed.
Public plugin features remain enabled; GUI/tool fixtures use a closed outbound proxy with
loopback bypass. Default public plugin download is not accepted by these probes.

## Preserved QA failures and corrections

First staging GUI attempt evaluated document.body before DOM creation and asserted TypeError.
The exact no-body state reproduced; treating absent body as not-ready passed the same App under
unchanged10s page/20s auth budgets. No product, auth assertion or installer bytes changed.
Second round passed all staging gates and mounted signature/native/gRPC/tool0+7, but the mounted
GUI early Inspector private require(app).getVersion query timed out10s despite a running renderer.
An instrumented identical-bundle repeat passed that lookup; its precise cause is not established.
The final version authority uses the product's existing preload app:version IPC after readiness,
still asserting exact2.2.10 under the same budget. Full final round r3 passed both bundles.
All failed/diagnostic receipts remain separate; no forced failed attempt is counted as passed.

## Transfer faults and recovery

Four accepted metadata objects uploaded and server digests matched. Whole-DMG direct upload failed;
only this attempt's proven failed starter869443657 was removed, never an uploaded object.
Original bytes split into18 verified16MiB parts. Transient GET EOF interrupted part progress;
complete pagination found already-uploaded matching objects and resume skipped them. GET transport
failures gained at most3 retries; logical identity/digest mismatches are never retried/relaxed.
Bare-SHA workflow dispatch returned HTTP422 No ref found and started no job. Dispatch through
named main after exact82bc branch verification ran48958770904 with actual head82bc, success.
Cloud transfer helper verified every part and whole SHA before uploading immutable DMG869466356;
there was no rebuild or accepted-report rewrite. Only owned verified18 remote parts were then
removed; Mac5 full-pagination identities matched all local originals, no starter/part remained.
IM carried only small manifests/reports, never the >100M DMG; cli acceptance is not delivery proof.
All metadata/publication PATCH operations must explicitly preserve tag_name and target_commitish.

## Boundaries and evidence

Mac ad-hoc signing only, no DeveloperID/notarization; no older macOS/Intel execution is claimed.
Windows producer/profile/runtime and actual signatures will be recorded from its original report.
Source410 regression tests and DEV preflights do not replace either platform's actual package gates.
Snapshot before/after source/tag/assets, producer, reports, failures and original accepted files
are retained under `.cache/release-2.2.10-20261212/`. QA FD parsing avoided the prior release's
multiple whole-binary calibration copies. No installed App replacement or Windows installer run.

## Windows producer and actual package acceptance

Original verification2,841,925B/SHA25638f5d3e4efdb40b5e935ddca85a61131f2f5a1a5f289b9a7daf83f9f376aafe8
matched the received immutable six-file manifest before further processing. Actual kernel,
copy/manifest and package all used frozen82bc/48d. Build Node24.14.0/npm11.9.0 differs
from Mac build Node22.19.0; actual packaged Electron remains33.4.11/ABI130. Windows used
existing Rust1.99.1/source thinLTO/4CG/line-tables-only/stripfalse, two jobs/incremental0;
formal kernel56m29s exit0, raw PE/copy/package exit0; compiler warnings retained.

Fourteen actual package gates passed for staging and the actual ZIP: PE/native/config/version,
production version IPC and GUI/default empty-caller-args PTY/copyCtrlC/controlled close/natural
GUI quit and descendant drain, official Rust+Node gRPC, real packaged CLI tool0/7 with output
returned to loopback model and naturalCtrlC exit0, plus installer/ZIP payload identities.
Windows executor personally viewed both login screenshots. GUI cleanup terminated[] and
remainingOwned[]; source-test leaky fixture cleanup is separate from runtime natural-exit proof.
Three actual payload inventories match657 files/1,018,532,318B; executable and installer NotSigned.

QA initially set TEMP and CODEX_HOME equal, triggering a real PATH-alias protection warning
while actual CLI version/exit were correct. Separating only fixture temp/home eliminated the
warning on the same package; no stderr assertion was dropped. A fixed CDP19531 collided with
svchost; the harness selected an OS-available port without touching that system process or
changing product/strict assertions/budgets. All original failures and final receipts retained.

Macfour metadata actual bytes and original report697d… independently matched on Windows.
Its first Python whole-object GET timed out600s after27,262,976B; failed prefix retained and
not reused as a producer file. A fresh independent Go GET completed293994660B/exit0 in404.538s;
SHA256 and SHA512 were separately recomputed and matched original/update metadata. Mac
coordinator additionally fetched the same remote object through a new directory in80.18s,
verified both full hashes, and reused no producer/part bytes. These prefetch facts were not
mistaken for final11 or publication approval.

## Accepted Mac identities

| Name | Bytes | SHA256 |
| --- | ---: | --- |
| MultiAICode-2.2.10-arm64.dmg | 293994660 | a8e585d14861482012cdbb4923c6d111d06d1dafc2ecfd97804a3988cb6c9307 |
| MultiAICode-2.2.10-arm64.dmg.blockmap | 306840 | aefc54ccab05a293b692054031935f11fbbb218b0f2a95a58675539a14ad8b44 |
| latest-mac.yml | 354 | 05ad9779ce1641ed3c246356fcda2f0b6025eb9992c2cdae102061c0ed68bb76 |
| MultiAICode-2.2.10-arm64-verification.json | 181954 | 697d7318d59d3c47e3e04801c82f69f495d7a819a11d839a246bc85357818702 |
| MultiAICode-2.2.10-arm64-SHA256SUMS.txt | 389 | 8d640d3ee700ae12e4d4d00e1b0c9782e9c7153af030d7e3b711cef8d269d8c2 |

Producer actual steps: mac-kernel-build exit0/1632.41s, mac-package exit0/65.09s.

Inventory: 537 entries/786453236B, SHA256 `d245c28d4277d3b937ff24ad90890c17086322e6ef54dbef07d50a3e35d40a7f`.

## Accepted Windows identities

| Name | Bytes | SHA256 |
| --- | ---: | --- |
| MultiAICode-2.2.10-x64.exe | 259698868 | 5358aedfc3278f5d0b653dd39ae0405066000fc1334b3c69e817901f6e3d889d |
| MultiAICode-2.2.10-x64.exe.blockmap | 266257 | 310fe7375f762b70c7af22d1683e12b6c855f08ab3a1ce6c7feaf7357e12f31e |
| MultiAICode-2.2.10-x64.zip | 350041901 | 6d39cf184e35343bfae0a706341cfffc1c222ba01a41010c4938b5ecb48401fb |
| latest.yml | 350 | 20838cdb706b2c084dd32ce515852b53220831924ffb9932ae47caefcd7f6b6c |
| MultiAICode-2.2.10-win32-x64-verification.json | 2841925 | 38f5d3e4efdb40b5e935ddca85a61131f2f5a1a5f289b9a7daf83f9f376aafe8 |
| MultiAICode-2.2.10-win32-x64-SHA256SUMS.txt | 478 | e888dcca6a712c388961391f20f0316ed42fe883ac2c1c366881dab9490ae44c |

## Final independent binding and publication

Coordinator actually downloaded all six Windows remote objects, not producer/IM binaries:
all SHA256 matched peer original manifest and server digests; five-entry sums and independently
recomputed installer SHA512/size matched raw latest.yml. Mac four-entry sums also matched.
The Windows peer separately read actual complete remote Mac DMG and both hashes, four Mac
metadata bytes/original report, all11 fully paginated IDs/name/state/size/digest and both updater
linkages. Original report/spec bytes remained unchanged after first upload; no existing uploaded
object was clobbered, no hidden starter/part/extra object remained. Old public472 asset identities
were re-read unchanged. Both sides approved exact11 before publication; prefetch was not permission.

The publication PATCH explicitly retained electron-20261212, target82bc, draftfalse,
prereleasefalse and make_latest=true. Published response, Latest479314682 and all11 immutable
identities passed; coordinator public unauthenticated checks passed Latest479314682, tag commit82bc, gitlink48d,
complete paginated11 with bound IDs/size/digest/state, both raw sums4+5, both public updater
files and recomputed local original SHA512/size, old472 assets unchanged and page HTTP200.
No GitHub credentials/cookies were supplied; curlrc was ignored and the existing explicit
loopback proxy was used. Public checkedAt evidence is in public-unauthenticated-verification.json.
All local task-owned evidence and accepted files are retained; unrelated historical caches/data,
default tools and installed programs were not deleted/replaced. Own readonly QA mount was
non-forcibly detached after acceptance, leaving source DMG/staging/files intact.
