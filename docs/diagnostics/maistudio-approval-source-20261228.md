# MaiStudio 完全访问与审批卡片同时出现

2026-12-28 15:04–15:18（上海时间）。用户反馈 Windows 本机发起的只读命令触发“允许执行命令？”，输入框同时显示“完全访问”。预期本机直接发起并确认完全访问后普通命令可以执行，输入框应显示当前任务实际采用的审批方式。

## 复现和证据

- Windows 端隔离核对 7.0.5 正式 ZIP（SHA256 前缀 5938ac57），源码 033c77a2，官方内核 def35dcf1e。B 会话开启完全访问后，B 自己发送、A 通过“联系其他会话”委托 B、B 再次直接发送。相同的 Get-Content 对应的 turn/start 及 thread/settings/updated 依次是 never、on-request、never。第二轮收到 item/commandExecution/requestApproval，reason 为空。模型工具委托也能复现。未代为批准。
- Windows 端另外验证新建、切换模式、停止后切换、重启恢复重新确认及并发只读 Git 命令。本机直接发送均未复现。thread/start 或 resume 的初始 ask 会被 turn/start 覆盖，不能只根据线程初始值归因。
- 本机 macOS 27.2 arm64 用 7.0.5 的隔离副本、模拟账号和模型测试。直接输入的两轮三个命令正常。由模拟手机发起时，内核记录 on-request 和 workspace-write，GUI 却显示完全访问和待审批。

## 代码与验证

electron/studio/studio.ts 原先对带 origin 或 scheduleId 的任务使用 ask。main.ts 却只把本机偏好传给输入框。15a2f3d81 让任务提交和权限标签共用按活动任务选择权限的逻辑，标注手机、协作或定时来源。保留本机用户确认和原有审批边界。

本机隔离签名包 .cache/maistudio/approval-1228/src/release/mac-arm64/MaiStudio.app 仍标为 7.0.5。
app.asar SHA256 为 ee36ca311dd3ecee81aed43670f43d26cea605471054c302857264728e70cbb5。
模拟手机同一用例显示“手机 · 请求批准”，拒绝后恢复“完全访问”。本机从请求批准切换后实测内核记录 never 和 danger-full-access。
未读取用户现场会话，不能将对照中复现的委托任务认定为截图来源。未替换现装或发布。
