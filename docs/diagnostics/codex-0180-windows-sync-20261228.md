# 2026-12-28 Windows 同步 Codex 0.180.0

北京时间 12:01:14 开始，工作目录为 `E:\OpenSource\multi-ai-code`。本轮只同步源码并验证开发构建。

## 源码身份

- 父仓 `main` 从 `8b0a73af4bda99fd37474b50bfaba253af5e5d40` 快进 14 个提交到
  `32d22994cf7cfdf384e6f20c5b168e4d2b84d833`。提交 `669da165a8416abb3b2fd119ee1a53a58d931724`
  只更新 gitlink 和语音补丁的换行属性。之前四项未跟踪内容不纳入提交，12 月 8 日诊断摘要与 12 月 12 日记录一致。
- 子仓 `multi-ai/im-bridge` 起点及原 gitlink 都是 `c3b49532a4cb8308654bb99575dbbe2207b1a922`。
  新合并提交 `7170b130e92d8c8f22308d154eb357f1a86c65fb` 对应测试树
  `2c574d607e3fb8ecaec0fb40c9c7c9249a6b6142`。
- [官方 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) 发布于
  `2026-12-23T01:47:07Z`。Release 493867928 的 draft 和 prerelease 均为 false。
  GitHub API、远端引用和本地对象一致，附注标签 `3faccb326e929ab5f813ba00237b1b598b3fc618`
  解析为 `cc8ab2ea5654c15673ca3095fee461c88429a0c3`。构建没有引用上游 main。
- 通过 `git merge --no-ff --no-commit refs/tags/rust-v0.180.0` 引入 168 个上游提交。
  Cargo.lock 相对官方只更新 182 个工作区包版本，含新增的 codex-utils-json-equality。
  CLI 预期值为 `codex-cli 0.180.0+multi-ai.cc8ab2ea56`。同步版本快照，保留窄屏换行和完整断言。

## 合并和回归定位

- 六个文件有冲突。版本沿用本仓后缀规则。技能目录测试在旧分支与旧官方逐字节相同，采用新官方版本。
  保留上游配置策略、记忆偏好和登录提示。在新 ConfigLayerStack 重建入口从刷新配置读取显式 bypass。
  测试覆盖两种项目层来源和开关双向切换。保留驻留 IM 窗口的审批归属与本地迟到决策处理。
- 初次七包检查报五处 E0063。命令审批测试明确标记 app_sign_in=false，无文件上下文消息补 file_environment=None。
  随后的 unreachable pattern 警告揭示 MCP 进度事件有两个匹配分支，终端处理抢先消费消息。
  合并后按原路由和回放条件转发 IM，再交给本地视图。相应工具进度与原生历史回归均通过。
  修正过程中首份构建收据的起始树已过期，验收拒绝后按最终树重跑检查和构建。
- Windows 的 core.autocrlf=true 会把补丁检出成 CRLF，应用时报第 55 行 corrupt patch。
  同一 Git blob 的 LF 字节通过 `git apply --check --cached`，已用 .gitattributes 仅固定该文件为 LF。
  补丁 SHA-256 为 `4785550c0b9ef57708d1810d11fa6c58d2367f61bcaf57f67fbd7e95e9a45171`。
- 首次 nextest 汇总 522 项通过，96 项 leaky，外层 QueryInformationJobObject 报 WinError 234。
  单独复测 67 项仍有 45 项 leaky，观察到测试期间的 git ls-remote 子进程。待它们结束后，
  仅对回归进程设置 GIT_ALLOW_PROTOCOL=file 和 CARGO_NET_OFFLINE=true，拆成 67、42、413 项。
  三批并集与首次 522 个测试名称完全匹配，没有重复、leaky、超时、强制回收或残留进程。
  原始日志与过滤器保存在 `.cache/codex-0180-*`。保留未用导入及兼容函数未使用的警告。

## Windows x64 验证

使用 VS 2022 x64、源码指定 Rust 1.99.1、dev/test debug=0、incremental=0 和 RUST_MIN_STACK=8388608。
保持 Windows 链接栈 8 MiB。由仓库解析器核对 rusty_v8 152.2.0，独立复算 SHA-256。

- archive `cd829415695b30ad61b306b23a381e11276f14bb0b46815ac5ed8b96711d002d`
- binding `572ed16ff09bb7944f4b35c659ff62dcd3faf43a0351e3f94f011e01b2f92a62`

