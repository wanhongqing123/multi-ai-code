# MaiStudio 多助手会话

工作台管理 Codex 和 Antigravity 的独立连接。新建会话入口在侧栏，收起侧栏后工作台顶部显示加号。

macOS 优先使用已有的 MaiStudio 专用安装包。没有专用包时，检查 Homebrew 和用户目录下的 agy，
解析到实际程序并核验 Google 签名。只复用 CLI，登录状态和配置仍按 MaiChat 账号隔离。
检测到 CLI 后显示「连接」，只有用户选择「安装并连接」才允许下载。单独安装桌面编辑器不代表已安装 CLI。

## 会话归属

- 业务会话 ID 是 MaiChat、协作、定时任务和本地队列共用的地址。助手归属只由主进程在创建时写入。
- `Thread.agent` 缺失的历史记录归 Codex。关闭、重连或更换默认助手不会修改归属。
  分支继承原助手。已有明确归属的会话在该助手离线时不能借用其他运行时。
- 原生 ID 在各助手内部唯一。Codex 沿用 SQLite 的 `codex_thread_id` 列，
  其他助手的原生 ID 随会话元数据保存，该列留空。外部 IM 协议保持不变。

## 运行时接入

1. 在主进程完成用户授权后，通过 `Studio.attachAgent` 注册一个 `AgentRuntime`。
   参见 `electron/studio/agent.ts` 和 `codexAgent.ts`。运行时提供创建与恢复会话、开始一轮、
   中断和关闭。可选操作按实际支持情况提供。缺少同轮追加能力时，输入排入原会话下一轮。
2. 把原生通知转换成 `Studio.receive` 当前消费的事件，通过注册返回的回调投递。
   当前事件名称、条目和审批载荷沿用 Codex 的结构。新协议需要转换事件、工具调用和回执。
   回调绑定本次连接，不接受消息指定的助手身份。会话使用助手 ID 与原生会话 ID 联合定位。
3. 运行时断线后调用 `Studio.disconnect(reason, id)`。注册方管理登录和进程生命周期。
   短暂复核授权通过后调用 `resumePending(id)`。断线期间的过期回调不能覆盖新连接的模型目录。
4. 模型与能力通过 `Snapshot.agents` 送至界面。只有已连接的助手可用于新会话。
   调用方应同时更新工作站可用状态、窗口和授权入口。Codex 专属技能与图片目录不会给其他助手使用。

## 验证

在安装好 Electron 原生依赖的 Windows 开发目录执行
`node scripts/test-studio-suite.cjs tests/electron/studio tests/src/studio`。

`tests/electron/studio/agents.test.ts` 使用模拟运行时复用同一组原生 ID，验证审批、断线、重连、
分支、模型目录、数据库恢复、手机输入去重和同会话定时任务。接入新的实际运行时后，
仍需单独验证其授权、权限确认、文件变更与任务终态。
