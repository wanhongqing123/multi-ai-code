# Codex 0.174 source sync and native recurring task

> **For agentic workers:** Use the executing-plans workflow, keep work on existing main and multi-ai/im-bridge branches, and verify actual command exits before reporting success.

**Goal:** Merge the latest verified official stable Codex release into the existing customized fork, validate Windows integration, and configure the existing Multi-AI Code native task for daily 12:00 China time.

**Architecture:** Keep the fork's merge history and the host's deployed IM protocol. Reuse the native scheduledTasks preload/IPC and store; do not add a second scheduler. This task updates source and automation; package publication remains a separate operation.

**Tech Stack:** Git submodule, Rust 1.99.1/MSVC, TypeScript/Electron, native scheduled-task IPC.

## 1. Capture and preserve baselines

- [x] Preserve pre-existing untracked MaiAgent/MaiChat data and the 2026-11-12 Windows record.
- [x] Fast-forward main to b41f5c4cf and the child to 0d9fd1cd1684d28f470769552113c23a4bb377f8.
- [x] Verify official stable rust-v0.174.0 (2026-12-04); annotated tag 1aa9d8b4d3737552402b954ea6cd8a83e8307605, commit 2d42293d1d32079068f1e4ed8aa70fdbf146ec01.
- [x] Confirm Windows China Standard Time and user-selected daily 12:00 cadence.

## 2. Merge the official release

- [x] Merge rust-v0.174.0 with --no-commit on the existing child branch; inspect the actual unmerged file list.
- [x] Resolve conflicts while preserving structured tool lifecycle events, identity/sequence barriers, IM approval/side-return/local takeover, explicit bypass distinctions, elevated rejection, native cursor/theme, and existing 8 MiB stack boundaries.
- [x] Set the fork version to 0.174.0+multi-ai.2d42293d1d; normalize only workspace-derived Cargo.lock package versions, retaining upstream dependency pins.
- [x] Review actual --cloud/--env CLI semantics before changing host embedded-server argument handling.

## 3. Verify the integrated source

- [x] Use the new source's Rust pin and validated V8 resolver for every Cargo process; limit workers, preserve the stack budget, and keep loader-error dialogs suppressed for owned test processes.
- [x] Check/build CLI, TUI, Code Mode host, config/core and Windows sandbox; use current tool-event, IM, approval and side-session tests.
- [x] Run host type checking, IM/tool-forwarding and launch/PTY regressions. Add a focused red/green test only if a new host compatibility defect is proven.
- [x] Run the actual new CLI with isolated file credentials and a fresh home, verify the exact version and login menu, and use current gRPC tests for local V8/session/exit behavior. No real account/model request or installed-app replacement.

## 4. Configure the native recurring task

- [x] Use the running application's supported scheduledTasks API/UI; preserve its account/project data and do not restart the app or write behind its store.
- [x] Create one enabled daily 12:00 task for project p_mrjycvzd_10cd34 / E:/OpenSource/multi-ai-code, with source-sync/write/git permissions matching this request.
- [x] Include stable-only release selection, dirty/ongoing-work guards, preserved fork customizations, actual validation, scoped commits and result reporting; distinguish dispatched prompts from completed synchronization.
- [x] Read back through the native API and task manager, confirm persistence and the next local-noon occurrence, without triggering a duplicate immediate merge.

## 5. Deliver and record

- [x] Commit/push the tested child changes, then the parent gitlink and any required host adaptation, maintaining comments and a diagnostics record.
- [x] Independently verify remote hashes and report source/test/automation results and unverified boundaries. Do not equate updated source with the installed running kernel.
