# 2.2.13 连续 IM 输入修复与 Mac 实包验证

本轮发布源为 `6adf6626a21a4ecd8dc9507f7c01ba037655bce5`，Codex 定制子仓为 `c3b49532a4cb8308654bb99575dbbe2207b1a922`。
上游基线没变，`codex-cli 0.179.0+multi-ai.def35dcf1e` 的版本字符串与 2.2.12 相同。
核对时须同时使用 manifest 的 sourceCommit 和实际包内 SHA-256。
[回执问题诊断](codex-im-pending-steer-20261222.md)记录了现场与源码回归。

## 独立构建

2026-12-22 北京时间 22:45 在 macOS 27.2 arm64 的独立工作树启动正式构建。
工具链为 Rust 1.99.1、Node 22.19.0，使用子仓锁文件，V8 152.2.0 的归档与绑定
均通过当前源码内的固定摘要校验。运行 `npm run build:aicli`，Cargo release 用时
20 分 44 秒。保留 Thin LTO、4 个代码生成单元，Mac 本次使用 5 个构建任务、
debug=0、incremental=0。保留未使用变量和函数等警告，链接器提示
`__eh_frame` 大于 16 MiB，可能影响异常展开性能。
`npm run dist:mac -- --publish never` 在 23:07:57 成功完成，按最终 DMG 生成更新配置。

- Mac 包内 CLI 为 `416b670c206f7fc7808cb588e66f929f2130751c4a40f3f4506eee30f1c06696`。
- 包内 helper 为 `7eea4c0d7e40baec7bfb92fd214ab05c273f49f223d7bdbaa8ff0f6583ef3015`。
- 封包目录和只读挂载应用 536 个条目一致，合计 798,304,910 字节。
  两份均通过严格 ad-hoc 签名、28 个 Mach-O 依赖、原生模块、gRPC 双会话、
  登录页和默认 PTY、时光胶囊、命令退出码 0 与 7 及输出回传测试。
- Mac 宿主类型和行宽检查通过，IM 522 项通过、2 项跳过，启动和打包 176 项通过。
  时光胶囊测试使用模拟 IM 和各自隔离的 SQLite，未登录真实账号或发送真实消息。

## 复现与正式包对照

用真实 node-pty 和当前宿主的 structuredOutputBridge 连接包内 CLI，通过本地 Responses
测试服务接收请求。预热后按编号 0 至 8 连续提交。分别测试机器来源、人工来源、
首个模型请求到达后再追加。模型请求中逐条检查编号顺序及唯一性。用 xterm 解析 PTY
输出，核对执行阶段出现过待提交预览，并在任务显示完成后读取当前屏幕。
不能把终端滚动记录中曾经出现的提示当作最终画面残留。

两份 Mac 应用各三组均通过，模型最后一次请求都含全部九条，人工来源收到最终答复。
六组均未残留旧预览，CLI 正常退出并完成回收。测试使用本地模拟服务，连发探针在
测试目录中禁用插件。未使用付费模型，未让用户的旧会话重新投递消息。

第一次工具测试等待最终回复超时，清理时记录中已包含退出 0 的命令及最终答复。
第二次成功命令通过，失败命令在会话初始化之前排队，日志记录
`cannot submit user message before session is configured; queueing`，未产生模型请求。
两次超时保留为失败。低电量期间保存进度，接电后在同一份 DMG 上复验。
工具和连发探针从桥接就绪后固定等 1.5 秒，改为等待 status 返回 Session 标识，
保留原响应时限和断言。此项只改验收脚本，未证明产品能消除所有冷启动排队延迟。
第三轮所有实包验收步骤退出 0，没有强制清理或自有残留进程，验收后正常卸载镜像。

## 传输

Mac 直传遇到 EOF，核对并清理本轮失败的 starter 922368505。Windows 端按
18 个分段各自的长度及 SHA-256 确认接收，合并得到 298,958,599 字节。
少数 IM 回执早于上传完成而超时，以对端实际收到的文件为准。整包与 Mac 验收原件
SHA-256 一致，未重新封装。

## Windows 与交叉验证

