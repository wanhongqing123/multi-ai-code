# MaiStudio 3.0 · 复现与验收

MaiStudio 与 Multi-AI Code 是独立维护的桌面产品，暂时共用本仓库，后续计划拆分。当前分别在 `maistudio/main` 和 `multiaicode/main` 分支维护。配套登录服务和 iPhone 客户端位于 MaiChat 仓库。

1. 首次启动，显示本机名称和 MaiChat 登录入口。模拟扫码、拒绝、超时、重新申请和确认。相同主账号下的两台 Mac 必须有不同的安装身份。不得占用 MaiChat 的 mac 登录槽。
2. 在同一个项目创建两个有独立名称的会话，分别输入任务，切换会话，让后发的先完成。输出、审批、提问和文件变更各归原会话。重启仍能找到各自的历史。
3. 从手机 A 给设备 B 的指定会话发消息，连发、重投并切换前台。每条输入只提交一次，接收与执行完成可区分。目标不存在、身份失效或越权时不得转交当前项目或前台会话。
4. 同主账号 B 内的会话可以直接协作，B 到另一设备 C 也能按会话投递。普通好友关系不授予审批权限。旧 IM 消息不触发新控制行为。
5. 用自编译的官方 Codex 和本机回环模型验证，不复用 MaiChat 的 C++，不改现装应用或用户数据。对接服务未上线前，明确区分离线能力与已连接状态。

## MaiChat 扫码登录

核对 MaiChat services/auth/service.js 和 session-sync-service.js 后，Studio 采用专用接口。旧 desktop/claim 根据 mac 或 windows 替换登录，不能仅靠多传 app_id 来隔离。Studio 不调用旧接口，不占用旧同步服务的设备槽，不启用好友读取会话历史的旧路径。

每次安装生成一个随机 device_id，持久化在独立应用数据目录。服务端应按主账号、maistudio、device_id 创建或复用一个稳定的设备消息身份。设备授权以 MaiChat 主账号扫码确认和有效设备名录为准。领取授权时不添加腾讯好友，也不依赖腾讯好友配额。新建会话只分配 UUID。显示名、用户名、项目路径都不能用作会话地址。

开发版未配置服务源时提供本地开发入口。打包版只允许扫码。验证码、设备名在扫码后才显示。桌面端采用以下 JSON POST，仅在回环地址允许 HTTP。打包版默认网关基址为 https://ichat.life/api。

| 路由 | 输入与响应 |
| --- | --- |
| /v1/auth/studio/request | app_id 固定 maistudio，device_id、device_name、platform、code_challenge。仅 MaiIM 线路添加 maiim_version=1、maiim_required=true。返回 request_id、qr_png_base64、六位字符串 display_code、expires_in 秒，最长 120 秒 |
| /v1/auth/studio/claim | app_id、device_id、request_id、verifier。202 的 status 为 pending 或 scanned，denied 表示拒绝，410 表示过期。批准后返回下方 200 数据 |
| /v1/auth/studio/cancel | 与 claim 同一组字段。切换本地模式、重试或退出时取消旧请求，迟到的授权须失效 |

verifier 是 32 个随机字节的无填充 Base64URL 编码。code_challenge 是对原始字节求 SHA-256 后的无填充 Base64URL。服务端核实手机账号与登录请求，核对同一应用、设备、挑战、授权状态与有效期并一次性消费。服务端生成的二维码只包含 `maichat://auth/studio?request_id=<UUID>`，不携带凭据或核对码。

手机端的请求由当前 MaiChat 账号授权。扫描后 GET `/v1/auth/studio/request/:id`，
核对设备名、平台和六位核对码，再以 `request_id` 和字符串 `display_code` 调用
POST `/v1/auth/studio/approve` 或 `/v1/auth/studio/deny`。桌面领取完成后，
支持 MaiIM 的客户端通过 POST `/v1/auth/studio/maiim/roster` 取得授权设备和通道。旧接口只列旧版设备。
桌面登录和 Codex 账号就绪后会发出 changed 提示，手机再请求该设备的会话列表。
选择设备和会话后发送文本，执行结果回到相同设备和会话。

