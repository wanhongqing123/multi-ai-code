# Codex 正式版同步续作（2026-12-12）

## 范围与开始身份

实际开始：北京时间 2026-12-12 14:08:42。180 分钟截止：17:08:42。
工作目录：`E:\OpenSource\multi-ai-code`。用户要求继续未完成同步，并将检查频率纠正为每周；允许任选星期。
本轮仅源码、必要构建和测试，不创建 Release、不安装、不替换现用 App，不处理 MaiChat 仓库。

开始时父仓 `main` 为 `66a593f75f311b49b9a175c4706e228201c79421`，
子仓 `multi-ai/im-bridge` 为 `b2683c6df9387ec24230a28f0e9e3b1f886b8a3a`。
子仓仍保留 12 月 10 日的 0.175 合并现场，先继续此现场，不另起并行合并。
原有外部目录和无关诊断均保留，不纳入源码提交。

官方 0.175 annotated tag 为 `740b6bc27193e42ba1a741443760ab77a1bae243`，
peeled commit 为 `e238de1bcd1053af0d24da373a37391f5dd4df63`。
本轮官方 Release 查询确认最新 stable 为 `rust-v0.177.3`（非 draft/prerelease），
发布时间 `2026-12-11T23:26:08Z`，annotated tag 为
`2fa942ab837a7506bdaba759072956717f496a9d`，实际 commit 为
`58a34cdec07973026e933ce8ee6d436df11d22b9`。本地精确 fetch 后核对一致；未以 `target_commitish=main` 代替发布提交。

## 原生定时任务纠正

通过现用 Multi-AI Code 的正常界面修改既有 task 1，随后根执行者以只读 SQLite 独立复核：
每周一北京时间 12:00，`schedule_days=[1]`，下次 `2026-12-14T12:00:00+08:00`。
目标文字只将每日开头替换为每周一；原项目、180 分钟、修改代码和 git 提交权限、启用状态均保留。
历史 5 条运行记录不变，未立即运行、未新建重复任务。证据：
`.cache/native-codex-weekly-task-receipt-20261212.json`。

## 0.175 现场修正与实际证据

- 迁移审批账本的 pending、summary、winner、FIFO 四容器清理，保留原始连接单次回复能力。
  RPC 失败恢复待审批身份，但已使用的回复 handle 不得因恢复再次发送；新增本地通道回归证明。
- 迁移线程分组、IM 侧会话自动返回标记及异步创建/交互复用语义，保留堆分配和 8MiB 测试栈预算。
- 新颜色 setter 与宿主强制主题兼容；宿主提供颜色时禁止 Unix live palette 覆盖。
- 上游拆分配置测试后，将显式 bypass 与网络代理测试原断言迁入对应新模块，再接受旧文件删除。
- Cargo.lock 保留官方外部依赖版本/来源/checksum，只规范化 180 个继承工作区版本。
- 实际七包 `cargo check --locked --tests` 通过。初次 API/fixture 编译失败日志保留，未删断言。
- 实际 `cargo build --locked --bin codex --bin codex-code-mode-host` 通过；产物位于
  `third_party/aicli/codex/codex-rs/target/debug/`，版本 `0.175.0+multi-ai.e238de1bcd`。
- PE 依赖预检通过后，隔离空 file 凭据 home 实测 CLI ConPTY 首启/导航/正常退出，以及
  Code Mode 同 host 双会话 42、隔离 undefined、关闭第一会话后第二仍算 42、连接和 stdin 关闭后自然 exit 0。
  这些是提交前候选证据，不能宣称 manifest 已对应新提交。
- 首轮 362 项原生定向回归：341 通过，21 个快照失败；审批新增用例通过。
  完整差异审查证明只涉及版本字符串；随后精确更新 28 个版本快照，未改布局和断言。
  第二轮 362/362 通过（57 个 leaky fixture 警告），CLI 独立 3/3 通过。
- 本地合并检查点 `0fcd37eaedb571d7f80824eeb6cb81d0dcafe479`。
  提交后官方 `CODEX_BUILD_PROFILE=dev node scripts/build-aicli-codex.mjs` exit 0；
  `bin/aicli/manifest.json` 的 `sourceCommit` 与此 HEAD 完全一致，实际 `--version` 正确，
  复制的 CLI/helper 与已验 raw 构建 SHA-256 逐项一致。检查点尚未推送远端。
- 宿主 `npm run typecheck` 与 `npm run test:remote-im` 已通过：521 通过、1 平台条件跳过。

