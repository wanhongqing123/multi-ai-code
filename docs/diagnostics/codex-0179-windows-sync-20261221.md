# 2026-12-21 Codex 0.179.0 源码同步

北京时间 12:01:12 在 `E:\OpenSource\multi-ai-code` 开始，任务期限为 180 分钟。
父仓 main 起点为 `2cdbee593423de504052134f653fa66159bbe672`，子仓 multi-ai/im-bridge 起点为
`428898ad26e8b50f5fbacbcf196e09a7eddd99ed`。父仓 gitlink 一致。两仓分别 fetch 后均已与 origin 同步。
开始时没有未完成 Git 操作或其他构建。四项已知未跟踪内容均保留，包括摘要与历史记录一致的
12 月 8 日诊断。未进入外部数据目录。

## 基线与合并

[官方正式版 0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0)
于 `2026-12-17T22:51:58Z` 发布。官方 Release API 的 draft、prerelease 均为 false。
附注标签 `d87013953bd3d917a546894a1c92ad5926d7f200` 解析为
`def35dcf1e9d26e96d542cbe87d9db15d088cb6b`，GitHub API、远端引用与本地对象三者一致。

```text
git fetch --no-tags --no-recurse-submodules upstream refs/tags/rust-v0.179.0:refs/tags/rust-v0.179.0
git merge --no-ff --no-commit refs/tags/rust-v0.179.0
git diff --cached --check
```

上游新增 390 个提交，合并出现 22 个文件冲突。八个文件逐一对照确认与旧官方 0.177.4 完全一致，
采用新正式版本。其余按本地定制与上游变化逐处合并，包括版本、终端光标、启动、侧会话、远程控制、
历史合并及快照。工作区和锁文件中 181 个继承版本的本地包使用 `0.179.0+multi-ai.def35dcf1e`，
外部依赖采用正式锁文件，Windows 栈预算保持 8 MiB。

## 构建问题与本次处理

- 原 `python scripts/resolve-codex-v8-env.py x86_64-pc-windows-msvc` 因上游移除
  `resolve_codex_v8_cargo_env` 抛出 ImportError。上游默认改为 Bazel 构建，仍支持显式提供匹配的一对文件。
  本仓从 Cargo.lock 解析 V8 版本，读取子仓随版本固定的归档和绑定 SHA-256，逐项校验并传递归档摘要给 Cargo。
  缓存刷新失败时保留旧文件。离线测试覆盖损坏下载、缓存复用和错误的显式文件。
- 首轮 Rust 检查发现远程状态输出还未处理新增的不足 1% 标记。同步本地和 IM 的查询来源与显示规则，
  保留实际用尽时的 0%。迁移了审批和侧会话测试使用的后端绑定及任务根接口。
- Windows 启动时先接收宿主颜色，延后的终端探测保留已经收到的主题。宿主更新颜色时也刷新自动语法主题与状态栏，
  保留显式主题选择。IME 定位保留上游的隐藏光标行为和本仓的终端兼容处理。

实际工具链为 VS2022 x64、Rust 1.99.1。Windows rusty-v8 152.2.0 两份文件的 SHA-256 如下。

| 文件 | SHA-256 |
|---|---|
| MSVC x64 archive | `cd829415695b30ad61b306b23a381e11276f14bb0b46815ac5ed8b96711d002d` |
| MSVC x64 binding | `572ed16ff09bb7944f4b35c659ff62dcd3faf43a0351e3f94f011e01b2f92a62` |

## 验证

```text
python scripts/test_resolve_codex_v8.py
cargo check --locked --tests -p codex-cli -p codex-tui -p codex-code-mode-host -p codex-config -p codex-core -p codex-windows-sandbox -p codex-api
npm run test:remote-im
cargo build --locked --bin codex --bin codex-code-mode-host
```

V8 解析器测试 2 项通过，七包检查复跑通过，宿主 IM 521 项通过、1 项跳过。
保留了编译器报告的未使用变量、测试导入和兼容函数警告。
仅修改构建进程环境，dev/test debug=0、incremental=0、RUST_MIN_STACK=8388608。
本地回执及日志位于 `.cache/codex-0179-*`。

## Windows 运行结果