Windows 在父仓 621ba209 时开始预编译，Rust 输入始终为 c3b49532a4。正式复制、封包及
验收均使用 6adf6626a。Rust 1.99.1、Thin LTO、4 个代码生成单元、2 个构建任务、
line-tables-only。CLI SHA-256 为 `a951b3c8611a33545ba148f0c5fac6637b827f631df8629293af055a27e3855f`，
与上版不同。未涉及本次 TUI 修改的 Windows Code Mode helper 与上版字节相同。

Windows 端先用 2.2.12 对照，确认最后模型请求包含 9 条且终端仍显示其余 8 条。
新封包目录和 ZIP 副本各运行机器、人工两种来源，每种分别覆盖立即连发和等待首次模型
请求后追加，共 8 组。每组都捕获了待提交提示、收到完整有序的 9 条、最终视口无残留，
正常退出且无自有进程残留。14 项常规验收通过。补入同次 staging 的 elevate.exe 后，
安装器静态提取与 staging、最终 ZIP 三方 657 个文件、1,035,390,604 字节一致。
安装器未运行，程序和安装器均未签名。

Mac 从 GitHub 重新下载完整 DMG 及 Windows 6 项，按资产 ID、大小、SHA-256 核验。
远端 Windows 报告与 IM 原始报告逐字节一致，安装器与 DMG 的 SHA-512 均与各自的更新
配置相同。临时分段仅用于传输，最终清单无分段和 starter。

## 发布与公开回读

[2.2.13 正式版](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261222-2)
于北京时间 23:40:33 发布为 Latest，ID 493008319。同日上一版已使用原日期标签，
本次在日期后追加 -2。发布前双方确认身份、原始字节、校验清单与更新配置。
发布后 Mac 无凭据回读页面 HTTP 200，标签指向冻结提交，公开资产完整分页共 11 项，
两个 SHA256SUMS 文件分别覆盖 Mac 4 项和 Windows 5 项。两个公开更新配置与实际文件大小和
SHA-512 一致，旧版 492819951 的 11 项身份保持不变。

| 正式资产 | 字节 | SHA-256 |
|---|---:|---|
| `MultiAICode-2.2.13-arm64-SHA256SUMS.txt` | 389 | `1780c397258130bc150b5a0eccf0fd1ebb7b3bcd91c4d7322432451d62f4f4b6` |
| `MultiAICode-2.2.13-arm64-verification.json` | 199876 | `c7a9eba18346231f8d6dd76728cb04fa3671f7332131f93b9fe1b32ca6cf0795` |
| `MultiAICode-2.2.13-arm64.dmg` | 298958599 | `5d1f215636ef9f47f813a00d6f5121bc0dec6a8a6bf8710dea6f4043b772b983` |
| `MultiAICode-2.2.13-arm64.dmg.blockmap` | 314155 | `75e01a694f5b5fe6d1f8b243d8e532311bd9bc7e2ce53bcd284b88440c6b60d4` |
| `MultiAICode-2.2.13-win32-x64-SHA256SUMS.txt` | 478 | `cdf9baf50bbfbaf62306b74b021fcc34b10d746a97f2801127fd84bbe06d9f8e` |
| `MultiAICode-2.2.13-win32-x64-verification.json` | 2925399 | `bb8585862739adf6d20bf612393403a8d68571571e49e33ba9c7f1363d4744c5` |
| `MultiAICode-2.2.13-x64.exe` | 263654329 | `40cb89d23e6fa9862113fa17b3e2a32630e038d96698a75a92edc269924271c6` |
| `MultiAICode-2.2.13-x64.exe.blockmap` | 271523 | `4a9d7ba2d88dcb364aeb2e5671e7e115143a828c823ca066b4a384731166af48` |
| `MultiAICode-2.2.13-x64.zip` | 355586502 | `5ff117600ce349f2852d0a4145731fdbd9216a62654d580f07a2d5d5775e0dc1` |
| `latest-mac.yml` | 354 | `60f5fe5ba72205ebce60ba8085fc2cc0b57e71c942aaca1b0c625840fe25b28e` |
| `latest.yml` | 350 | `1d8fa1ae7b822cd21d565940e35329fd2d7a0103dc1a936fb57fda949373e541` |
