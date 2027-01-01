# 普通消息闪现「等待中 · 第 1 位」

2027-01-01 22:20（上海），macOS 27.2 arm64，现装进程
`/Applications/MaiStudio.app/Contents/MacOS/MaiStudio` 7.1.6。
现装 app.asar 与复现基线 `a7803f0ee` 均在 enqueue 中先 persist 再 pump。
修复提交 `cb3349ce0`。隔离构建在 `.cache/maistudio/agy-status/out`。

## 复现

空闲会话发送「你好」，等回复结束后重复，共六次。预期右侧气泡始终只显示正文。
在 Electron 桌面回环测试中用 MutationObserver 记录 DOM 更新，
用 requestAnimationFrame 采样气泡文本、颜色、高度和顶部队列。

六次发送均收到「等待中 · 第 1 位」和「1 项等待」的中间状态，其中三次在帧采样中可见。
气泡从 76 降到 51 CSS 像素。正文颜色保持 rgb(29, 38, 55)。
此前 ec28a6194 去掉的「已提交」没有出现。

## 根因与验证

入队事务写入后立刻通知界面，此时 queueFor 看到了即将立刻出队的消息。
保留原有同步持久化和失败回滚。调度器决定是否等待后才发布界面状态。
审批阻塞时立即通知真实位次。未修改模型调用或队列顺序。

新增 route.test.ts 逐次检查快照，基线有一条多余的排队记录，修复后通过。
桌面测试也观察发送过程中的状态节点。相同六轮回环复测只见「你好」，高度均为 51。
255 项测试、类型及行宽检查通过。隔离调试内核的一次首条回复超出 15 秒，放宽探针至
90 秒后完成。桌面回归曾在重启后等待 OK_D 超出 35 秒，之前 a7803f0ee 上也出现过。
这次修复只处理气泡和队列显示，未解决内核响应耗时波动。未替换现装应用，未验 Windows 实机。

使用同版本 Codex 0.179.0 的现装 release 内核
`/Applications/MaiStudio.app/Contents/Resources/codex` 和修复后隔离构建，
按未改超时时间的 scripts/test-studio-desktop.cjs 完整复测通过。