账号服务通过 `MAICHAT_STUDIO_ENABLED=1` 启用 Studio 路由。选择 MaiIM 时桌面要求服务返回
`maiim_version=1` 后才展示二维码。旧手机未确认 MaiIM 能力时，服务通过 409
`studio_maiim_required` 拒绝授权。桌面提示更新，拒绝提交到其他通道。

## 工作站通道

`electron/studio/workstation.ts` 定义工作站公共接口。主进程启动时读取一次
`MAISTUDIO_IM_TRANSPORT`，默认 `maiim`，另可选 `tencent`。修改后需完全退出并重启。
非法值会阻止启动。扫码申请与 `workstationFactory.ts` 使用同一选择，拒绝不匹配的凭据。
`Studio` 和 `Mailbox` 只收到主账号、安装身份及公开名录，密钥留在授权和适配器内。

- `subscribe` 订阅在线状态、资料、设备目录和单项消息，退出时调用 `close` 释放当前订阅。
- `send` 传输原有的目录、输入、回执、进度和结果帧。具备目标授权代次时可用 `sendText` 定向发送。
- `sendFile` 返回发送结果。收到附件后先校验发件人、目标与重复 ID，再用 `load` 读取原件。
- `receive` 成功表示本地处理完成。MaiIM 对成功项逐项确认，暂时失败项在支持时单独延期。
  腾讯 C2C 没有相同的延期接口，沿用业务帧回执。任一线路超时都不切换提供方。
- 持久队列保留首次发送的线路和授权代次，重启时拒绝跨线路重放。设备重新授权后需重新获取会话列表。

腾讯线路申请时省略两个 MaiIM 字段，即使手机批准时声明支持 MaiIM，也只接受旧格式的
`sdkAppId` 和 `sig`。主进程按需加载 Lite Chat。只接受发给当前设备的已授权 C2C 消息，
附件元数据与原生文件名、长度必须一致。腾讯名录来自本次授权快照，重新扫码会更新名录，
并分配新的本地代次，避免上一轮的待发任务跨授权重投。两条线路均不转发跨账号工作站请求。

## MaiIM C++ SDK

MaiChat 仓库的 `MaiChat/MaiIM/MaiIM.cpp` 和 `MaiIM.h` 提供 MaiIM 线路共用的 SDK 实现。
Qt 调用 `MaiIM::Client`，Electron 通过 `native/maiim/bridge.cc` 绑定同一实现的 C ABI。
MaiChat 生成含原生会话的独立 SDK。构建时仅链接清单声明且已按平台核对的系统库。
`maiimNative.ts` 仍通过工作站状态机校验授权、路由和帧，`maiimSession.ts` 用
`maiimSessionSend` 提交 `{op:"studio.send",id,body}` 等请求。原生线程复制回调字节，
经 Node-API 线程安全函数通知主进程。关闭时先停接新请求，再在工作线程停止并销毁连接。

连接目标固定为 `wss://ichat.life/api/v1/session-sync/ws`。SDK 直连优先 QUIC，
受阻时尝试 TCP/TLS 或 WSS。按 Electron 系统代理解析结果选择 HTTP CONNECT 代理，
代理不受支持或不可用时不绕过代理直连。主进程提供受信 CA，SDK 校验证书及主机名。
仅本机回环登录可搭配 localhost 模拟会话和临时 CA，或运行旧 HTTP 测试服务。

发出请求后按 ID 关联 `{type:"response",id,status,body}`，成功排队不等于服务端接受。
断开或超时会释放挂起的请求，未确认的出站任务仍用原 frame.id 交由持久发件箱重投。
每次重连先拉取收件和授权目录，`studio.changed` 在拉取中到达时保留一次后续唤醒。
`roster:true` 强制刷新名录。后台只为失败、延后和未确认的投递安排补拉。

