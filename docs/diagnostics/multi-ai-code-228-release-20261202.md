# Multi-AI Code 2.2.8 joint release

User requested GitHub Release publication for macOS arm64 and Windows x64.

- Published: 2026-12-03T16:20:46Z
- Release: https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261202
- Release ID: 465897828; Latest; 11 verified assets.
- Frozen product source/tag: `79cce47f9d7eaddb102adbaee365637a164c33f9` / `electron-20261202`.
- Codex gitlink: `0d9fd1cd1684d28f470769552113c23a4bb377f8`.
- Actual kernel version: `0.172.0+multi-ai.3d86e43b07`.

Later main commits only repair release QA/workflows; the frozen application source and built installers remain unchanged.

## Acceptance

- Host: node/web typecheck, line width, production bundles; 545 tests passed / 2 platform skips.
- macOS: optimized locked Rust 1.99.1 build; strict ad-hoc signature and actual packaged native modules; readonly DMG matches staging across 537 entries / 814473825 bytes; real login page and tool-event subscription; gRPC Code Mode sessions produce 42/undefined/42 with isolation and normal exit.
- Actual packaged Mac Codex success/exit7 probes preserve output, final status and route identity; kernel exits naturally and its PID is reaped.
- Windows Server 2022 CI built the optimized kernel and installers, compared ZIP/installer inventories, loaded the packaged native modules and ran actual success/exit7 probes. Each has six tool events, full output returned to the loopback model fixture, natural exit and PID reaping.
- Windows native verification: run 47143773869. Its verification steps passed; its original upload step failed on Windows default-codepage decoding of UTF-8 GitHub JSON.
- Verified Windows artifact upload/digest gate: run 47146895252, success.
- Mac full-file cloud assembly/digest gate: run 47147319807, success.

## Reproduced release-tooling failures

Windows V8 dependency checkout exceeded MAX_PATH; D:/c and core.longpaths fixed the environment. ASAR lookups needed platform-native separators. GUI Start-Process -Wait waited on a fixture tree; the QA fixture now exits explicitly after the independent kernel-exit/reaping assertions, and the parent has a 120-second process deadline. No completion, failure or output assertion was removed.

Mac GUI probe initially used unavailable CommonJS globals and looked for the DevTools port before profile relocation/readiness. The accepted probe waits for Electron readiness, uses createRequire and the actual owned renderer endpoint. The actual package did not change for these probe fixes.

Mac 303011199-byte DMG direct upload timed out on the local connection. Nineteen owned 16-MiB parts were independently hashed, uploaded and assembled inside GitHub; final SHA256 is 893dff8d2fe18779e2578cb7a75dd396db134471d38b929f3d6c6f9f717055aa. All 19 temporary remote parts were deleted before publication.

The published asset identities match the accepted draft. The previous 2.2.7 Release's ten asset IDs, sizes and digests are unchanged.

## Assets

| Name | Bytes | SHA256 |
| --- | ---: | --- |
| latest-mac.yml | 351 | 8e809804aa2f988acca2a77cc993d7d32d42747b9fae49dc5a5f9e3f1a0b4a3c |
| latest.yml | 347 | 62be6619c80fc33c9bdd0ad0c65ac89da053426da9ab1dd74b05930e11f722a7 |
| MultiAICode-2.2.8-arm64-SHA256SUMS.txt | 278 | a925040d752d80dc42d3171ab8f2120256bd2fac2360d775a383078a87d92031 |
| MultiAICode-2.2.8-arm64-verification.json | 3348 | a5d9ec3e9394b3254aafdc9dceae50390b191bcb5fb3756fe16295ef2ae592fb |
| MultiAICode-2.2.8-arm64.dmg | 303011199 | 893dff8d2fe18779e2578cb7a75dd396db134471d38b929f3d6c6f9f717055aa |
| MultiAICode-2.2.8-arm64.dmg.blockmap | 316585 | 44e36dd6292a717045c238aff73d0294867407e9e5728e86e6c2e9686d4e093a |
| MultiAICode-2.2.8-win32-x64-SHA256SUMS.txt | 362 | ff4bbde917da8141abbe07d3316af77a16e1c8e391096bb6fcb8a51f0d9db772 |
| MultiAICode-2.2.8-win32-x64-verification.json | 2027 | 2712545535ad619ca7273ebe699fac46341a0466714e9c44e7e88e6824d313c7 |
| MultiAICode-2.2.8-x64.exe | 259281114 | c9d6fbab70d5da3555ae5fbe0d693cfc03b2102bb8dc2a8f3939ea78a15cd143 |
| MultiAICode-2.2.8-x64.exe.blockmap | 269436 | 133da4719d469593d3375a4ab136e6c265afd5afa6306ebd6b28b0284bd30b42 |
| MultiAICode-2.2.8-x64.zip | 351198172 | e661e7737b56cb811621624f2589978668eb09cc2e2f55643f7e70455e62d869 |

## Scope and retained evidence

Only Multi-AI Code is published. MaiChat is separate; iOS tool-card UI and real Tencent dual-account delivery were not accepted here. No paid model calls, installed-application replacement, older macOS/Intel execution or physical Windows desktop QA is claimed. The Mac package uses ad-hoc signing without Apple notarization.

Reused output and original receipts remain under `.cache/release-2.2.8-20261202/` for artifact identity and future regressions. Split copies, private QA homes/workspaces and GUI profiles are removed after acceptance; final installers and one staging App are retained. Public verification.json and SHA256SUMS are attached to the Release.
