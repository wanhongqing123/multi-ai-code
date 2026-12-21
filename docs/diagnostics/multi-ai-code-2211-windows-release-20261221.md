# Multi-AI Code 2.2.11 Windows x64 发布验收

2026-12-21 北京时间 13:20 开始本次出包。此前的[源码同步回归](codex-0179-windows-sync-20261221.md)已完成。本轮单独验证发布包，未运行安装器、替换现装程序或登录真实账号。

## 构建与身份

- 父仓 `52bcaa85bacf2949129d3078d1ee88f6c032a7ef`，子仓 `e750fc827e3d3bcb633091d2bf3ce2af5c9bbb10`，上游 `rust-v0.179.0` 对应 `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`。
- Windows x64 工作目录 `E:\OpenSource\multi-ai-code`，输出 `.cache/electron-20261221-win32-x64/`。Node 24.14.0，npm 11.9.0，Rust 1.99.1，MSVC 14.44。按源码固定摘要验证 V8 152.2.0 的 Windows 静态库及绑定文件。
- `cargo build --locked --release --bin codex --bin codex-code-mode-host` 耗时 58 分 06 秒。使用源码 release 配置，优化等级 3、thin LTO、4 个代码生成单元、line-tables-only、split-debuginfo off、strip false、2 jobs、禁用增量编译，保留 8 MiB 栈预算。
- 原始 PE 依赖预检、`scripts/build-aicli-codex.mjs` 构建复制与 manifest、`npm run dist:win -- --publish never --config.directories.output=E:/OpenSource/multi-ai-code/.cache/electron-20261221-win32-x64` 均退出 0。保留 core 未用变量、app-server 多余 mut、TUI 三项未用方法或函数警告。Windows 安装器及宿主未签名。
- 冻结版本通过类型检查、行宽检查。IM 测试 521 项通过、1 项跳过，启动与打包 9 个文件 173 项通过。

## 实包检查

1. 封包器生成的 ZIP 缺少 `resources/elevate.exe`。从同次封包目录补入该文件，再独立解压最终 ZIP 和 NSIS 安装器。两个提取目录与 `win-unpacked` 的相对路径、大小和 SHA-256 逐项一致，共 657 个文件、1,035,416,810 字节。未执行安装或系统升级流程。
2. 对 `win-unpacked` 和 `zip-actual-extracted` 分别运行六组检查，加上两次载荷比对，共 14 项通过。两份应用均为 2.2.11，实测 `resources/app.asar.unpacked/bin/aicli/codex/win32-x64/codex.exe --version` 为 `codex-cli 0.179.0+multi-ai.def35dcf1e`，manifest 的 sourceCommit 为上述子仓完整 SHA。CLI 哈希为 `e76e9277f953e3955d6bf5013b040ed492999652bb2acc022cf8f3a72c8a9f9f`，helper 为 `75531f0c9c94c40e883b39020a72301392f462aca5ece9d2a12fba14616579e5`，均与原始 release 二进制一致。
3. PE 导入、隔离凭据目录下的六组配置解析、Electron 33.4.11 / ABI 130、SQLite 3.49.2、node-pty、koffi 和 TRTC 模块加载通过。未验证线上音视频、真实跨设备 IM 或付费模型。
4. 亲看两份登录页，账号为空、登录按钮禁用。宿主通过默认 IPC 以空参数列表启动包内终端，显示三项登录入口。Ctrl+C 保持复制保护，使用显式终端关闭命令回收。两次 Browser.close 都记录了 CDP 连接关闭，宿主 PID 36124、42440 均退出 0，无强杀或遗留进程。
5. Rust 客户端测试程序来自本次同步的开发构建，已核对合并候选差异和测试二进制摘要。它与独立 Node 客户端均调用实际发布包中的 Code Mode helper。双会话验证得到 42、undefined、关闭第一会话后再得到 42。关闭连接并结束标准输入后自然退出。另用本机模拟模型验证命令退出码 0 和 7 的生命周期及结果回传。

## Windows 文件

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| MultiAICode-2.2.11-x64.exe | 263683672 | `3fe829ef521bac463c9b443466a3d2e631a5adfbaed56644fde10eb4aa544310` |
| MultiAICode-2.2.11-x64.exe.blockmap | 271241 | `0f15916b3959d2537d6f86e7ecaabd470ebe187098f3034bf1e194d645559854` |
| MultiAICode-2.2.11-x64.zip | 355578058 | `7967700e9b9b4b3e288cfc8b019797c1fc4c68b774770f6fb3a8d09400683588` |
| latest.yml | 350 | `f5276db9a186cce88579e6c972b880ab122e0a70aa85eadf9e373d2e251744a9` |
| MultiAICode-2.2.11-win32-x64-verification.json | 2881974 | `4e7b4c9c21f954a8eef9394b584f1a90d69790d0b98bd75c6d452d9b19bf06a9` |
| MultiAICode-2.2.11-win32-x64-SHA256SUMS.txt | 478 | `dbca99a357353401ab3865f26cce47e30e4ceec0f338b9b11fff61234d9a80e6` |

## 两端互核

Windows 从草稿按资产 ID 实取 Mac 五项。DMG 的 ID 为 `914336916`，大小为 298,985,643 字节，SHA-256 为 `bd9b0f393ea3fde827975e6a7971ad7a930cde890ae867c7be26c0c6202d494c`。Windows 六项均直接上传到草稿 `490740229`。完整分页确认共 11 个已上传对象，未留下分段或未完成对象。另下载两份 SHA256SUMS 和两份更新配置，Windows 清单覆盖另五项，Mac 清单覆盖另四项，配置里的大小和 SHA-512 与 EXE、DMG 一致。

Mac 端首轮下载 Windows 两个大文件中断，第二轮完整下载后核验通过。Windows 端核对了 Mac 端发送的六项下载记录，ID、大小、SHA-256 全部一致。Windows 端额外回读自己的文件时，大文件触发了小文件下载器的 120 秒超时。保留已下载的 EXE 247,427,272 字节和 ZIP 326,335,528 字节，随后从公开下载地址请求剩余范围，严格校验 HTTP 206、Content-Range 和长度。只拼接远端字节，补齐后六份 SHA-256 及安装器 SHA-512 全数匹配。

## 公开复核

[2.2.11](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261221) 于北京时间 14:38:34 正式发布。Windows 首次直连 API 报 URLError，改用本机已有的无凭据环回代理，未携带 GitHub 令牌或 Cookie。14:40:34 完成匿名检查，17 次请求均为 HTTP 200。Latest 指向 490740229，正式标签解析到冻结父提交，Codex gitlink 模式 160000 且为上述子提交。完整分页的 11 项 ID、大小、状态及摘要、公开下载的两份清单和两份更新配置均与草稿核验结果一致。另复查了 2.2.10 的 11 项资产，身份不变。

参见[联合发布记录](multi-ai-code-2211-release-20261221.md)和[发布说明](../releases/electron-20261221.md)。