| TypeScript 入口 | 共享 SDK 行为 |
| --- | --- |
| `createTextMessage` | 同账号电脑协作使用 SDK 1.1 的 sessionRoute，保留源会话、目标安装、目标会话、授权代次及原请求 ID |
| `createCustomMessage`、`createFileMessage` | 创建已校验的会话帧，文件只传描述信息 |
| `sendMessage` | Promise 返回投递号。对端接收和任务完成通过独立的 receipt、result 或 error 通知 |
| `on`、`off` | 按 messageReceived 事件注册和移除监听。每次通知的 data 数组只含一项，监听方提交完成后独立确认该项 |
| `downloadFile` | 必须对应已投递的文件。SDK 校验下载步骤，宿主限制域名和原件字节数 |
| `destroy` | 取消网络操作并释放原生实例，旧授权的回调不得作用于新账号 |

对齐范围是 Studio 所需的接口和语义，不承诺其他聊天功能或二进制兼容。
消息列表、输入框、草稿和附件预览沿用现有实现。

| 调用方需要的行为 | MaiIM 接入时的约束 |
| --- | --- |
| 登录和设备列表 | 复用扫码授权，给每个安装单独签发仅限 Studio 的短期凭据。同账号可同时登录多台同平台电脑，不占用 MaiChat 桌面登录槽 |
| 选择会话 | 按主账号、安装 ID、会话 ID 定位。电脑名只用于展示。目录变化或重连后刷新有效设备，退出一台不影响其他设备 |
| 创建并发送消息 | 发送前生成稳定请求 ID，区分服务接收、目标电脑已入队和执行结果。网络中断后持久队列使用原帧 ID 重试，服务和收件设备分别去重 |
| 接收和更新 | 从已认证连接核对归属、发件设备、目标会话和有效期。按请求 ID 合并进度和结果，保留历史和未读归属 |
| 图片与文件 | 复用原件和预览界面。由所选通道完成上传、授权下载和原件校验。上传失败时提示用户 |

桌面 request 与手机 approve 同时携带 `maiim_version: 1` 时，claim 返回
`im.transport = "maiim"`，包含 token、self、human、peers、expires 和可选的资料字段。
Studio 只向工作站通道提供独立短令牌。保持登录的刷新凭据不会进入会话。
明确的 401 或短令牌到期走原有续期流程，成功后重建通道。单纯握手失败或断开不清除登录。
旧客户端由服务端单独兼容。未确认送达的输入禁止跨通道重投。

| 会话操作（前缀 `studio.`） | 行为 |
| --- | --- |
| roster | 登录、重连、收到名录变化或陌生设备消息时刷新；正常拉取时也检查 30 秒缓存期限 |
| send | 传原 frame 对象，返回投递号。此时尚未收到目标电脑的 receipt |
| poll、ack、defer | 每页至多 32 条。按真实发件人和目标会话校验，逐项提交并确认。空闲不轮询，传输断开由 SDK 重连，拉取失败退避上限 30 秒 |
| detail-reply | 收件声明 detail_version=1，校验请求与原授权、会话及任务的归属后独立回复 |
| upload、download | 元数据为 kind、name、size。凭 file_id 获取短期地址，原件在客户端与 OSS 之间直传，不转交登录凭据。最大 20 MiB |

收到一页后，各投递独立结算。同会话输入沿用 Mailbox 的附件加载顺序。某一项下载或写入失败时，
该项不发 ACK，也不生成终态错误。名录声明 `delivery_version >= 2` 时交给 SDK 暂缓 3000 毫秒，
旧服务沿用未确认重投。ACK 请求本身失败也不改发 defer。桌面按 more 继续拉取，
after 和 next_cursor 仅由 SDK 管理，重新扫码建立新实例时传入新的 grant_id、grants。