工具链为源码固定 Rust 1.99.1，V8 archive/binding 经仓库 pin 校验器验证。
使用进程级 dev/test debug=0、incremental=0、1 job，测试 `RUST_MIN_STACK=8388608`；未改全局环境。
原生 libtest 存在后台 Git fixture 的 leaky 警告，私有 Job 限定回收，不等同产品运行门禁自然退出。
具体命令、产物身份、日志和回执保存在 `.cache/codex-0175-*`。

## 当前边界与下一步

0.175 检查点通过后开始精确 0.177.3 合并，新增 287 个上游提交，22 个文本冲突已适配并清除索引冲突。
保留上游堆上的 `ThreadView` 与 typed RPC question/permissions 身份，exec 仍使用原审批 ID。
新增整型/字符串 RPC ID、跨线程、乱序回答与四容器清理测试；侧会话补充原视图身份、后台不抢焦点与排队输入保护。
依赖预取与七包 `cargo check --locked --tests` 已通过。首轮测试代码出现旧参数、
widget Box 和宏导入兼容错误，修正调用与类型后第二轮通过，未放宽原断言。
随后六包（CLI 含库与 bin）共七个实际测试程序编译通过，用时 17m56s；七个程序的 PE 预检全部通过，
无缺失依赖、无仅依赖开发机 VC Runtime 的项。实际平台为 Windows 11 家庭中文版，
`10.0.26300` x64；MSVC 14.44 / Rust 1.99.1。

审查发现一处 P2：旧 IM 审批入口仍查当前 widget。上游允许原会话 widget 驻留后台后，
焦点 B 时批准 A 会误报审批失效。已定位 `event_dispatch.rs` 的 `MultiAiCodeImResolveApproval` 分支，
按原 `thread_id` 找 resident widget 解析、校验和清理，且不改变选择。
修复前实际新测试 `remote_im_approval_uses_resident_origin_without_selecting_or_clearing_foreground`
连续两次失败：等待 A 原始 CloudClient 回复 2 秒超时，位置为 `approval_resolution_tests.rs:373`；
并非夹具初始化失败、全局期限或缺 DLL。该用例原始传输仅为本地内存通道，普通可靠消息由 capture 截获，
security publication 未配置 endpoint，不连接真实 IM。
红色回执 `.cache/codex-0177-resident-red-job-01/result.json` 为 exit 100、无强制回收、无剩余 PID。
保留完全相同的断言和场景应用最小 origin-widget 修复，重编 4m48s 后七个 PE 再次通过。
同用例实际 PASS（0.092s），A 原始连接单次 Accept、首次 winner 审计、B 同 ID 审批和焦点不变、
A 被移出后晚到 Cancel 不重复 RPC/通知；绿色回执
`.cache/codex-0177-resident-green-job-01/result.json` 为 exit 0、无超时/强制回收/剩余 PID。
完整新 CLI/helper 构建与整组定向回归仍在继续，不能用这一个用例替代整组结果。

## 最终验证与源码身份

第一轮完整定向组 410 项：409 通过、1 失败。失败是新增测试的前置条件：
`im_side_return_waits_for_store_turn_and_accepted_follow_up_dispatch` 使用旧 direct-op 夹具，
而 `ChatWidget::submit_op` 只在生产 AppEvent/view 邮箱通道登记 awaiting-dispatch receipt。
因此该夹具不能形成被测窗口；改用现有 `make_routed_test_app()`，原断言全部保留，生产代码未改。
第二轮同组 **410/410 通过**（40.130s），85 个 leaky fixture 警告，10902 项未选入本轮。
回执的 `timedOut=true` 是测试主进程已正常结束后等待遗留 fixture 子进程退出的限定回收，
`timeoutStage=descendant-natural-exit`，不是 1200 秒测试期限；回收只限本轮私有 Job，剩余 PID 为零。

命令范围：

```text
cargo check --locked --tests -p codex-cli -p codex-tui -p codex-code-mode-host -p codex-config -p codex-core -p codex-windows-sandbox -p codex-api
cargo build --locked --bin codex --bin codex-code-mode-host
cargo nextest run --locked --lib --bin codex -p codex-tui -p codex-core -p codex-config -p codex-windows-sandbox -p codex-api -p codex-cli -E <定向表达式> --test-threads 2 --no-fail-fast --failure-output final
CODEX_BUILD_PROFILE=dev node scripts/build-aicli-codex.mjs
```

