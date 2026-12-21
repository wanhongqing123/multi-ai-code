# Multi-AI Code 2.2.11 联合发布与 Mac 验收

2026-12-21，时间为北京时间。父仓 `52bcaa85bacf2949129d3078d1ee88f6c032a7ef`，
Codex 子仓 `e750fc827e3d3bcb633091d2bf3ce2af5c9bbb10`，内置 `codex-cli 0.179.0+multi-ai.def35dcf1e`。
上游正式提交为 `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`。
[同步记录](codex-0179-windows-sync-20261221.md)列出了定制改动与源代码测试。

## 构建与复现

在 macOS 27.2 arm64、Xcode 27.1、Node 22.19.0、npm 10.9.3 的独立目录检出两个精确提交。
锁文件只有宿主版本变化，复制原有 node_modules 后由打包脚本针对 Electron 重编原生依赖。
使用本机独立工具链 Rust 1.99.1，未更改默认 Rust。先执行
`cargo fetch --locked --target aarch64-apple-darwin`，再运行 `npm run build:aicli` 和
`npm run dist:mac -- --publish never`，输出指向独立目录。内核 13:26:06 开始，Cargo
用时 31 分 37 秒，13:58:14 进入封包，13:59:44 完成，两步退出码均为 0。实测主程序
opt-level 3、Thin LTO、4 个代码生成单元，3 个构建任务，debug=0、incremental=0。
两步最低可用空间分别为 7.18 和 5.66 GiB。保留未使用变量、函数以及链接器关于
`__eh_frame` 超过 16 MB 可能影响异常处理性能的警告。

- 两次直接执行 `python3 scripts/resolve-codex-v8-env.py aarch64-apple-darwin` 均因静态库
  摘要不符被拒绝。改从上游 GitHub Release 按资产 ID 567976738、567976734 读取原文件，
  用 `RUSTY_V8_ARCHIVE` 和 `RUSTY_V8_SRC_BINDING_PATH` 交给同一解析器。
  152.2.0 的静态库和绑定文件与子仓固定摘要逐项相符。首次下载内容不符的原因尚未确认。
- V8 离线测试 2 项、类型检查和行宽检查通过。第一次 Vitest 只设置 maxWorkers=2 与
  默认下限冲突，无用例执行。指定 minWorkers=1、maxWorkers=2 后远程 IM 50 个文件
  520 项通过，2 项跳过。启动和原生打包回归 9 个文件 176 项通过。
- 独立封包目录缺少 latest-mac.yml，首次验收在输入检查处停止。按原 DMG 的版本、名称、
  大小、修改时间与 SHA-512 生成配置，独立解析再校验。后续未重新构建或更改 DMG。

## GUI 验收与保留的失败

对同一 staging App 和只读挂载的 DMG，隔离用户目录、应用数据及 CODEX_HOME，启动登录页，
通过生产 preload 读取版本并请求空参数默认 Codex 终端。检查登录菜单三项、实际路径、来源、
`--no-daemon`、Ctrl+C 复制保护、显式关闭终端与程序正常退出。全程未触碰现装应用和账号。

1. 首次 staging 在获得版本前收到 CDP -32000（Execution context was destroyed）。
   仅对首次只读版本查询的这一错误在原 10 秒内重新读取，后续有副作用的操作不重发。
2. 第二轮 staging 通过。挂载版已正常回收 PTY，但延时查询 Electron app 并请求退出后，
   在 8 秒内未观察到程序结束。保留该次失败和清理记录。没有证据确定超时的具体原因。
3. 第三轮在调试器仍连接时解析 app，确认 PID 和调用结果，记录 before-quit 事件。
   原 20 秒菜单、8 秒退出预算不变。两份应用全量复验通过，登录截图均已人工查看，
   GUI 正常退出 0，未强制清理，无已观察到的自有残留进程。前两次失败未计为通过。

两份应用 536 个条目合计 798,380,668 字节，文件摘要、模式和符号链接一致。
严格 ad-hoc 签名校验、28 个 Mach-O 依赖解析、SQLite 3.49.2 和 node-pty 实际加载通过。
Electron 33.4.11、Node 20.18.3、ABI 130。两份包内 Code Mode gRPC 均验证
42、undefined、关闭第一会话后再得 42，连接关闭与标准输入 EOF 共同结束后正常退出。
两份应用分别通过本地模拟模型的命令退出码 0 和 7，输出送回模型，独立 CLI 可自然 Ctrl+C 退出。
不涵盖真实账号、付费模型、生产跨设备 IM、默认公网插件下载、Intel 或旧 macOS。
只读镜像已正常卸载。