带授权代次的跨机文本由共享 SDK 生成输入帧。待发队列保留发送与目标授权标识，换授权后旧输入不得改投。
同一附件已经受理但响应丢失时，以原消息 ID、原帧和附件描述重试，SDK 在 upload 阶段取回原收据，
无需再次 PUT。该行为不覆盖尚未受理的文件和用户重新选择文件创建的新消息。

收发复用已有 Mailbox、会话历史、草稿及模型工具。附件的输入帧带 attachment 和 file_id，
电脑分享使用 attachment 帧。服务端只存路由、帧和对象引用。进度尽力发送，不回放历史进度。
此版本使用 Studio 专用投递接口，未将安装注册成普通 MaiChat 桌面登录。
使用 MaiIM 时无需初始化腾讯 IM SDK。

## 腾讯 IM 业务消息协议的三端维护约定

本约定仅适用于三端通过腾讯 IM 收发的自定义业务消息协议，包括 `cloudCustomData` 中的业务元数据、C2C 自定义消息内容和会话路由规则。腾讯 IM SDK 和底层传输协议由腾讯维护。

该业务协议可以不向后兼容，无需支持新旧协议混用。每次变更都必须同步修改 MaiChat、Multi-AI Code 和 MaiStudio 三端代码，按同一版协议使用同一组消息样例联调，并记录各端版本。仓库拆分后仍遵循这一约定。

历史兼容范围包括已发布的旧版 Studio。新版 MaiStudio 指定腾讯线路时沿用相同的消息格式。Multi-AI Code 2.x 普通文本使用腾讯 C2C 和 `multi-ai-code` v2 元数据，按项目选择活跃会话。MaiChat iOS 另行分流下述 `maistudio.session` v1 自定义消息。旧客户端共用[腾讯 IM 附件约定](tencent-im-attachments.md)。2.x 处理普通附件，跳过带 Studio 会话地址的消息。

三端联调时至少验证以下场景。

- MaiChat 按本次协议分别向 Multi-AI Code 和 MaiStudio 发送任务，只有目标产品执行，回复回到对应会话。
- 同一项目打开 A、B 两个会话，B 处于活跃状态。手机定向发给 A 后切换会话，只有 A 执行，进度与结果仍归属 A。
- 协议版本不受支持、目标会话不存在或已失效时，拒绝定向任务，不得转成普通文本或回退到活跃会话。

## 设备好友与会话消息 v1

MaiIM 直接传递 JSON 帧。普通文本、群消息、旧命名空间、未知版本、目标设备不符和未授权来源均不可执行。服务端或 SDK 核实的真实发送者必须等于授权中的 human 或对应设备 IM 身份。接收方不接受自报的上级身份。各设备内部负责确认本机发起会话。

```json
{
  "ns": "maistudio.session", "v": 1,
  "id": "request-123", "kind": "input",
  "from": { "device": "owner", "session": "inbox" },
  "to": { "device": "studio-b", "session": "session-1" },
  "text": "检查当前任务"
}
```

| kind | 用途 |
| --- | --- |
| list | 展开设备好友时发往该设备的 catalog。手机来自 owner/inbox，设备来自自身的 catalog |
| session、end | 逐条返回会话，from.session 为会话 ID，text 为显示名。end 来自 catalog。replyTo 对应 list.id |
| changed | 新建或改名后通知在线设备与主账号重新请求列表。离线时重新展开刷新 |
| input | 任务文本。另一设备用自身设备 ID 和真实来源会话代替 owner/inbox |
| receipt | 目标已接收，尚未证明模型执行完毕 |
| progress | 仅回给原手机任务，text 为状态 JSON，state 为 running、item、approval 或 question。item 只含类型、状态和标识，不含原始工具输出 |
| result、error | 最终回复或失败。反转输入地址并带 replyTo。原会话收件箱展示结果，禁止自动引发下一轮互发 |