定向表达式和原始运行回执分别在 `.cache/codex-0177-native-filter.txt`、
`.cache/codex-0177-native-job-02/`。另核对 16 个必需旧用例确实执行，覆盖 IM IPC/fork/resume、
显式 bypass、危险命令审批、侧会话创建、foreground 完整返回链、后台审批与四项 WebSocket 回归，
以及官方 Rust 客户端的 Code Mode 双会话/退出测试，没有把零匹配计作通过。
宿主 TS 源码未改，父仓基线仍 `66a593f75f311b49b9a175c4706e228201c79421`；
本轮宿主 typecheck 与 IM 521 通过/1 平台跳过的结果保留。

最终实际 raw 开发构建为 `dev`、debug=0、incremental=0、1 job，首次构建 10m35s。
实际执行路径：`E:\OpenSource\multi-ai-code\third_party\aicli\codex\codex-rs\target\debug\codex.exe`
及同目录 `codex-code-mode-host.exe`。PE 预检通过后，在隔离空 file 凭据 home 验证：

- 真实 `--version` 为 `codex-cli 0.177.3+multi-ai.58a34cdec0`。
- 真实 ConPTY 首启显示当前源码三项登录入口，Down 键有实际渲染确认，ETX 后自然 exit 0；
  Git 子进程已退出才关闭本轮自有 HPCON，无强杀或残留 PID，没有创建 auth.json。
- 新 helper 默认 gRPC 入口，同一 host 两会话输出 42 / undefined，关闭第一会话后第二仍输出 42；
  关闭连接并关闭 stdin 后自然 exit 0，无强杀或残留 PID。未使用旧 V1 JSON 探针。

报告为 `.cache/codex-0177-runtime-version.json`、`.cache/codex-0177-raw-pty-navigation-ready.json`、
`.cache/codex-0177-raw-node-grpc.json` 及对应 envelope。CodeMode proto 的实际 git blob
`b653a286d3e02ea7ea3d996161876720a184178b` 与检查点和官方 0.177.3 一致；运行证明只覆盖实际发送的会话/本地计算字段，
不宣称验证全部协议。

全部检查通过后，子仓提交为 **`48d1c431f93a225bde1fc25e5465637fe86b5071`**。
提交前接受的 index tree 与该提交 tree 完全一致。提交后再次实际运行官方构建入口，
`bin/aicli/manifest.json` 的 `sourceCommit` 与此 HEAD 完全一致，实际 `--version` 一致，
复制目录再做 PE 预检；复制产物与先前实际运行验收的 raw 产物逐项 SHA-256 相同：

| 文件 | 实际复制路径 | SHA-256 |
|---|---|---|
| codex.exe | `E:\OpenSource\multi-ai-code\bin\aicli\codex\win32-x64\codex.exe` | `780de201845dac7b4a557e776a23bc664a5853b3da0a5a7fae2b4851a1d51b6e` |
| codex-code-mode-host.exe | `E:\OpenSource\multi-ai-code\bin\aicli\codex\win32-x64\codex-code-mode-host.exe` | `f043d24dd8dedde22eefa5b8fb124f93ab81bc3b695f01c3e8e85c2f2035335d` |

最终身份回执 `.cache/codex-0177-postcommit-identity.json`。先推送子仓，再提交父仓 gitlink 和本任务两份诊断；
本报告随父仓提交，最终父仓完整 HEAD 在任务回报和 `.cache/codex-resume-20261212-final.json` 中记录。

## 保留项、边界与下一步

原有 `MaiAgent/`、`MaiChat/`、旧 e58 Windows 诊断保留，不进入或修改外部目录。
无关既有 `house-maichat-queued-model-request-20261208.md` 也原样保留、不纳入本提交，
SHA-256 为 `0b08bb64fc88eba4590fc7ee13aa0b7bc8b3d66061760af16aceeb4e064b93ae`。
这是本轮已确认归属的既有诊断；以后应核对同 SHA 的保留事实，而非仅凭其存在判断新同步已开始。

仍有 upstream `include_internal` 未使用变量及两个保留 IM 兼容函数 dead-code 警告，未称零警告构建。
本轮实际验证 Windows 开发构建；未做 Mac/Linux 构建、正式安装包、真实账号登录、模型/付费请求、
跨设备真实 IM 审批及全部 Code Mode 工具协议。后台审批新增用例是同 backend；通用跨 backend 视图隔离用例已选入运行。
没有创建/发布 Release、新建或移动发布标签、运行安装器、替换现装 App、修改全局工具链或处理 MaiChat 仓库。
下一步按已保存的每周一北京时间 12:00 检查最新正式版；没有新正式版时只报告，不编译或制造重复提交。
