# 2026-12-24 · 首条回复等待 91 秒与运行状态重复

## 现场与复现

上海时间 12:53 至 13:02，macOS arm64，Electron 33.4.11，MaiStudio 体验版 9518c8f58，Codex 0.179.0 debug（def35dcf1e9d）。现场包位于 `.cache/maistudio/experience-9518c8f58-0lrqwksg`，Electron PID 97374，app-server PID 97396。

打开项目会话，发送一句简短问候，观察当前行和顶栏，等待首条回复。预期当前会话有一处运行状态，连接重试时能看出进度。实际两处都在转动，约 91 秒后才显示整条回复。

## 定位依据

只读核对该体验账号的 maistudio.sqlite 消息时间和 Codex logs_2.sqlite 的同轮连接事件。应用仅有一条用户消息和一条对应回复，结束后任务队列为空。

| 时间 | 观察 |
| --- | --- |
| 12:53:57 | 用户输入与 thread/start |
| 12:53:58 | 开始连接 Responses WebSocket |
| 12:54:03 | 首次连接失败，预热报告 TLS handshake EOF |
| 12:54:13 至 12:54:52 | 正式请求的 WebSocket 初次连接和 5 次重试均失败，改用 HTTP |
| 12:55:20 | HTTP 连接失败，等待 5 秒重试 |
| 12:55:25 至 12:55:28 | 最后一次请求成功，完成事件与助手消息落库在同一秒 |

耗时主要在网络连接和重试。现有证据无法判断 TLS 握手在哪个网络环节中断。现场 macOS 开启了系统代理，Codex 上报 respect_system_proxy=false、system_proxy_fallback=true。独立临时只读会话各测一次，使用同款内核、同一模型和中等推理强度。按系统代理从 thread/start 到首条回复完成约 6.9 秒，默认设置约 7.4 秒。两次复测都没有重现长期断连，不能据此推断固定提速幅度。

## 处理

macOS 启动内核时优先使用内置系统代理策略，不写系统设置和用户配置，不硬编码地址。有显式 HTTP、HTTPS、ALL 代理环境变量或配置文件已声明 respect_system_proxy 时保留原启动参数。内核继续负责重试，应用不会重复提交。

原来选中行和顶栏同时渲染相同会话状态。现仅顶栏显示当前会话状态，保留后台会话的侧栏指示。超过 5 秒显示本轮耗时。按当前 turn ID 处理 error.willRetry，后续输出或结束时清除。状态临时保存在内存，不显示原始错误详情，不将中间文本写入聊天记录。

## 验证

旧渲染包注入运行和重试状态后仍显示两个指示，修复后同一用例显示“重试中 21 秒”，选中行 0 个、后台行 1 个状态指示。新构建 out/renderer/assets/index-DbLO2hFV.js 和 index-CZ_WdF3C.css。Studio 测试 64 项通过，全量 1232 项通过、4 项跳过。未复现相同的外网故障，不保证后续网络延迟。未在 Windows 上验证。

修复提交 `df97b5458`。隔离真实桌面回归 scripts/test-studio-desktop.cjs 通过，产物在 .cache/maistudio/probe-FLHqJ1，覆盖前后台会话同时运行时的状态指示和整条消息完成后显示。
