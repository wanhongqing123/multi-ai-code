# MaiStudio 3.0 · 复现与验收

MaiStudio 与 Multi-AI Code 是独立维护的桌面产品，暂时共用本仓库，后续计划拆分。当前分别在 `refactor/3.0` 和 `main` 分支维护。配套登录服务和 iPhone 客户端位于 MaiChat 仓库。

1. 首次启动，显示本机名称和 MaiChat 登录入口。模拟扫码、拒绝、超时、重新申请和确认。相同主账号下的两台 Mac 必须有不同的安装身份。不得占用 MaiChat 的 mac 登录槽。
2. 在同一个项目创建两个有独立名称的会话，分别输入任务，切换会话，让后发的先完成。输出、审批、提问和文件变更各归原会话。重启仍能找到各自的历史。
3. 从手机 A 给设备 B 的指定会话发消息，连发、重投并切换前台。每条输入只提交一次，接收与执行完成可区分。目标不存在、身份失效或越权时不得转交当前项目或前台会话。
4. 同主账号 B 内的会话可以直接协作，B 到另一设备 C 也能按会话投递。普通好友关系不授予审批权限。旧 IM 消息不触发新控制行为。
5. 用自编译的官方 Codex 和本机回环模型验证，不复用 MaiChat 的 C++，不改现装应用或用户数据。对接服务未上线前，明确区分离线能力与已连接状态。

## MaiChat 扫码登录

核对 MaiChat services/auth/service.js 和 session-sync-service.js 后，Studio 采用专用接口。旧 desktop/claim 根据 mac 或 windows 替换登录，不能仅靠多传 app_id 来隔离。Studio 不调用旧接口，不占用旧同步服务的设备槽，不启用好友读取会话历史的旧路径。

每次安装生成一个随机 device_id，持久化在独立应用数据目录。服务端应按主账号、maistudio、device_id 幂等创建或复用托管 IM 账号，让它与主账号及同主账号的其他 Studio 设备互为好友。新建会话只分配 UUID。显示名、用户名、项目路径都不能用作会话地址。

开发版未配置服务源时提供本地开发入口。打包版只允许扫码。验证码、设备名在扫码后才显示。桌面端采用以下 JSON POST，仅在回环地址允许 HTTP。打包版默认网关基址为 https://ichat.life/api。

| 路由 | 输入与响应 |
| --- | --- |
| /v1/auth/studio/request | app_id 固定 maistudio，device_id、device_name、platform 和 code_challenge。返回 request_id、qr_png_base64、六位字符串 display_code、expires_in 秒，最长 120 秒 |
| /v1/auth/studio/claim | app_id、device_id、request_id、verifier。202 的 status 为 pending 或 scanned，denied 表示拒绝，410 表示过期。批准后返回下方 200 数据 |
| /v1/auth/studio/cancel | 与 claim 同一组字段。切换本地模式、重试或退出时取消旧请求，迟到的授权须失效 |

verifier 是 32 个随机字节的无填充 Base64URL 编码。code_challenge 是对原始字节求 SHA-256 后的无填充 Base64URL。服务端核实手机账号与登录请求，核对同一应用、设备、挑战、授权状态与有效期并一次性消费。服务端生成的二维码只包含 `maichat://auth/studio?request_id=<UUID>`，不携带凭据或核对码。

手机端的请求由当前 MaiChat 账号授权。扫描后 GET `/v1/auth/studio/request/:id`，
核对设备名、平台和六位核对码，再以 `request_id` 和字符串 `display_code` 调用
POST `/v1/auth/studio/approve` 或 `/v1/auth/studio/deny`。桌面领取完成后，
手机在通讯录的 MaiStudio 入口通过 GET `/v1/auth/studio/devices` 获取设备与腾讯 IM 账号映射。
桌面登录和 Codex 账号就绪后会发出 changed 提示，手机再请求该设备的会话列表。
选择设备和会话后发送文本，执行结果回到相同设备和会话。

账号服务通过 `MAICHAT_STUDIO_ENABLED=1` 独立启用路由。实际部署需要匹配的腾讯 IM 应用、
设备账号导入和好友关系配置。本机测试服务使用内存数据库，返回 `im.mock=true`。
该授权只在未打包、显式独立测试目录和回环服务三个条件同时满足时接受，且只使用测试进程
注入的模拟通道。模拟身份不会交给腾讯 SDK。

```json
{
  "app_id": "maistudio",
  "device_id": "studio-b",
  "owner_id": "account-a",
  "im": {
    "sdkAppId": 123456,
    "self": "im-b",
    "human": "im-a",
    "peers": { "studio-c": "im-c" },
    "sig": "<device-user-sig>",
    "expires": 1900000000000
  }
}
```