## 传输与复核

完整 DMG 首次上传命令在 GitHub GraphQL 请求阶段遇到 EOF。按 16 MiB 切成 18 段，
逐段验证，使用[工作流 50741405152](https://github.com/wanhongqing123/multi-ai-code/actions/runs/50741405152)
在冻结提交恢复原文件。确认完整对象 ID 914336916 与本地大小和 SHA-256 一致后，
逐个核对并清除本次临时分段。Windows 端从 GitHub 获取完整 298,985,643 字节，
复核 SHA-256、更新配置 SHA-512、其余四项和校验清单均通过。

## Windows 交叉验收与公开结果

Windows 端提交的验收报告包含 14 项检查。安装器静态解包、封包目录和 ZIP 解压副本
的 657 个文件合计 1,035,416,810 字节。初始 ZIP 缺少 NSIS 后加入的
`resources/elevate.exe`，补入同次封包目录的原件后重新解压并逐文件核对。
两份运行副本均通过默认终端、GUI、原生模块、配置、Rust 与 Node gRPC 和工具 0/7 检查。
两次 Browser.close 都伴随 CDP 断开，进程最终退出码均为 0，未强制终止。
Windows 安装器未签名，未实际执行安装器。

Mac 端从 GitHub 下载 Windows 六项。第一次完整流读取在 EXE 39,500,352 字节、
ZIP 35,422,080 字节时分别退出 1。原因未确认，保留失败记录。第二次由起点完整重读，
在内存对每个数据块累计 SHA-256 和 SHA-512，不复用失败前缀。两次完整文件读取均退出 0。
四个小文件另行下载，验证报告与 Windows 发送的原文件逐字节相同。两份清单分别覆盖
Mac 的另外 4 项和 Windows 的另外 5 项。两份更新配置的大小和 SHA-512 与实际文件相符。

[Release 490740229](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261221)
于 14:38:34 发布为 Latest。发布前双方按完整分页确认下表 11 项，发布后 Mac 端
无凭据回读确认页面 HTTP 200、Latest、标签的实际提交与子模块指针、资产身份、校验清单
和更新配置一致。旧版 479314682 的 11 项资产 ID、大小和摘要均保持不变。

| 正式资产 | GitHub ID | 字节 | SHA-256 |
|---|---:|---:|---|
| `MultiAICode-2.2.11-arm64-SHA256SUMS.txt` | 914307260 | 389 | `9544552c3a7dc48058a35e72c0da01003b81da6fea3ca00555dad97ecc1eed5b` |
| `MultiAICode-2.2.11-arm64-verification.json` | 914308418 | 178347 | `d895da2fde1efadeecad136be98922f944044c6dc3069e4882e18c056ebf6d8f` |
| `MultiAICode-2.2.11-arm64.dmg` | 914336916 | 298985643 | `bd9b0f393ea3fde827975e6a7971ad7a930cde890ae867c7be26c0c6202d494c` |
| `MultiAICode-2.2.11-arm64.dmg.blockmap` | 914309104 | 312934 | `bd7c6fc44d475bfb58425b4d8a10031bb1ad6c2b1b2760e3cac797c9d79e20a1` |
| `MultiAICode-2.2.11-win32-x64-SHA256SUMS.txt` | 914379466 | 478 | `dbca99a357353401ab3865f26cce47e30e4ceec0f338b9b11fff61234d9a80e6` |
| `MultiAICode-2.2.11-win32-x64-verification.json` | 914378187 | 2881974 | `4e7b4c9c21f954a8eef9394b584f1a90d69790d0b98bd75c6d452d9b19bf06a9` |
| `MultiAICode-2.2.11-x64.exe` | 914367135 | 263683672 | `3fe829ef521bac463c9b443466a3d2e631a5adfbaed56644fde10eb4aa544310` |
| `MultiAICode-2.2.11-x64.exe.blockmap` | 914371669 | 271241 | `0f15916b3959d2537d6f86e7ecaabd470ebe187098f3034bf1e194d645559854` |
| `MultiAICode-2.2.11-x64.zip` | 914372984 | 355578058 | `7967700e9b9b4b3e288cfc8b019797c1fc4c68b774770f6fb3a8d09400683588` |
| `latest-mac.yml` | 914306260 | 354 | `96b45f78a166fa4141edf0a5912677d559b6b3683569c9d13dc22e44c40dc7e2` |
| `latest.yml` | 914377179 | 350 | `f5276db9a186cce88579e6c972b880ab122e0a70aa85eadf9e373d2e251744a9` |