正文非空、最多 8000 UTF-8 字节，整帧最多 10000 字节。超长结果只通知在原会话查看。ID 使用 1 到 96 字符的字母数字或 _ : @ . - 组合，保留 owner/inbox、catalog，避免对象原型名。回复和进度携带原始请求 ID。进度尽力传送，桌面以启动响应和启动通知中较早到达者发送一次 running，接收端不得让迟到的进度覆盖终态。手机按设备和会话二元组分聊天记录与未读，不能按好友 ID 单独归并。

源设备、源会话、消息 ID 三元组用于去重。重发同一输入只能重用原 ID 与正文。已接收的任务与最近回执在本机保存，崩溃时未确认执行结果的任务标为中断，不自动重放。MaiIM 在授权有效期内支持拉取未确认的消息，接收确认与模型执行完成分别记录。腾讯路径通过在线自定义消息收发，关闭普通聊天未读、摘要和离线推送，不保证离线历史补拉。目录结果按请求 ID 合并，尚无分页和分片。

## 本机执行

一个登录工作区使用一个本机 Codex App Server，由 TypeScript 通过 stdio JSON-RPC 管理。会话首条输入触发 thread/start，后续重开按持久化 threadId 执行 thread/resume。不同会话可以并行。空闲时 turn/start，本机用户可通过 turn/steer 追加本机轮次。IM 输入逐条排队，按各自的请求 ID 回传。命令、文件变更与问题在本机操作，远端仅收到状态，暂不支持远端批准或完整工具转发。

普通入口使用 Studio.handle 和 Mailbox。模型入口 studio_session_list、studio_session_send 和 studio_session_inbox 共用同一套身份和队列。来自其他会话的协作任务不能自行再次转发。本地文件权限、模型账号和设备授权各自独立，工作目录相同的会话仍可能修改同一文件。

## 源码与运行边界

固定官方 0.179.0 的 def35dcf1e9d26e96d542cbe87d9db15d088cb6b。独立工作区只将 Cargo.lock 的 181 处本地包 0.0.0 占位更新到 Cargo.toml 的版本，校验前后整份锁文件摘要，cargo build --locked。Rust 源码及 2.x 子模块保持原样。Windows 构建清单包含官方沙箱辅助程序。登录页使用 MaiChat 配套应用图标 PNG 标识扫码来源，无跨仓库代码依赖。

2026-12-23 在 macOS arm64 通过 Electron 33.4.11、Rust 1.99.1 开发内核验证。首次 V8 下载摘要不符而终止，重新校验本机缓存的 archive 和 binding 后使用。编译保留 include_internal 未使用及 compact unwind 链接警告。实窗脚本隔离登录、工作目录和模型，验证同目录 A/B 交错完成、协作回传、重启后原生上下文及真实工具回调。首轮精确文本定位未计发送者名称，已限定到协作消息。拆分登录页时误删状态组件，已恢复并重新验证。无真实扫码、生产 IM、真实模型、Windows 或安装包验收。当前不读取旧版账号和会话，未迁移其他 2.x 工具。

## 输入栏与每周额度

- 左下账号区圆环显示 Codex 主额度的每周剩余比例。点击查看重置时间和刷新。启动与账号切换时读 account/rateLimits/read，订阅 account/rateLimits/updated，每五分钟补读。沿用固定内核的周期容差，在 primary 和 secondary 中查找 10080 分钟附近的窗口。无数据或已过期时不显示百分比，不推断账号是否获准请求。
- 输入栏中的圆环仅表示当前 Thread 的上下文使用比例。模型和推理档位由 model/list 提供。长对话左侧刻度按用户输入定位，悬停预览，点击跳转。
- 本机用户可在会话空闲时切换审批方式。默认请求批准，帮我批准使用内核 auto_review。完全访问权限需本机原生对话框确认，选择只在当前进程内按会话保存。每次 turn/start 显式传审批策略、审核方和沙箱策略。来自 IM 或其他会话的任务一律请求批准和工作区写入，不复用上个本机任务的访问级别。
- 本次在 macOS arm64 上使用隔离回环验证，未使用真实账号额度。一次复测中 OK_D 正确落到 B 的历史，自动化窗口停留在 A 导致选择器超时。隔离该测试窗口的外部鼠标输入后，原断言与超时不变，重启和工具回传复测通过。未确定初次切换原因。

