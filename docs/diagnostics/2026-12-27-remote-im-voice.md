# IM 语音到达桌面后没有进入 Codex

2026-12-27 北京时间 02:04–02:40，macOS arm64。Multi-AI Code 2.2.15 基线
`04e90ac85`，修复 `018b30f57`。只在独立工作目录验证，未替换现装应用。

## 操作和现场证据

1. 启动 Codex 会话，通过已授权的测试联系人投递腾讯 C2C 语音。预期模型请求中包含一段
   `input_audio`，原任务 ID 和回复 ID 保持一致，重复投递不重复执行。
2. 旧版 `remote-im:deliver-incoming-audio` 创建路由时没有注入转写服务。
   在相同配置调用 `handleIncomingAudio` 直接返回“桌面端已不再内置语音转文字”。
   旧测试注入的转写替身掩盖了这一点。移除内置转写的记录见 `9d8a3c95d`。
3. 检查固定子模块 `c3b49532a4`，TUI 的 IM 入口仅提取图片，模型层已支持 LocalAudio。
   单独增加桌面附件类型仍会丢弃语音。修复通过控制连接的 audioInput 能力位拒绝旧内核的静默降级。
4. 第一次冷启动联调发现另一条路径。thread/start 尚未完成时，日志记录
   `cannot submit user message before session is configured; queueing`，Plain 队列重建输入时只留下文字。
   含录音的启动请求现在走 Literal 队列，保留准备好的音频。复测同一排队分支收到完整的音频请求。

## 验收

- 在 `main` 上使用 `CODEX_BUILD_PROFILE=dev npm run build:aicli`，随后 `npm run build`。
  只在临时 Git 副本应用主仓补丁。内核源码树 `910c9fa54c2c85dbca93fc2b8b1274794d5c766d`，
  `bin/aicli/codex/darwin-arm64/codex` 为 `0.179.0+multi-ai.def35dcf1e`，
  SHA-256 为 `e9a7f4778b05ecb6a7ce60e806d3dfa5e9460b779e61294ebc577c9fd7ce67d7`。
- 通过 Electron 的 Node 运行时和 node-pty 启动真实交互式 Codex，使用隔离 HOME、回环
  Responses 服务与合成静音。模拟好友和下载，使用实际路由、缓存、结构化控制连接和 TUI。
  GPT-6.3 Astra 配置下 M4A 960 字节逐字节一致。Android 同格式的 AAC-LC ADTS
  更换容器后为 729 字节，解码前后 PCM 摘要一致。两种情况各投递两次、仅执行一次，
  回复的任务 ID 和回复 ID 均匹配。GPT-6.2 Sol 缺少音频声明，收到明确拒绝，无模型调用。
- 类型检查、120 字符行宽和构建通过。系统 Node 与 Electron 的 SQLite ABI 不同，
  直接运行系统 Node 测试出现 7 项加载失败。使用 Electron ABI 130 重跑全仓 Vitest，
  128 个测试文件、1,178 项通过，4 项跳过。
- 未验证真实腾讯投递、真实手机录音、远端模型理解、Windows 或 Claude。AMR、SILK 未加入支持。
  当前在本地构建中生效，发布时必须一起打包新的宿主和内核。