示例为占位值。expires 为毫秒时间戳。self 是本设备 IM 身份，human 是手机主账号的 IM 身份，peers 是同一所有者的其他安装及其 IM 身份。设备授权仅存于主进程内存。当前授权有效期为一小时，到期重新扫码，当前没有上线自动续期和即时撤销推送。真实部署前需确认授权服务的有效期、撤销和设备列表刷新策略。

## 腾讯 IM 业务消息协议的三端维护约定

本约定仅适用于三端通过腾讯 IM 收发的自定义业务消息协议，包括 `cloudCustomData` 中的业务元数据、C2C 自定义消息内容和会话路由规则。腾讯 IM SDK 和底层传输协议由腾讯维护。

该业务协议可以不向后兼容，无需支持新旧协议混用。每次变更都必须同步修改 MaiChat、Multi-AI Code 和 MaiStudio 三端代码，按同一版协议使用同一组消息样例联调，并记录各端版本。仓库拆分后仍遵循这一约定。

目前 Multi-AI Code 2.x 普通文本使用腾讯 C2C 和 `multi-ai-code` v2 元数据，按项目选择活跃会话。MaiChat iOS 另行分流下述 `maistudio.session` v1 自定义消息。三端共用[腾讯 IM 附件约定](tencent-im-attachments.md)。2.x 处理普通附件，跳过带 Studio 会话地址的消息。

三端联调时至少验证以下场景。

- MaiChat 按本次协议分别向 Multi-AI Code 和 MaiStudio 发送任务，只有目标产品执行，回复回到对应会话。
- 同一项目打开 A、B 两个会话，B 处于活跃状态。手机定向发给 A 后切换会话，只有 A 执行，进度与结果仍归属 A。
- 协议版本不受支持、目标会话不存在或已失效时，拒绝定向任务，不得转成普通文本或回退到活跃会话。

## 设备好友与会话消息 v1

腾讯 IM C2C 自定义消息的 payload.data 携带 UTF-8 JSON。普通文本、群消息、旧命名空间、未知版本、目标设备不符和未授权来源均不可执行。SDK 的真实发送者必须等于授权中的 human 或对应设备 IM 身份。接收方不接受自报的上级身份。各设备内部负责确认本机发起会话。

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

源设备、源会话、消息 ID 三元组用于去重。重发同一输入只能重用原 ID 与正文。已接收的任务与最近回执在本机保存，崩溃时未确认执行结果的任务标为中断，不自动重放。手机使用在线自定义消息。桌面自定义消息关闭普通聊天未读、摘要和离线推送。当前仅实现应用发件队列和 SDK 在线接收，不保证掉线期间腾讯 IM 历史全量补拉。目录结果按请求 ID 合并，尚无分页和分片。

## 本机执行

一个登录工作区使用一个本机 Codex App Server，由 TypeScript 通过 stdio JSON-RPC 管理。会话首条输入触发 thread/start，后续重开按持久化 threadId 执行 thread/resume。不同会话可以并行。空闲时 turn/start，本机用户可通过 turn/steer 追加本机轮次。IM 输入逐条排队，按各自的请求 ID 回传。命令、文件变更与问题在本机操作，远端仅收到状态，暂不支持远端批准或完整工具转发。

普通入口使用 Studio.handle 和 Mailbox。模型入口 studio_session_list、studio_session_send 和 studio_session_inbox 共用同一套身份和队列。来自其他会话的协作任务不能自行再次转发。本地文件权限、模型账号和设备好友关系各自独立，工作目录相同的会话仍可能修改同一文件。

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
- 加号与 ⌘U / Ctrl+U 打开多选器。输入框支持拖放文件、文件夹和粘贴图片。每条消息最多添加 12 个附件，图片合计不超过 20 MiB。macOS 可交互选择窗口截屏。预览、移除和发送都作用于原会话草稿。
- PNG、JPEG、GIF、WebP 通过 Codex 的 image 输入发送。文档、音视频和目录按本机路径引用，由 Codex 按当前权限及可用工具读取。目录不会递归上传。右侧“来源”可定位到原始消息。
- 手机发来的文件保存在账号目录的 inbox 下，每次用独立目录。图片作为原生图像输入。加号中的“发送文件或图片到手机”和 studio_send_file 工具共用系统选择器，仅发送用户确认的单个文件至本人 MaiChat。手机与桌面之间的附件按会话路由，@ 协作仍只传文字。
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
- `attachments` 按会话和消息保存草图 PNG。独立的 `message_images` 表按顺序保存图片原始字节。文件和目录引用保存在 `messages.meta_json` 中，移动或删除原件会影响后续读取。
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