## 账号与添加菜单

- 侧栏使用设备授权绑定的主账号 IM 身份查询昵称和头像。昵称、HTTPS 头像 URL 仅用于界面显示，不参与账号隔离与路由。无头像或加载失败时显示首字。
- 普通消息不显示本地“排队中”和“提交中”。后台仍按原顺序处理，异常和未确认继续提示。其他会话的消息保留发送方。
- 加号与 ⌘U / Ctrl+U 打开多选器。输入框支持拖放文件、文件夹和粘贴图片。每条消息最多添加 12 个附件，图片和音频合计不超过 20 MiB。macOS 可交互选择窗口截屏。预览、移除和发送都作用于原会话草稿。
- PNG、JPEG、GIF、WebP 通过 Codex 的 image 输入发送。文档、其他视频和目录按本机路径引用，由 Codex 按当前权限及可用工具读取。目录不会递归上传。右侧“来源”可定位到原始消息。
- 以 `model/list` 的 `inputModalities` 为准。模型支持音频时，麦克风录制 WebM/Opus，停止后放入当前会话草稿，切换会话会取消正在进行的录音。WAV、MP3、M4A、WebM 和 Ogg 音频由主进程核对格式与大小，作为 `audio` 发给 Codex。原声会进入模型请求，无需额外的转写接口。桌面录音最多 20 分钟，长录音不会自动发送。
- 手机工作站录音复用原文件信封，`kind` 保持 `file`。原生 iOS 录音文件名为 `studio-voice-<秒数>s.m4a`，时长仅供界面显示。MaiIM 与腾讯均先核对来源、目标、重复 ID 和文件长度，才把音频送入原会话。模型能力不匹配时返回错误，临时下载失败仍按原规则延期。
- 手机发来的普通文档保存在账号目录的 inbox 下，每次用独立目录。图片作为原生图像输入。加号中的“发送文件或图片到手机”使用系统选择器。回复中的分享按钮和 studio_send_file 工具直接发送项目文件或本会话生成的图片至本人 MaiChat。无二次确认，路径无效直接报错，不回退到系统选择器。手机与桌面之间的附件按会话路由，@ 协作仍只传文字。
- 完成的 Codex 回复可显示项目内 Markdown 图片和文件链接。原生 imageGeneration 完成后仅记录本账号当前会话生成目录中的图片引用，不把生成事件当作终答。普通图片链接与内嵌图片共用大图预览。主进程核对原消息、目标和物理路径。图片在接近可见区域时按需读取，网页图片、协作回复和操作系统脚本不得借此自动加载或执行。仅查看回复不上传。发送附件时 MaiIM 请求上传授权，宿主将原件 PUT 到 OSS，成功后 SDK 用 file_id 和描述发送消息，接收端单独获取下载凭证。
- 本机及本人手机发起的直接任务在收到原生图片生成完成事件时，将本地消息和待发记录一起提交。只同步当前原生会话目录内的生成图。收到服务器回执后更新该条记录，不插入第二张图片。重连或重启沿用原消息编号，授权变化或原件丢失时标记失败，不阻塞后续回复。协作、定时任务、普通 Markdown、旧记录回放不触发自动上传。
- 手机发起的图片携带原请求 replyTo，确认收件后仍可凭历史记录重新申请下载。电脑发起的图片按独立 attachment 投递。MaiChat 2dad964d5 起在投递时保存七天历史，独立图片的 turnId 和 itemId 都使用原图片消息编号。旧服务仅保留短期投递。desktop- 分组只接受文字，不得把本地路径、签名 URL 或文件字节写进文字占位。
- 目标由当前会话调用 thread/goal/set 和 thread/goal/clear。设置并开始可能引发后续自主轮次。计划只针对下一条输入设置原生 Plan 模式。手绘草图以图片随输入发送，未发送前可移除。
- 录制技能只收集开启后本会话的本机用户消息。结束后由使用者编辑和保存到本账号的 CODEX_HOME/skills 下，不覆盖同名技能。未保存的录制标记不跨应用重启。不会采集屏幕、键鼠、远程消息或模型输出。
- 插件和技能分别查询 plugin/installed 与 skills/list。主进程按本会话目录解析所选标识，只有启用且可用的插件和启用的独立技能可选。单次输入可选一个插件或技能。

