# Multi-AI Code 向 MaiChat 发送文件变更卡片

2026-12-30，macOS arm64，产品分支 multiaicode/main，基线 d75eda739。
发送端改动与本文同一提交。MaiChat 接收代码取自本机 16fdcc3b0 工作区。

## 复现与预期

在已绑定 MaiChat 回复目标的 Codex TUI 任务中，用一次 apply_patch 新增、修改、移动并删除不同文件。
原有工具事件把多项变更放在同一个 item.changes 中，手机的逐文件视图读取 item.file，
无法直接从这个数组生成四张卡。预期每个文件各显示一次，重放后不重复，单独发送同名文件仍是附件。

沿用普通 IM 的 multi-ai-code-tool v1 分帧和 mai.conversation 事件头。
每个文件使用稳定的独立标识。正文随工具详情传输，新增和删除用原文，修改和改名用补丁。
普通 IM 不需要工作站的详情查询。仅在已核对任务来源、账号、接收方后进行转换，
不从文件名、终端文本或磁盘补全内容。超出 TUI 快照预算且缺少变更列表时仅发工具状态。

## 本机验证与边界

- 可重复运行 `npx vitest run tests/electron/remote-im/fileChangeFrames.test.ts`，
  覆盖多文件、重放、分片、Windows 路径、失败与拒绝、普通工具、越界路径和缺失正文。
- 使用本地模型响应夹具和现装应用内的 Codex 0.179.0（c3b49532a4）运行真实 TUI，
  通过结构化事件桥和本次发送端编码，将帧交给 MaiChat 的 MaiRemoteToolEvents。
  检查去重、历史恢复和 FC1 摘要解码，再用 iOS 的 Swift 卡片解析与行展示逻辑校验结果。
- new.ts 新增两行，edit.ts 增二删一，before.ts 改名为 after.ts 增一删一，delete.ts 删除两行。
  接收结果共四张卡。新增和删除保留原文，改名保留两个相对路径。
- 父仓和子模块均锁定 7170b130e9（0.180.0）。两版相关 TUI 工具事件及补丁构造源码一致。
  本次没有重编内核、替换已安装应用、连接真实腾讯 IM 或验证手机界面。
