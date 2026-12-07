# Codex 0.174 正式发布线同步与每日任务

## 请求、基线和范围

2026-12-07，用户要求再次同步 Codex 上游最新正式发布代码，并使用 Multi-AI Code 原生任务，
每天北京时间 12:00 处理后续源码同步。另报告截图中 Mac 会话多次出现
`stream disconnected before completion: error sending request`，要求检查官方修复。

父仓先从 `e2f892fc0` 安全快进到 `b41f5c4cf`（宿主 2.2.8）；子仓先从旧 `6e09a1b5`
快进到 `0d9fd1cd1684d28f470769552113c23a4bb377f8`，保留 12 月新增工具生命周期与持久 IM
片段转发。继续使用父仓 main 和子仓 multi-ai/im-bridge，没有新建分支、重写已推送历史。
原有未跟踪 MaiAgent/、MaiChat/ 和 2026-11-12 Windows 记录均保留。

本轮交付源码与原生定时任务；不发布新安装器、不替换正在运行的 App，也不处理 MaiChat 仓库。

## 正式发布身份与合并

- [官方正式版 rust-v0.174.0](https://github.com/openai/codex/releases/tag/rust-v0.174.0)：
  `draft=false`、`prerelease=false`，发布时间 `2026-12-04T02:05:06Z`。
- Annotated tag object：`1aa9d8b4d3737552402b954ea6cd8a83e8307605`。
- 实际发布提交：`2d42293d1d32079068f1e4ed8aa70fdbf146ec01`；没有将 API 的
  `target_commitish=main` 当作发布源码，也没有混入 alpha/main 新提交。
- 定制版本：`0.174.0+multi-ai.2d42293d1d`，不是未经修改的官方原版。
- 569 个上游提交，47 个冲突路径。保留新 IM 工具事件身份/序号/完成屏障、审批和本地接管、
  侧会话自动返回、主题与 Native/JediTerm 光标策略、显式 bypass 区分及原 8 MiB 栈预算。
- `/status` 采用上游 StatusReport modal；Remote IM 通过同一报告保留 Markdown 输出，
  账户/额度读同一锁快照，异步刷新不强持有已销毁报告。
- 合并消息保留上游 emitted_cells 边界与 notice 分区，同时保留本地 message_id/长度/数量诊断。
  上游移动的侧栏代码同步迁移自动返回标志：IM 保持 true，普通交互保持 false。
- Cargo.lock 取官方依赖图，仅规范化 182 个继承工作区版本的 path 包。比较确认外部依赖图未变，
  没有执行全量 cargo update。实验 schema 在原 fork 与官方 0.172 字节相同，采用 0.174 版本。
- 审查确认 `--cloud` 在上游目标选择中优先，现有 `--no-daemon` 不会覆盖 Cloud；没有据猜测修改宿主。

## 编译与已验证结果

Windows x64 / MSVC，源码固定 Rust 1.99.1，V8 仍为经过 pin 校验的 152.2.0 archive/binding。
本机 dev/test debug=0、incremental=0；首轮两 compiler job 可用内存降至 3 GiB 以下，后续仅在
自有构建进程改为一个 job，未改变用户默认工具链、全局环境或 8 MiB 栈预算。

- 首轮检查定位两处旧 OS-probe 颜色类型与新 palette 类型不匹配。改为直接构造共享的 optional-fg
  palette 类型；没有使用仅 Windows/test 可用的 From 转换，避免给 Unix 留编译问题。
- 第二轮检查定位一个旧 IM 测试 fixture 缺少 confirmed_permissions；补 None 并保持原断言。
- 第三轮七包 `cargo check --locked --tests` 退出 0：CLI、TUI、Code Mode host、config、core、
  Windows sandbox、codex-api。定向格式检查仅覆盖本次改动 Rust 文件，没有重排无关上游文件。
- 实际新 dev CLI 与 Code Mode host 构建退出 0，耗时 11m50s；版本确认为
  `codex-cli 0.174.0+multi-ai.2d42293d1d`。原始 CLI/helper/Electron 及五个测试 EXE 的 PE
  检查均无缺失依赖或仅靠开发 PATH 提供的 VC runtime。
- 宿主类型检查退出 0；IM 50 文件 521 通过、1 跳过；启动/工具事件 11 文件 195 通过。
  启动测试原断言写死 `:` 和 `/bin`，Windows 失败；修正为平台 delimiter 和实际仓库 helper
  路径后同例与整组通过。生产 PATH 构造原已正确，没有改产品代码来掩盖测试错误。
- 实际隔离 gRPC 新 helper 返回 42 / undefined / 42，验证双会话隔离、关闭首会话后第二会话仍可用，
  HTTP/2 连接与 stdin 关闭后正常退出 0，无强杀、无剩余自有进程。
- 实际新 CLI ConPTY 显示准确版本与三项登录菜单。首个脚本发送 Ctrl+C 太早，撞上上游菜单初绘后的
  清空输入步骤；最终通过非激活 Down 导航的实际菜单响应确认就绪，再发 Ctrl+C，Rust 正常退出 0。
  退出后仅释放自有 HPCON/worker/socket 句柄，让 headless harness 正常退出；未调用终止内核的 API。
  原失败和 500ms 诊断记录保留，没有将诊断延时当作最终就绪证明，也未修改产品来修补 QA 脚本。

Rust 338 项定向回归第一轮为 311 通过、27 失败；四项官方网络回归和两个 Core gRPC 用例均通过。
4 个光标失败来自测试进程继承 NO_COLOR=1；只在自有测试环境移除后九个光标用例全部通过，未接受
无色输出造成的错误快照。其余 23 个测试为定制版本号、换行和 modal 标题布局差异；继续执行测试
中的后续断言又暴露同类版本快照。独立审阅共 32 份实际候选，仅更新版本/布局内容、保留元数据，
未修改 Rust 语义断言或光标快照。三个多快照 status 用例分别通过后，原完整筛选重新执行：
**338/338 通过，55 条 leaky fixture 警告，10162 未选中，nextest 退出 0，耗时 32.916 秒。**

宽范围 TUI fixture 会留下后台子进程（包括 Git）：nextest 首轮记录 51 条 leaky 警告。实际断言执行约
35 秒后退出，而复用的私有 job 在额外 5 秒子进程自然退出宽限结束后清理了自己的残留进程；这
不是 1200 秒测试执行超时，也不等于真实 CLI/gRPC 退出失败。真实运行探针分别要求无强杀、零剩余，
与 libtest fixture 的警告及清理明确区分。

## 每日原生任务（已创建并独立复核）

通过现装 Multi-AI Code 2.2.6 原生任务管理 UI 保存任务，没有重启或安装第二个 App，没有直接
写 SQLite。保存和刷新走现有 scheduled-tasks:create/list；执行者查看了任务窗口截图，根执行者
再次以 SQLite mode=ro、query_only 验证完整目标与内容。

| 项目 | 实际值 |
| --- | --- |
| 项目 | p_mrjycvzd_10cd34 → E:/OpenSource/multi-ai-code |
| 任务 | ID 1，Codex 上游正式版同步，已启用且只有一项 |
| 时间 | 每天 12:00；Windows China Standard Time，UTC+08 |
| 首次下次时间 | 2026-12-08T12:00:00+08:00 |
| 限定权限 | 允许代码改动、允许 git 提交；测试无需重复确认；180 分钟 |
| 内容 | 1891 字，SHA256 d194760700481bade02c4d778961e23ee6efd03e033acc11849a292dea0f3edf |
| 实际运行记录 | 0；没有点击运行、没有重复触发本轮合并 |

完整目标限定 stable-only、安全快进、保留定制和用户工作、有证据地解决冲突、固定工具链/V8 校验、
实际运行和定向回归、检查通过才按子仓→父仓顺序推送、向 whq-iphone 回报；不自动发 Release 或替换 App。
已将三项历史未跟踪数据明确为只保留的已知基线，防止后续任务因其存在而永久误判工作树忙碌。
编辑空 instructions 的现装 UI 会填默认项，已通过 UI 清除并复核最终仍为 []；其他字段保持原值。
编辑器没有独立 description 输入，说明及限制完整放在 goal，不是缺少执行要求。

App 和项目 AICLI 需要运行；到期没有会话会保留待运行并在后续扫描补发。UI succeeded 仅表示
prompt 已派发，不代表合并/测试/推送完成；首次实际定时执行尚未到点，不能宣称已经跑过。

## 断流截图与官方修复

通用 `CodexErr::Stream(String)` 包装也接受 Network/Build 错误，因此这句话不能独自证明代理、TLS、
已有流断开阶段或具体服务拒绝原因。截图两次失败的实际 Mac 进程版本和底层错误链尚未取得，未将
下面的源码缺陷存在或 mock 测试通过冒称为截图根因已确认。

- [#62742](https://github.com/openai/codex/pull/62742)：写缓冲压力下保留并刷新心跳 pong。
- [#62749](https://github.com/openai/codex/pull/62749)：写失败后读取已就绪的服务端回复，避免掩盖拒绝原因。
- [#62771](https://github.com/openai/codex/pull/62771)：上传阻塞时仍驱动输入消息处理。
- [#64923](https://github.com/openai/codex/pull/64923)：补充 WebSocket 降级 HTTP 的错误类型/状态诊断。

前三项已核对 merged=true、实际 merge commit 在 0.174 内。更强的逐文件证明：实际旧 fork 的
responses_websocket.rs blob 为 af2786b6593c03da536d8335c6c305adadba4224，与官方 0.172 及
第一个 PR 的修改前文件一致；三个 PR 在此文件形成连续修改链，排除了旧 fork 已等价 cherry-pick
这些机制的误判。四个对应官方回归已在当前 fork 实际通过，但未触发真实账号、模型或付费请求。

## 最终源码与构建身份

子仓已提交并推送 `b2683c6df9387ec24230a28f0e9e3b1f886b8a3a`；实际父提交为原 fork
`0d9fd1cd1684d28f470769552113c23a4bb377f8` 和官方 release
`2d42293d1d32079068f1e4ed8aa70fdbf146ec01`。已独立读取远端分支确认该 hash。
父仓 gitlink 随本记录更新到该提交，父仓最终提交身份见文件 Git 历史与完成回报。

提交后再运行官方 `scripts/build-aicli-codex.mjs` 的 dev 构建入口，退出 0，缓存构建耗时 4.58 秒。
`bin/aicli/manifest.json` 的 sourceCommit 为 `b2683c6d…`，版本准确；复制产物与之前实际运行的
raw 二进制逐字节 SHA256 相同，未用只改 manifest 的方式冒充新构建：

| 二进制 | 字节 | SHA256 |
| --- | ---: | --- |
| codex.exe | 392564736 | b781b9e5ac849950e987abc6dab520385e10c365b35c8bae03a309a9c6c8b616 |
| codex-code-mode-host.exe | 93468160 | e1b05f3253aae511700f971563cffed520a11a4b6a1aa8bfa3aed7a577fd2d67 |

检查发现两个固定宽度快照包含有意义的尾部空格：MCP wrapped URL 与官方 0.174 blob 完全相同，
Windows 权限菜单与原 fork HEAD blob 完全相同。保留其显示列宽；除此之外相对两份基线的 whitespace
检查均通过，没有为消除警告重排上游快照。父仓类型及 120 字符行宽检查也通过。

## 证据与边界

本机证据保留在 .cache/codex-0174-*、native-codex-daily-task-*，不随仓库分发。
原始运行记录标注未提交 merge 的 base/tag/diff hash；提交后的官方构建和 SHA 绑定记录再确认
相同已测试字节及真实提交，未把旧 HEAD 或旧缓存当作最终来源。
本轮没有安装/替换现用应用；源码同步不等于用户正在运行的 Codex 已更新。未访问截图对应 Mac
进程，未改变代理或账号，未声称所有上游测试/全部运行路径或 Mac 平台通过。
