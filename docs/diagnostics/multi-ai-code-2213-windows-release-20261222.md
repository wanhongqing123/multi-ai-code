# Windows 2.2.13 连发回执修复与发布验收

2026-12-22 北京时间，Windows x64，工作目录 `E:\OpenSource\multi-ai-code`。
参见[回执问题](codex-im-pending-steer-20261222.md)和[联合记录](multi-ai-code-2213-release-20261222.md)。

## 对照方法与结果

在独立 HOME、CODEX_HOME、临时工作区启动包内 Electron 和 node-pty，以 ConPTY 运行包内 Codex。
使用冻结源码的 structuredOutputBridge 通过控制通道提交模拟 IM，Responses 服务只监听环回地址。
连发探针关闭插件，代理拒绝外部请求。机器与人工输入分别测试连续提交 9 条，以及首个请求出现后再发其余 8 条。
编号固定为 BURST_0 到 BURST_8。首个请求可能被替代，以最终用户请求中的顺序与出现次数为准。
等待响应完成后读取 xterm 140 × 45 当前可视区，保留原始终端流用于检查预览是否曾经出现。

- 2.2.12 负对照在同一 Windows 环境复现。机器组 9 条均按顺序进入最终请求，屏幕显示完成标记和 Worked for，
  同时仍有 Messages to be submitted after next tool call 以及编号 1 到 8。程序正常退出，预览断言失败。
- 2.2.13 封包目录与 ZIP 解压副本各运行 4 组，合计 8 组。每组均出现过待提交预览，最终请求中 0 到 8
  各一次且顺序正确，完成后的视口无旧预览。4 个人工组均观察到关联正确的 assistant_final。
  8 次 Ctrl+C 退出码均为 0，未强杀，PID 均已回收。详细结果见发布文件 verification.json 的
  `rootReview.oldControl` 和 `rootReview.imBurst`。未使用真实账号、腾讯 IM 或付费模型。

## 构建与身份

22:44:24 在父仓 `621ba209db4742438afc269ec23b9ba7e695c3f9` 上预编译已快进的新子仓
`c3b49532a4cb8308654bb99575dbbe2207b1a922`。正式封包和验收固定在父仓
`6adf6626a21a4ecd8dc9507f7c01ba037655bce5`，指向相同子提交。
Rust 1.99.1、固定摘要的 V8 152.2.0，运行
`cargo build --locked --release --bin codex --bin codex-code-mode-host`。
2 jobs、opt3、thin LTO、4 CG、line-tables-only，保留 8 MiB 栈预算。
Cargo 日志确认重编 codex-tui 和 codex-cli，耗时 39 分 16 秒，保留 5 条未用变量及函数等警告。
原始 PE 依赖通过后执行官方 `scripts/build-aicli-codex.mjs`，再用 `npm run dist:win -- --publish never`
指定独立输出 `.cache/electron-20261222-2-win32-x64`。23:26:22 封包完成。

- 两份应用的 manifest 指向新子提交，版本仍显示 `codex-cli 0.179.0+multi-ai.def35dcf1e`。
  CLI SHA-256 由旧版的 `e76e9277…` 变为 `a951b3c8611a33545ba148f0c5fac6637b827f631df8629293af055a27e3855f`。
  helper 摘要 `75531f0c9c94c40e883b39020a72301392f462aca5ece9d2a12fba14616579e5` 与上版相同。
- ZIP 补入同次封包的 elevate.exe 后再提取。与封包目录及静态解开的 NSIS 载荷逐项核对，
  657 个文件、1,035,390,604 字节一致。Windows 未签名，未执行安装器，未替换现装程序。
- 常规 14 项通过，含 PE、原生模块、配置、登录页、默认终端、复制保护与显式关闭、Rust 和 Node gRPC、
  工具退出 0 和 7。两份登录页截图已查看。另测时光胶囊的模拟 SQLite 3,001 条取最近 3,000 条。
- 类型和行宽检查通过，IM 523 项通过、1 项跳过，启动及打包 173 项通过。

## 原生测试的进程回收边界

使用 `cargo nextest run --locked --lib -p codex-tui` 定向选择 IM、待提交、回显和回执相关的 85 项。
断言全部通过，其中两项被 nextest 标为 leaky。单线程复测这两项与新增乱序回执断言，3 项通过，
`remote_im_side_creation_preserves_auto_return_before_thread_started` 和
`foreground_im_side_completion_returns_only_for_its_own_thread` 仍标为 leaky。
两次主测试进程均退出 0，等待子进程自然退出超时，仅回收私有测试作业，无剩余 PID。未确认残留原因。
新增 `remote_im_optimistic_steer_acknowledges_only_its_own_echo` 两次均通过且未被标记。

## 发布回读

Mac 直传失败后，Windows 核对 IM 收到的 18 段，按清单合成原始 DMG，并用实际 latest-mac.yml
校验 SHA-512。首次取更新配置失败，串行重试成功。只向草稿 493008319 上传完整 DMG 及 Windows 六项。
另从 GitHub 实取全部 Mac 五项，DMG 922387238 共 298,958,599 字节，两种摘要均匹配。
已比对 Mac 实取 Windows 六项的记录。两端互核后由 Mac 于 23:40:33 统一发布。
23:41:50 完成 Windows 无凭据回读，17 次请求均 HTTP 200，Latest、正式标签
`electron-20261222-2`、gitlink、完整分页 11 项、两份校验清单和更新配置均通过。