## 3.0 消息存储

每个登录方式、主账号和安装设备的组合使用独立的 `profiles/<hash>/maistudio.sqlite`。
新库从空白开始，不读取、复制、改写或删除旧 `workspace.json`、旧草图或 Codex 历史库。
当前只接受空库和版本 1。应用使用 WAL 和外键，退出登录时关闭连接。

- `sessions` 保存会话 UUID、工作目录、展示名、原生 thread ID 和会话状态。
- `messages` 按会话与消息 ID 唯一，正文单独存储。首次写入时间使用毫秒时间戳，
  内容和状态更新不改变原始顺序。用户与模型的完整正文独立于工具输出的显示长度上限。
- `attachments` 按会话和消息保存草图 PNG。独立的 `message_images` 和 `message_audio` 表按会话、消息与媒体顺序保存原始字节，历史播放按需加载。文件和目录引用保存在 `messages.meta_json` 中，移动或删除原件会影响后续读取。
- `jobs` 保存待执行和已提交任务。重启时恢复等待队列，已提交但未完成的任务标记中断。
- `mail` 记录接收去重、待回执和待发包，协议保持不变。登录凭据、审批授权和临时问答不入库。
- `schedules` 保存任务归属、定义、下次执行时间和最近运行状态。运行消息关联任务 ID 和本轮作业 ID。

### 按时间查询对话

`conversation` 视图保留用户输入、助手消息和协作记录，过滤命令输出等执行细节。
时间区间由调用方按目标时区转换为左闭右开的 UTC 毫秒范围。以下示例限定当前会话。
跨会话汇总时，同一条协作请求会出现在发件与收件会话，可用来源设备、会话和包 ID 关联。
视图只用于本机读取，不会自动分享、上传或生成时光胶囊。

```sql
SELECT session_id, project, cwd, kind, source, text, created_at_ms, attachment_mime
FROM conversation
WHERE session_id = :session AND created_at_ms >= :start AND created_at_ms < :end
ORDER BY created_at_ms, seq;
```

## 会话定时任务

右侧工作区的「定时任务」可以新建、查看、修改、暂停、恢复、立即运行或删除。
会话卡片按任务 ID 打开同一份定义。支持每天、工作日或指定周几，采用任务保存的 IANA 时区。
夏令时跳过的时刻不触发，回拨导致的重复时刻只触发一次。

桌面操作和模型工具 `studio_schedule` 共用 Studio 的调度逻辑。工具只能操作当前会话，
变更需在本机确认。协作转交任务和定时运行不能再创建定时任务。定时轮次采用工作区沙箱和按需
审批，不继承本机完全访问或手动加速设置。需要审批时等待用户处理。

应用运行且登录可用时，每 15 秒检查一次到期任务。退出应用后没有独立常驻服务。
重新连接或唤醒时，错过多次的任务只补一次。同一任务仍在排队或执行时跳过重复触发。
入队和推进下次时间在同一笔事务里完成。与会话中的其他消息按顺序执行，结果回到原会话。
