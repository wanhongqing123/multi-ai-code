# MaiIM 通信排障验收

2026-12-29，macOS arm64。起点 MaiChat 38fb151f7，MaiStudio e333eb6c6。现场 MaiStudio 7.1.1，MaiChat macOS 7.1.16。

## 操作和预期

1. 同一个桌面任务追加指令，先后生成短回复及分段长回复。正常路径应各自入队、写入历史，重放原帧应幂等。强制复用同一回复组发送不同最终帧，预期第二次 409，能区分序号冲突、原帧内容冲突及授权变化。
2. 注入连接中断、超时、503、无效响应、错误授权和丢失的确认。区分未发出、结果未知、明确拒绝、延后、重试和最终确认。区分历史写入、实时送达及 APNs 接收。
3. 用相同消息标识核对业务层、SDK、服务端，检查日志不含会话、令牌、原始标识、消息、路径或签名链接。断言日志故障不影响投递。

## 排障方法

旧版永久拒绝进入本机提示前丢失了 SDK 错误和 HTTP 状态。仅凭提示无法断定旧现场的原因。当前 7.1.1 已含连续最终回复独立编号的修复。日志变更沿用原来的投递、重试、授权和持久化逻辑。

主进程在应用数据目录写 `logs/delivery.jsonl`。Mac 默认为 `~/Library/Application Support/MaiStudio/logs/delivery.jsonl`。达到 2 MiB 后轮换到同名 `.1`，最多保留两份。每轮事件循环批量写入，正常退出会再刷新，进程崩溃可能丢失最后一批。写入故障或队列超限时查看恢复后记录的 `dropped`。

- 搜 `local_warning`，按 `frame` 找到同一帧的 `queued`、`attempt`、`completion`、`sdk_failed` 和 `rejected`。如果没有网络请求，查 `source_changed`、`target_changed`、`missing_peer` 和 `route_changed`。按 `group` 查同组中间回复和长答复分段，按 `job` 区分同一任务下的多个回复组。
- 断线或超时按 `request` 区分每次尝试，核对消息进程的 `maiim.server` 记录。状态 0 时对端可能已经保存，结合 `history_saved`、`response_write_failed` 和 `history_replay` 判断。10 秒后重试同一帧应保留相同的 `frame`。接收侧先查 `inbound`，再查 `listener_failed` 或 `acknowledged`。
- 桌面公开历史被服务端接受后，再核对 iOS 统一日志 `life.ichat.maiim` 的 `history_insert` 及相同的 `group`。服务端 `notice` 可关联 APNs 提交，无法证明用户已阅读。跨端指纹仅用于定位，不能用于鉴权。禁止输出原始会话信息、令牌、正文、签名 URL、原始异常或工具执行内容。

## 验证

关联 MaiChat 提交 8a1e5f3aa。macOS arm64 下用 Electron 运行 tests/electron/studio，155 项通过，tsconfig.node.json 类型检查通过。用本次源码生成的 SDK 静态库和导出头在临时目录重链原生桥，重跑 database、maiim、session、deliveryLog 共 37 项通过。覆盖模拟 409 和本地提示、超时、写入轮换、重启保留帧关联及隐私检查。未更换已安装程序，未发版、部署或验证真实 APNs、Windows 与 Android。
