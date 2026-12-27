# 工作站手机端缺少助手中间正文，长答复只收到错误

2026-12-27 北京时间 13:39–13:53，macOS arm64，Electron 33.4.11。
对照版本为 MaiStudio 7.0.1（`e72d55f81`），本地修复 `2d6aa1af3`。
两套程序的版本字符串均为 7.0.1。公开标签仍指向对照版本。

## 复现和证据

1. 在隔离的工作站用测试手机扫码，选定会话后重复发送同一 input。
   本地 Responses 服务让包内 Codex 在一轮中完成一条公开 commentary 和一条 final_answer。
   使用重复中文、引号、换行和非 BMP 字符，使每段都超过一帧。
2. 预期手机各收到一次完整中间正文和最终正文，任务只执行一次。
   对照 DMG 复制出的应用经 MaiIM 返回 receipt、running 和 error，正文分片数为零。
   路由测试中单条短 commentary 的发送数组也为空。数据库用例中长答复变成「结果过长，请在原会话查看」。
3. `Studio.receive` 只保存完成项，`job.answer` 只接收最终或旧协议无 phase 的答复。
   `Mailbox.progress` 是可丢弃的实时状态，没有投递公开正文。
   `Mailbox.finish` 的单帧校验失败时直接返回错误。近期语音提交未改这两个分支。

## 修复及实包复测

- 只对原始手机任务投递已完成的公开助手正文。普通短终态、对等工作站及本地任务保持原行为。
  以原 input ID 关联 v1 progress，用稳定 itemId、seq 和可选的 part、parts 接收乱序分片。
  按实际 JSON 转义后的 UTF-8 长度控制 8,000 字节正文和 10,000 字节外层，最多 256 片。
  长成功终态的 result 只携带对应标记。分片与本地记录一起落库，重试沿用原线路、授权和帧 ID。
- 本地构建目录为 `.cache/maistudio/studio701-20261227/commentary/`，
  应用为 `src/release/mac-arm64/MaiStudio.app`。源码树 `14385082104e6f1b89f018b736c2dea7e80b4878`，
  app.asar SHA-256 为 `fb3f2e6b6d53eb313763e2d719a2ad7035d0f145a4409dbc748c88b9ffb53626`。
  仅本地签名，未对这份修复构建提交公证或发布。
- 对照日志 `old-live`，修复日志 `new-live` 和 `new-tencent`。同一组输入，真实 MaiIM 7.1.14 桥
  和腾讯模拟线路均收到中间两片、最终两片和单一完成标记。两段拼接与输入逐字节一致，模型调用一次。
  两次应用退出码均为 0。MaiChat 侧独立反馈两份合成样例在模拟器与 Mac 收件端经乱序、重复和重启验证通过。
- 可复跑 `node scripts/test-studio-suite.cjs tests/electron/studio/route.test.ts tests/electron/studio/database.test.ts`。
  33 项通过。全套 1,294 项通过、4 项跳过，类型和行宽检查通过。
  未用生产账号、真实手机或在线模型联调。收件端需支持新正文事件，旧客户端不会拼接这些分片。
