# MaiChat 工作站会话的用量上限提示

2026-12-30 上海时间 09:52，macOS arm64，MaiStudio maistudio/main 5217b83b7。

从 MaiChat 向工作站会话发送输入，Codex 回合失败并提示已达用量上限。对照桌面错误与发给原请求的 error 帧。预期本人会话和摘要可读到用量上限，能确定工作站重试时间时一并展示。追加、重投应保持关联，其他错误和跨工作站回执不泄露本地详情。

## 复现与定位

- 用户截图中同一输入在工作站提示用量已达上限并给出重试时间，在 MaiChat macOS 的会话和摘要均只有“任务未完成”。只读核对运行进程 72071 的 /Applications/MaiStudio.app（7.1.1），其 app.asar 主进程仍带旧回执逻辑。
- 在 route.test.ts 注入相同的 turn/completed 失败事件。修复前 5 个用量断言均收到“任务未完成”，普通错误和协作者隔离两个对照通过。
- Studio.finish 在本地保存了错误原文，构造 Mailbox.finishBatch 时却给发起人和合并请求都写死失败文案。MaiChat 桌面 StudioSessions.cpp 将收到的 error 加入会话记录，并没有原始原因可供恢复。

## 修复与验证

修复提交 f06155f08。优先识别 Codex 的 usageLimitExceeded，兼容已知用量提示开头。只向本人返回中文摘要，只有能解析的工作站当地时间才随回执返回。重投复用原回执。协作者、未确认追加和其他失败保持原有语义。协议未改，已经发出的旧记录没有包含用量信息。

- npm run typecheck、electron-vite build 通过。使用本机 7.1.1 自带的 MaiIM 原生桥接模块补齐本地测试依赖，node scripts/test-studio-suite.cjs tests/electron/studio tests/src/studio 共 22 个文件 206 个用例通过。覆盖截图时间、同日时间、非法日期、重投、重试中事件、协作与本人混合回合。
- 本地隔离 Electron 构建 out/main/main.js（SHA-256 以 124007a1884ad905 开头），配合 MaiChat 16fdcc3b0 的本地服务与 Swift 编解码器。node scripts/test-studio-maichat.cjs --usage-limit --session=wss 通过。模拟供应商返回 HTTP 429 usage_limit_reached，内置 Codex 只请求一次，经工作站 WSS 和本地服务到 Swift 的 error 文本与预设日期和 09:01 逐字匹配，未收到成功回执。
- 同一构建的 node scripts/test-studio-maichat.cjs --session=wss 常规回归通过，覆盖成功结果、文件和图片、重投、双工作站协作、重新登录及历史同步。

本地服务和模拟供应商不使用线上身份。未替换正在承载会话的 7.1.1，未在已安装的 Qt 或 iPhone 界面触发真实账号限额。旧消息不会自动补写。
