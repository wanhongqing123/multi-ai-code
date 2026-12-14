# 2026-12-14 Codex 0.177.4 正式版同步

北京时间 12:00:19.978 开始，工作目录为 `E:\OpenSource\multi-ai-code`。本轮从现有 main
`447e23d847f4624e6974556be0c0f89f4d25e6ca` 和 multi-ai/im-bridge
`48d1c431f93a225bde1fc25e5465637fe86b5071` 开始。父仓 gitlink 与子仓 HEAD 相符，
两个 origin 在 fetch 后都与本地一致。没有合并、变基或索引锁等未完成操作。
原来四项未跟踪内容保留，其中 12 月 8 日的诊断文件 SHA-256 与 12 月 12 日记录一致。
未进入两个外部数据目录。

## 正式版与合并

[OpenAI 0.177.4 正式发布](https://github.com/openai/codex/releases/tag/rust-v0.177.4)
的发布时间为 `2026-12-12T21:59:07Z`，draft 和 prerelease 均为 false。
GitHub 的 tag API、git ls-remote 和本地获取的对象一致。附注标签
`14cc20e95e9a22439fdd9a5ae1a52a6b3269263e` 解析到
`50c90d2e9294930c2a5ee77eb106498f1e2a096e`。此版本调整输入预测请求，
避免沿用原对话轮次的访问计划。

子仓执行以下命令。

```text
git fetch --no-tags --no-recurse-submodules upstream refs/tags/rust-v0.177.4:refs/tags/rust-v0.177.4
git merge --no-ff --no-commit refs/tags/rust-v0.177.4
git diff --cached --check
```

唯一冲突是工作区版本，按已有格式改为 `0.177.4+multi-ai.50c90d2e92`。
逐文件核对过合并后的八个 Rust 文件与正式提交完全一致。锁文件只变更 180 个本地包版本。
28 个快照仅更新版本和提交前缀，原断言、排版、定制审批逻辑及测试栈预算均保留。

## 构建和实测

Windows x64，VS2022，Rust 1.99.1。使用仓库 `scripts/resolve-codex-v8-env.py` 校验
Windows 版 rusty-v8 152.2.0，实际 archive 和 binding 的 SHA-256 分别为
`cd829415695b30ad61b306b23a381e11276f14bb0b46815ac5ed8b96711d002d` 和
`572ed16ff09bb7944f4b35c659ff62dcd3faf43a0351e3f94f011e01b2f92a62`。
仅设置构建进程的 dev/test debug=0、incremental=0 和 RUST_MIN_STACK=8388608。

```text
cargo build --locked --bin codex --bin codex-code-mode-host
CODEX_BUILD_PROFILE=dev node scripts/build-aicli-codex.mjs
npm run test:remote-im
```

首次构建耗时 5 分 52 秒。保留了 include_internal 未使用、两个 IM 兼容函数未调用的编译警告。
运行前以 dumpbin 检查依赖。实际运行的是工作目录下
`third_party/aicli/codex/codex-rs/target/debug/codex.exe` 与同目录 `codex-code-mode-host.exe`。
隔离空 file 凭据目录与 TEMP 分离，PATH 仅含系统目录。真实版本为
`codex-cli 0.177.4+multi-ai.50c90d2e92`。使用 ConPTY 检查三项登录入口和方向键选中状态，
没有激活登录。Code Mode 使用同一 helper 的两个 gRPC 会话，计算结果为 42，第二个会话
读不到第一份状态，关闭第一个会话后仍能算出 42。关闭连接与标准输入后正常退出。
三个探针全部退出 0，无强制回收和残留进程。宿主 IM 的 50 个测试文件通过，521 项通过、1 项跳过。

## 回归与提交后验证

用 `cargo nextest list --locked --list-type binaries-only --message-format json` 先构建对应目标。
对七个库和 CLI 测试程序、集成测试程序和三个 app-server 相关可执行文件做 PE 检查后运行。
命令中的 FILTER 取自本轮本地 `.cache/codex-01774-native-filter.txt`。

```text
cargo nextest run --locked --lib --bin codex -p codex-tui -p codex-core -p codex-config -p codex-windows-sandbox -p codex-api -p codex-cli -E "$FILTER" --test-threads 2 --no-fail-fast --failure-output final
cargo nextest run --locked -p codex-app-server --test all -E 'test(thread_sample::daybreak::)' --test-threads 1 --no-fail-fast --success-output immediate
codex.exe -c 'cli_auth_credentials_store="file"' login status
```

- 410 项定向回归全部通过，涵盖 IM 逐条回复、工具生命周期、后台审批、侧会话返回、本地接管、
  主题、显式 bypass 与普通审批、WebSocket 和官方 Code Mode 客户端。
  87 项带 nextest leaky 警告。两组测试的私有 Windows Job 均无超时、无强制清理、无残留 PID。
- 上游补丁相关的 8 项本地模拟集成用例全部通过，覆盖模型发现变化、不同预测模型、两种历史模式、
  冷恢复和进行中的 WebSocket 请求。日志未出现因网络限制提前跳过的提示。
- 新二进制六组配置检查通过。默认、空配置和 unelevated 返回未登录，
  disabled、无效值和 elevated 均给出对应拒绝原因。全程保持空凭据。

子仓合并提交为 `428898ad26e8b50f5fbacbcf196e09a7eddd99ed`，
提交树 `bf593bf6160a9d57638cee8b2964044173ae68c9` 与实测候选一致。
提交后再次执行官方构建入口，核对 `bin/aicli/manifest.json` 的 sourceCommit 与新 HEAD 一致。
复制后再次做 PE 检查并实际执行 --version，两个文件的 SHA-256 与首次实跑记录一致。

| 工作目录下的产物 | SHA-256 |
|---|---|
| `bin/aicli/codex/win32-x64/codex.exe` | `81505d4bcedb27d220ce869cff6ae507084d6a1eb111d102ffe4d9e90e455498` |
| `bin/aicli/codex/win32-x64/codex-code-mode-host.exe` | `1f5acd96ff50a69eb6699cae9c1a73b96137368b2dfb00281444da0fe3cd955a` |

已先推送子仓并确认远端完整提交。父仓同步提交即首次加入本文件和对应 gitlink 的提交，
可用 `git log -1 --diff-filter=A --format=%H -- docs/diagnostics/codex-01774-windows-sync-20261214.md` 读取。
下次检查以该正式版提交及完整的定制分支历史为基准。

本轮只验收 Windows 源码开发构建。未使用真实账号、外部模型或付费任务，未打包、发布或替换现装 App。
本地构建回执、PE 结果和运行记录位于 `.cache/codex-01774-*`。