首次开发构建用时 6 分 32 秒。在运行 CLI、helper、测试二进制前检查 PE 依赖，
探针分离 TEMP 和空凭据 CODEX_HOME，运行 PATH 仅包含系统目录。
实际程序为工作目录下的 `third_party/aicli/codex/codex-rs/target/debug/codex.exe`
及同目录的 `codex-code-mode-host.exe`。

首次 ConPTY 探针把右移光标的控制码直接删除，第三项文字被拼成
`Signinanotherway`。在首轮原始字节上用 VT 屏幕重放能看到三个完整选项。
第一次修正只匹配可见行，退出清屏又清空了已采集的菜单证据。第二次修正保留首次同时出现的
三个完整菜单项，观察到向下导航后才发 Ctrl+C。失败探针的专用进程组已回收。
同一份 CLI 在原预算下实测首启、导航和退出 0，未触发登录。产品代码未因探针失败调整。

- 实际版本为 `codex-cli 0.179.0+multi-ai.def35dcf1e`。
- 新 helper 的 gRPC 双会话在同一进程依次获得 42、undefined、42。关闭连接并结束 stdin 后
  自然退出 0，没有强制结束。只覆盖实际执行的会话和本地计算字段。
- 用 `codex.exe -c cli_auth_credentials_store="file" login status` 检查六个独立配置。
  默认、空配置、unelevated 均报告未登录，disabled、非法值及 elevated 均按预期拒绝。

定向运行使用 `cargo nextest run --locked --lib --bin codex`，选择 codex-tui、codex-core、
codex-config、codex-windows-sandbox、codex-api 和 codex-cli。过滤表达式保存在
`.cache/codex-0179-native-filter.txt`，使用两个测试线程和 `INSTA_UPDATE=no`。
首轮 490/491，Windows 专用快照未跟上官方的 Ctrl+G 快捷键提示。扩展到 504 项后，
窄屏更新提示仍有旧版本跨行的提交号尾部，修正后 **504/504 通过**。
原断言保留，复验两个运行程序的 SHA-256 与首次实际运行一致。
最终 93 项带 nextest leaky 警告，私有 Job 记录无超时、无强制回收或残留进程。
覆盖结构化 IM、逐条回复、工具生命周期、后台审批、侧会话、接管、主题、IME 定位、
远程目标、状态卡、显式 bypass、普通逐次审批及 Code Mode 客户端。

## 提交与复核

```text
cargo nextest run --locked -p codex-core --test all -E 'test(guardian_sandbox_retry::)' --test-threads 1 --no-fail-fast --success-output immediate
CODEX_BUILD_PROFILE=dev node scripts/build-aicli-codex.mjs
bin/aicli/codex/win32-x64/codex.exe --version
```

使用本地模拟服务和模拟执行器的沙箱重试集成测试 5/5 通过，覆盖重审、批准、拒绝、
启动失败和中断。两组 Rust 定向测试合计 509 项通过。
子仓提交 `e750fc827e3d3bcb633091d2bf3ce2af5c9bbb10` 的树
`88daf99b240c0118abf793978a18ca79d08c0428` 与最终构建和测试时一致。
通过官方入口在子仓提交前后各构建一次。提交后再次验证 PE 和实际版本
`codex-cli 0.179.0+multi-ai.def35dcf1e`，`bin/aicli/manifest.json` 的
`entries.codex.sourceCommit` 等于子仓新 HEAD。最终复制产物与实际首启和 gRPC 探针使用的文件逐字节摘要一致。

| 工作目录下的产物 | SHA-256 |
|---|---|
| `bin/aicli/codex/win32-x64/codex.exe` | `52a2116fe9cb6e0d3c2b2300237858b9a059eff0539239b17eb0610dafeae59e` |
| `bin/aicli/codex/win32-x64/codex-code-mode-host.exe` | `1ec2ffa4c624bff90ec869487c07ed8d217cff96cd61ce3a2443d243be85f8c0` |

子仓先推送到原分支。父仓仅提交 gitlink、构建解析脚本、配套测试与本文件。
可用 `git log -1 --diff-filter=A --format=%H -- docs/diagnostics/codex-0179-windows-sync-20261221.md`
取得加入此报告的同步提交。两仓最终完整提交和执行时间另存于 `.cache/codex-0179-final.json`。

本轮仅验证 Windows x64 开发构建。未验证其他平台或真实跨设备账号链路，
没有登录真实账号、发起付费模型请求、发布安装包或替换正在运行的应用。
下次周一按已合入的正式版本检查增量。
