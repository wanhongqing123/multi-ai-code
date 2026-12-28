# MaiStudio 手机会话工具计时

2026-12-28，macOS arm64。基线 be06cd4bb。手机向已授权的工作站发出输入，收到执行中后启动两次并行工具，其中一次开始帧重放。预期手机显示一次进入工具阶段，直到最后一项结束再恢复执行计时。

原版 route.test.ts 增加此场景后只能收到 running。原有 progress 发送处只覆盖启动、审批和提问，工具步骤的不可变卡片直到结束才发布。现在沿用现有的 item 和 running，直接根据当前 job 的工具状态切换，不包含命令、参数、输出或原生 ID，不改变正式步骤和终态的序号。

在 Electron 对应的 Node 环境执行 node scripts/test-studio-suite.cjs tests/electron/studio，13 组 113 项通过。npm run typecheck 通过。使用本机模拟传输，没有调用用户真实模型或替换运行中的程序。尚未对外发布，已发布的 7.0.4 不含此修改。
