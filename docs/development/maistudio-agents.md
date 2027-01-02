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

## 会话设置与分支

Codex 使用连接级模型目录和本机审批策略。Antigravity 在新建、加载或派生会话时读取
ACP `configOptions`。空会话第一次打开权限或模型菜单时才创建原生会话，自动恢复不会创建。
菜单共享模型选择、强度滑杆和上下文环。选项由当前会话决定，不保存在全局目录。

- 模型和推理强度对应 `model`、`thought_level`。每次切换都使用
  `session/set_config_option` 的完整回执替换菜单，模型变化时丢弃旧用量。
  `usage_update` 提供有效的 used 和 size 时显示上下文占用。
- 权限菜单按 `mode` 声明显示请求批准、允许编辑、自动批准和计划模式。
  自动批准依照助手自己的规则处理，不能获得 Codex 的完全访问授权。
  计划模式在当前会话内持续生效。重连按原生会话实际返回的选项刷新，不自动重放授权。
- 在本轮结束后可切换原生设置。修改期间收到的新任务等回执返回后再启动。
  这些用户选择只能从桌面设置，模型和协作消息不能改变会话权限。
- 仅在声明 fork 能力时允许 Antigravity 从最新完成的回复创建分支。
  ACP 的 `session/fork` 没有历史轮次参数。分支创建期间锁定原生会话末尾，
  新会话单独绑定 MCP 并确认默认审批后才添加到本地列表。

## 通信工具

`electron/studio/protocol.ts` 的 `communicationTools` 是共用目录。
新助手可使用原生工具接口，或复用 `AgentMcp`。两者都通过当前连接的
`AgentEvent` 投递 `item/tool/call`，由 `Studio.receive` 核对助手、会话和轮次，
再调用现有的 `Studio.sendMessage`、`Studio.share` 和协作收发逻辑。未改变 MaiChat 消息格式。

| 工具 | 用途 |
|---|---|
| `studio_send_message` | 给本人 MaiChat 当前会话发送文字或 Markdown，同轮相同正文去重 |
| `studio_send_file` | 向本人发送项目文件或图片，Codex 还可引用本会话生成的图片 |
| `studio_session_list` | 列出同账号可联系的其他会话 |
| `studio_session_send` | 给指定会话分配任务，排队回执仅代表受理 |
| `studio_session_inbox` | 读取本会话的协作记录 |

Codex 新线程沿用原生动态工具。Antigravity 报告支持 HTTP MCP 时，在
`session/new`、`session/load` 和 `session/fork` 中注入本机服务。每个运行时仅监听 127.0.0.1 的随机端口，
每个会话使用独立的请求头，服务地址和请求头由宿主在内存中管理。
历史回放和空闲期可发现工具，只有活动任务能执行。中断、完成时解除当前轮次绑定，
退出时关闭监听。未声明 HTTP 能力的旧运行时保留原有聊天路径。

协作任务不能自行再转发。定时任务可给本人发送文字，不能自动转发文件或再发起协作。
调度和分支由各助手原有能力决定。

## 运行中追加

Codex 使用 `turn/steer`。Antigravity CLI 从 1.5.0 起支持向运行中的同一会话再次发送
`session/prompt`（见 `agy changelog`）。按初始化返回的版本启用，旧版或版本未知时继续排队。
先写入首条请求再通知 Studio 开始，保证启动期间收到的追加不会抢在首条请求之前。

本人桌面和 MaiChat 的追加不受其他独立排队任务阻塞。协作方只能追加同一来源发起的当前任务。
待审批、停止中或需要单独规划的输入保留在队列。追加沿用原任务的权限。
ACP 可延迟返回追加结果，编辑框在本地提交后即释放。每条回执按请求 ID 处理，
所有请求结束后才结算一次任务，追加未确认时不自动重发。

## 验证

在安装好 Electron 原生依赖的 Windows 开发目录执行
`node scripts/test-studio-suite.cjs tests/electron/studio tests/src/studio`。

`tests/electron/studio/agents.test.ts` 使用模拟运行时复用同一组原生 ID，验证审批、断线、重连、
分支、模型目录、数据库恢复、手机输入去重和同会话定时任务。接入新的实际运行时后，
仍需单独验证其授权、权限确认、文件变更与任务终态。
