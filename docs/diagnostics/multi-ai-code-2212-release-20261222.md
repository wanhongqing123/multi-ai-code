# Multi-AI Code 2.2.12 时光胶囊与联合发版记录

2026-12-22，北京时间。功能提交 `d1636e3472a2d1e2622aa1ca563cb905287d075e`，发布提交 `bcc9f46b52604a97783d9c7f6a5cb406a60f32fa`，
子模块 `e750fc827e3d3bcb633091d2bf3ce2af5c9bbb10`。本次使用 2.2.11 已验收的同一版 Codex `0.179.0+multi-ai.def35dcf1e` 与 Code Mode helper。
两平台均核对原始构建来源 `52bcaa85bacf2949129d3078d1ee88f6c032a7ef`、manifest、
包内版本和文件摘要，未重编 Rust。原编译参数与警告见[上版记录](multi-ai-code-2211-release-20261221.md)。

## 复现和验收

1. 进入隔离账号，准备两位模拟好友。运行包内 `imcli help` 和 `imcli send-capsule <好友ID>`。
   空记录、非好友应被拒绝。交替写入两位好友共 3,001 条带序号的消息，给其中一位执行同一命令。
2. 检查接收人在发送事件中唯一且正确，Markdown 覆盖两段会话，序号 0001 至 3000，
   排除最早的 0000。查询按账号划分，收件人、界面筛选和项目参数均不缩小范围。
   系统回执在最近记录中被过滤，附件只带引用或名称。CLI 的 queued 表示宿主受理。
3. macOS 27.2 arm64 在独立检出运行 `npm run dist:mac -- --publish never`。
   只读挂载与封包目录中 536 个条目一致，合计 798,389,790 字节。两份真实应用均通过
   GUI 登录页、生产版本 IPC、默认 PTY、复制快捷键与显式回收、Code Mode 双会话、
   命令退出 0 和 7 回传测试。两次调用各自包内 imcli，通过真实宿主、隔离 SQLite 与
   模拟 IM 运行时得到单份 187,740 字节的 Markdown，和落盘内容逐字节相同。
   两次正常退出 0，无强制清理。登录页截图均已查看，镜像正常卸载。
4. Windows 端报告两副本使用 imcli.cmd、包内编译桥与内存 SQLite，得到单份 156,233 字节的
   Markdown。原 QA 脚本仍预期 2.2.11，修正为 2.2.12 后同包 14 项通过。
   ZIP 补入同次封包的 elevate.exe 后，与封包目录及安装器静态提取内容共 657 个文件、
   1,035,425,932 字节一致。安装器未执行。
5. 两平台类型与行宽检查通过。Mac IM 522 项通过、2 项跳过。Windows IM 523 项通过、
   1 项跳过，启动和打包回归 173 项通过。未发送真实聊天历史，未验证腾讯云实际送达、
   真实账号登录或付费模型。Mac 为 ad-hoc 签名，未公证，Windows 未签名。

## 传输故障与恢复

整包直传失败后切为 18 段。Mac 端经本机代理上传时多次发生 broken pipe，
第 0002 段三次传输失败导致脚本退出。第 0005 段残留 starter 921633314，
按上传日志、资产编号、创建时间、大小及空摘要核实后移除。Windows 端实取已上传的
0000、0001、0004 三段，通过 IM 收到另外 15 段，以原清单逐段核验后顺序恢复。
完整 DMG 大小 299,021,583 字节，SHA-256 和 SHA-512 均与原件相同，未重新打包。

Windows 上传完整对象 921736936 后，Mac 逐一核对并清理草稿中的三个临时分段。
首次删除请求收到 EOF，重新分页确认该对象已移除，随后仅删除另两个匹配的对象。
Mac 从 GitHub 实取 Windows 六项，ZIP 在 302,102,297 字节处断流，使用精确 HTTP 206
续取至 355,580,252 字节。逐项核对实际长度、SHA-256 及 EXE 的 SHA-512，远端验证报告
与 Windows 发送的原始报告一致。Mac 更新配置由完整 DMG 生成并复核。

## 公开验证

Windows 端从 GitHub 独立下载完整 DMG 后验证原始字节的 SHA-256、SHA-512 和大小，
再对正式 11 项进行两轮分页核对。双方已核实两份校验清单和实际更新配置。
[2.2.12 正式版](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261222)
于北京时间 21:28:52 发布为 Latest，Release ID 为 492819951。
Mac 端无凭据回读页面 HTTP 200，确认公开标签、子模块、全部资产编号和摘要，
并下载两个平台的 SHA256SUMS 与更新配置复核。上版 490740229 的 11 项资产身份未变。

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `MultiAICode-2.2.12-arm64-SHA256SUMS.txt` | 389 | `f187347692af276a2bbf52d5b63002c749482d288fa1bce9b2ba35c7aea22771` |
| `MultiAICode-2.2.12-arm64-verification.json` | 178184 | `0dbea42eb43b6ea00d93a3b01b9c4b1e9c5c562ecadfbc310ba727de684f4c2f` |
| `MultiAICode-2.2.12-arm64.dmg` | 299021583 | `31baea5aaff7b4e9add12c7e037cd3502aa04d9a155403895cc32093c002b107` |
| `MultiAICode-2.2.12-arm64.dmg.blockmap` | 313636 | `f234ce48d437c2c7cca209f552fe8eacae04578ece36752d394ec4731d6f464a` |
| `MultiAICode-2.2.12-win32-x64-SHA256SUMS.txt` | 478 | `0a66caa844a84d20834fed170db62dccf300bb4b90386f20df46a0146c6ec540` |
| `MultiAICode-2.2.12-win32-x64-verification.json` | 2885793 | `4b358b3ff92c19de73552d4d066cf405e5d8a6e50d0285a388d6f91fde543bfb` |
| `MultiAICode-2.2.12-x64.exe` | 263686681 | `50ac7c374f5218cd1829dfc0451dfa50552cfecc03f72cf53858d25e33c05cee` |
| `MultiAICode-2.2.12-x64.exe.blockmap` | 271717 | `bb625d954e3d3d3eb5051a177892e29c94abd31aa18e4c4bb2a413c7ebb89198` |
| `MultiAICode-2.2.12-x64.zip` | 355580252 | `991abe6b4ad3302781e75a8de0be57293c963f9991c43f536032a7d78c7114c4` |
| `latest-mac.yml` | 354 | `5527da7a9628a37db8e79fcbd034ada2f2c32422af07e7c938d123e56bdc40fc` |
| `latest.yml` | 350 | `156dec0248472e694897e483b3498f4c14c728c5e9476e74eb5fa37b2e8ec956` |