```text
python scripts/test_resolve_codex_v8.py
python scripts/resolve-codex-v8-env.py x86_64-pc-windows-msvc
npm run test:remote-im
cargo check --locked --tests -p codex-cli -p codex-tui -p codex-code-mode-host -p codex-config -p codex-core -p codex-windows-sandbox -p codex-api
cargo build --locked --bin codex --bin codex-code-mode-host
cargo nextest list --locked --lib --bin codex -p codex-tui -p codex-core -p codex-config -p codex-windows-sandbox -p codex-api -p codex-cli --list-type binaries-only --message-format json
cargo nextest run --locked --lib --bin codex -p codex-tui -p codex-core -p codex-config -p codex-windows-sandbox -p codex-api -p codex-cli -E "<分批过滤器>" --test-threads 2 --no-fail-fast
cargo nextest run --locked -p codex-core --test all -E "test(guardian_sandbox_retry::)" --test-threads 1 --no-fail-fast --success-output immediate
```

- V8 解析测试 2 项、宿主 IM 536 项通过，另 1 项跳过。启动、工具桥和打包相关 9 个测试文件 174 项通过。
- 单元与定向测试 522 项，加本地模拟审批重试集成测试 5 项。覆盖工具生命周期、逐条消息、连发确认、
  侧会话返回、本地接管、主题、审批归属、逐次审批及显式 bypass。过滤器见 `.cache/codex-0180-native-filter*.txt`。
- 原始程序在 `third_party/aicli/codex/codex-rs/target/debug`。CLI、helper、测试程序均先检查 PE 依赖。
  ConPTY 只执行菜单向下导航和 Ctrl+C。隔离 HOME、文件凭据存储、独立 TEMP。
  `codex.exe -c cli_auth_credentials_store="file" login status` 默认、空配置、unelevated 均报告未登录，
  disabled、非法值、elevated 均按预期拒绝。
- 协议文件 Git blob `b653a286d3e02ea7ea3d996161876720a184178b` 未变。通过 stdin/stdout 上的 HTTP/2 gRPC
  打开两个会话，在同一 helper 内实际计算和验证状态隔离，依次得到 42、undefined、42。关闭连接后自然退出 0。
  未验证远程服务、真实账号、付费模型调用或全部协议字段。

## 提交后身份

官方脚本检查父仓 HEAD 中的 gitlink。先在本机独立检出 `E:\cx180host` 验证候选指针，
通过 `MULTI_AI_CODE_CODEX_SOURCE` 指向本机已提交的 Codex 子仓，设置 `CODEX_BUILD_PROFILE=dev` 后执行
`npm run build:aicli`。完成版本、PE、首启、六种配置和双会话复核后推送子仓。
独立检出与正式父仓源码提交的 Git 树均为 `63d4054538482f631e37fa52b79678be72c0a831`。
在主工作目录再走一次相同入口，保留原有构建检查，未切换现装程序。

北京时间 13:23:00 主工作目录实机复核完成。两次官方入口的 manifest 记录相同，
`sourceCommit=7170b130e92d8c8f22308d154eb357f1a86c65fb`，
应用语音补丁后的 `sourceTree=25262584162233667bf6036e63380fe94e182982`。
两次独立构建的可执行文件哈希有差异，未验证跨目录的可复现构建。
每次都将该目录的输出与其自身 Cargo 产物逐字节校验，并重新执行首启、版本、gRPC 和六种配置检查。

主工作目录的 `bin/aicli/manifest.json` 及实际 `--version` 均为
`codex-cli 0.180.0+multi-ai.cc8ab2ea56`。以下为最终 Windows 开发产物和 SHA-256。

- `E:\OpenSource\multi-ai-code\bin\aicli\codex\win32-x64\codex.exe`
  `7be68943e633468f17a3c4e625230332a330fb5cd7aee8d3a9ef7a48caa2f223`
- `E:\OpenSource\multi-ai-code\bin\aicli\codex\win32-x64\codex-code-mode-host.exe`
  `e1ee5ddc500efbc227cf2bded57a2ddafcafe19db47ff4ac3c2bc0373ad1cf0a`

本次没有为 Multi-AI Code 制作安装包、发布 Release 或更新正在运行的 App。
