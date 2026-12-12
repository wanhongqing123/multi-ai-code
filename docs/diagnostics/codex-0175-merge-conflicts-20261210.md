# Codex 0.175.0 定时同步：合并冲突现场（2026-12-10）

## 来源与现场

本轮实际开始：北京时间 2026-12-10 12:00:26。
父仓 `main`：`66a593f75f311b49b9a175c4706e228201c79421`。
子仓 `multi-ai/im-bridge`：`b2683c6df9387ec24230a28f0e9e3b1f886b8a3a`。
最后已提交的内核版本仍为 `0.174.0+multi-ai.2d42293d1d`；当前未完成合并不能作为新版本运行产物。

官方 `/releases/latest` 返回 0.175.0，draft=false、prerelease=false，
发布于 `2026-12-09T01:53:45Z`。Tag `rust-v0.175.0` 指向 annotated tag 对象
`740b6bc27193e42ba1a741443760ab77a1bae243`，解析后实际提交为
`e238de1bcd1053af0d24da373a37391f5dd4df63`。
没有用 release 的 `target_commitish=main` 代替实际基线。

先核对分支、tracked/untracked、Git 操作标记和编译进程，未发现其他进行中的 Git/构建操作。
已知三个外部未跟踪项保留；上一项诊断文件
`house-maichat-queued-model-request-20261208.md` 的 SHA 与前次回执相同，归属明确，原样保留且不纳入本轮提交。
该已知文件本身不再被当作自动同步阻碍；本轮没有执行任何会话恢复。

## 实际操作

父子仓各自 fetch origin、仅尝试安全快进，结果均为 0 ahead/0 behind、Already up to date。
随后在子仓执行：

```text
git fetch --no-tags upstream refs/tags/rust-v0.175.0:refs/tags/rust-v0.175.0
git merge --no-commit --no-ff refs/tags/rust-v0.175.0
```

本地 tag 对象与 peeled commit 均与官方 API 一致。
上游相对当前基线新增 180 个提交，merge-base 到上游差异为
1211 files changed / 65162 insertions / 45159 deletions。
合并返回 1，当前 HEAD 保持 b268；MERGE_HEAD 字面值是上述 annotated tag 对象，
而不是已提交的新 merge commit。现场未 abort、reset、stash、清理或强制覆盖。

## 未解决的 11 个冲突

相对 `third_party/aicli/codex/`：

1. `codex-rs/Cargo.lock`
2. `codex-rs/Cargo.toml`
3. `codex-rs/cli/src/main.rs`
4. `codex-rs/config/src/loader/tests.rs`
5. `codex-rs/core/src/config/config_tests.rs`
6. `codex-rs/tui/src/app/app_server_requests.rs`
7. `codex-rs/tui/src/app/side.rs`
8. `codex-rs/tui/src/app/startup.rs`
9. `codex-rs/tui/src/app/tests/new_session_tests.rs`
10. `codex-rs/tui/src/app/thread_routing.rs`
11. `codex-rs/tui/src/tui.rs`

其中两份配置测试为 modify/delete：上游删除而本地有定制修改，Git 保留了 HEAD 文件。
没有文本冲突标记不等于它们已经解决，不得直接删除来让索引变干净。

## 阻塞证据与不能自动选边的原因

- `app_server_requests.rs:151` 附近，本地执行审批使用 `ExecApprovalRegistry`，
  维护 pending/summaries/resolved/resolved_order；上游新增生产路径 `retain_threads()`，
  仍引用原 `exec_approvals`，同时调整 user verification 的线程清理。
  直接保留上游会引用不存在的本地字段；只保留本地则丢失新线程清理接口。
  需要确定线程清理时 pending 审批和已处理审计记录的保留边界，并提供回归证明。
- `thread_routing.rs:1204` 附近，本地在执行审批 RPC 失败时恢复 pending 并返回错误，
  成功时记录 decision/source；上游改为仅向当前显示线程展示错误。
  必须同时验证失败恢复、重复审批抑制与后台线程错误隔离，不能以任选一侧代替兼容设计。
- `side.rs:1166` 附近，本地 `auto_return_on_turn_complete` 与上游
  `self.threads.side_threads` 状态迁移重叠，需把自动返回语义迁入新结构。
- `startup.rs` 和 `new_session_tests.rs` 的 ChatWidget boxing 与上游 backend generation
  初始化、voice state 替换重叠，不能靠移除原栈边界或增大全局栈解决编译/测试。
- `tui.rs:577` 附近，宿主强制调色板优先逻辑与上游颜色 setter 接口调整重叠，
  需要核对新接口及原主题回归，而非简单覆盖。

本轮没有建立证明上述组合语义正确的验证结果，因此按任务“有歧义则保留现场并报告”规则停止自动取舍。
不是将普通版本号冲突单独视为安全阻碍，也没有将未验证的合并推到远端。

## 已验证与未验证

已验证：官方 stable/tag/实际提交、本地精确 tag、origin 同步状态、冲突清单与冲突代码位置、
用户旧工作保持。完整命令日志在 `.cache/codex-daily-20261210-*-fetch.log` 和
`.cache/codex-daily-20261210-merge.log`，任务回执在
`.cache/codex-daily-check-20261210-120026.json`。

未验证：0.175 的 Rust/V8 构建环境、编译、定向测试、CLI 首启、准确运行版本、当前 Code Mode 的实际会话。
它们均未执行，不能沿用此前 0.174 缓存或测试报告冒充通过。
没有提交/推送任何 merge、父仓 gitlink 或文档，没有打包/发布/安装/替换现用程序，
没有修改账号、全局环境、MaiChat 仓库或原有未跟踪数据。

## 下一步

优先继续处理现有 merge，不再启动第二次合并。先审阅审批账本/线程生命周期迁移，
建立失败恢复与重复决策的区分性测试，再迁移被上游删除的配置测试和其余定制边界。
保留准确版本标识、原断言与 8MiB 栈预算，随后按官方入口执行隔离 Windows 构建和实跑验证。
全部通过后再单独提交/重链核对内核身份，先推子仓，再提交并推父仓限定改动。

## 2026-12-12 续作结果

以上保留 12 月 10 日现场事实。用户要求继续后，原 11 项冲突已解决并验证，
0.175 本地检查点为 `0fcd37eaedb571d7f80824eeb6cb81d0dcafe479`：
七包 locked check、362 项原生定向测试、3 项 CLI 测试、隔离实际 CLI/Code Mode 均通过，
提交后官方构建与 manifest 身份核对通过。旧 0.175 merge 已结束，不再是当前阻碍。

随后接入当日最新正式版 0.177.3，最终子仓为
`48d1c431f93a225bde1fc25e5465637fe86b5071`，410 项定向测试和实际新二进制验收通过，
已推送原 `multi-ai/im-bridge` 分支。详情、实际路径/摘要、发现的问题与边界见
[续作验证报告](codex-0177-source-sync-20261212.md)。未发布安装包或替换现装 App。
