# Multi-AI Code 2.2.10 release plan

> **For agentic workers:** Use superpowers:subagent-driven-development for isolated QA preparation and review. Root owns the main branch, version freeze, Windows producer and final verification. The user's main-only rule overrides worktree defaults.

**Goal:** Publish a verified Windows x64 and Mac arm64 GitHub Release containing the accepted Codex 0.177.3 custom source, while retaining installed applications and user data.

**Architecture:** Freeze one parent commit with child `48d1c431f93a225bde1fc25e5465637fe86b5071`. Build optimized kernels through the repository entry and package into new output directories with `--publish never`. Verify actual staging and extracted installers before uploading to a new draft. The Mac coordinator publishes only after both executors independently agree on all eleven immutable asset identities.

**Tech Stack:** Electron 33/ABI130, Node22, Rust1.99.1, pinned rusty-v8 152.2.0, MSVC x64, macOS arm64, electron-builder NSIS/ZIP/DMG, GitHub Releases.

## 1. Freeze identity and version

- [x] Verify current main/child, original untracked data and published latest. Latest checked as 2.2.9 / electron-20261207 / 472437777; retain old assets and tags.
- [x] Set `package.json.version`, `package-lock.json.version` and `packages[""].version` to `2.2.10` without changing dependencies.
- [x] Calibrate the existing verify/upload workflow version literals to `2.2.10`, CLI `0.177.3+multi-ai.58a34cdec0`, child `48d1c431f93a225bde1fc25e5465637fe86b5071`. Preserve draft/target checks and no-clobber behavior. Local production acceptance/upload remains independently guarded.
- [x] Write user-facing notes in `docs/releases/electron-20261212.md`: stable upstream update and background IM approval fix; do not promise the reported transport disconnection was reproduced or universally fixed.
- [x] Check JSON versions, parse workflow YAML and compile embedded Python, inspect scoped diff, commit/push only release files. Capture exact parent via `git rev-parse HEAD` in `.cache/release-2210-context.json`. Send exact freeze to Mac; do not move it for later documentation.

## 2. Windows optimized producer

- [x] Prepare `.cache/release-2210-kernel.py` and `.cmd` from the established 229 producer, requiring the frozen parent and child and clean tracked trees. Use source release thin LTO, four codegen units, line-tables-only, strip=false, two jobs, incremental=0; do not override the source release profile or global tools.
- [x] Run `cmd /d /c .cache\release-2210-kernel.cmd`, preserving `.cache/release-2210-kernel.log` and kernel receipt. Validate pinned V8 through `scripts/resolve-codex-v8-env.py` before Cargo.
- [x] Audit raw PE imports before execution; repair only owned runtime deployment if necessary. Run the official `node scripts/build-aicli-codex.mjs` entry under the same release environment, verify actual version and manifest sourceCommit, and record hashes/profile/warnings.
- [x] Run typecheck, line-width, IM and packaging/launch regressions justified by the version/package changes. Reuse the already accepted child source tests as source evidence, not as release binary evidence.
- [x] Run `npm run dist:win -- --publish never --config.directories.output=.cache/electron-20261212-win32-x64` after the freeze, with build logs/receipt and automatic continuation after the kernel succeeds. Do not execute the installer.

## 3. Actual Windows artifact acceptance

- [x] Adapt new ignored `release-2210-*` QA helpers, preserving old 229 evidence. Require exact frozen identities, host 2.2.10, actual CLI0.177.3 and current gRPC protocol; review QA source assumptions before running.
- [x] Extract the actual ZIP and statically extract the NSIS payload using existing 7-Zip helpers. Compare complete payload inventories, including elevate.exe; never run NSIS or replace the installed App.
- [x] Static PE preflight first; actual version/config and SQLite/node-pty/ABI130 load from staging and ZIP with an isolated bare system PATH.
- [x] Run packaged helper through official Rust and independent Node gRPC clients: one host/two sessions/42/undefined/42/close and normal exit.
- [x] Run actual local tool fixtures for exit0 and exit7, checking returned output, complete IM tool lifecycle and process exit. Keep model traffic loopback-only, retain product flags and use process-scoped egress restrictions for fixture dependencies.
- [x] Run isolated actual GUI and normal host IPC default PTY with no caller args: personally inspect the login page, require the packaged kernel path/version, current three login entries, Ctrl+C copy protection, explicit controlled close, natural GUI quit and process reclamation. No real account or paid model requests.
- [x] Generate Windows verification JSON plus sums covering the other five assets. Verify actual installer SHA512/size against latest.yml and record signature status and untested boundaries.

## 4. Joint upload and publication

- [x] Mac coordinator creates `electron-20261212` draft against the exact freeze and supplies numeric ID. Only upload new Windows six assets there; no overwrite, old release changes, or early publish.
- [x] Verify complete paginated assets after uploads, including starter objects omitted from embedded arrays. Only the owner may remove a specifically verified failed object or its known temporary parts.
- [x] Independently download/hash the Mac five assets, compare both checksum manifests and updater SHA512, verify all eleven names/IDs/sizes/digests/states and exact draft/tag/target. Mac independently does the Windows six.
- [x] Coordinator publishes with explicit tag/target/draft=false/prerelease=false/make_latest; both sides anonymously verify public tag/gitlink/latest/full pagination/checksum bytes/page. Keep final artifact identities immutable.
- [x] Send whq-iphone the public URL and actual results with UTF-8 Base64 through imcli, record start/end/duration, preserve all outputs, and commit only final diagnostic documentation after the frozen release source.

Completed: Published 2026-12-12T10:17:40Z; Root independent anonymous public verification passed. Actual Windows corrections and immutable asset identities are recorded in docs/diagnostics/multi-ai-code-2210-windows-release-20261212.md. Only subsequent documentation changes; frozen source/tag/assets are retained.
