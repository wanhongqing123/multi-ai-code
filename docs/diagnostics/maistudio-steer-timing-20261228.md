# 运行中追加消息的送达时机

2026-12-28 晚，macOS arm64。现场 MaiStudio 7.0.8。隔离 Electron 使用本地 out 副本（23:07 构建，
表格修复 603cb116e，排查时 HEAD 34b060f1a）及 /Applications/MaiStudio.app 内的正式
Codex 0.179.0 def35dcf1e9d。无生产模型请求，测试目录 .cache/maistudio/steer-1228。

在 scripts/test-studio-desktop.cjs 的本地账号和模拟 Responses 服务中设置 gpt-6.3-astra
和 Code Mode。通过输入框回车发送 A，再发 B，观察请求体中的用户标记、消息状态和轮次。
预期运行中普通追加在原轮次送达，未取得轮次 ID 时核实是否延后。

- 第一次请求只发 created，延迟 8 秒返回。1.5 秒后追加，模拟服务在开始输入 B 后 62 ms
  收到含 A 和 B 的请求，轮次相同，无工具调用。
- 首次返回 exec 执行 sleep 8。1.5 秒后追加，59 ms 后请求含 A、B 和脚本仍运行的通知。
  此时命令仍为 inProgress。同轮模拟回答后命令被中断。
- 首条消息刚显示就追加，第二条显示排队中。首轮最终回答出现在相对时间 12830 ms，
  第二条在 12899 ms 绑定另一轮，12955 ms 才出现在模型请求。原始日志 early.log、stream.log、tool.log。

src/studio/index.tsx 的 active 包含 starting。electron/studio/studio.ts 的 input 在没有
active.turn 时走 enqueue，拿到轮次 ID 后不会自动转换为 steer。已经运行且无排队、审批等限制时
直接 turn/steer。界面清除提交中表示 RPC 成功，不能证明远端模型何时处理。
现场本会话 23:12:05 的追加与首条同轮，23:12:12 已有对应反馈，23:13:53 最终回答。
未改投递策略。回环时间不代表线上延迟，未验证 Windows。

## 手机和桌面交叉追加

MaiChat input 由 mailbox.ts 的 dispatch 进入 studio.ts 的 enqueue，每条保留 origin 以绑定结果。
在同一会话中，当前任务有 origin 时，桌面输入也会排队。只有本地任务满足追加条件才调用
turn/steer。手机“已接收”回执在入队成功后发出，不代表已提交模型。
node scripts/test-studio-suite.cjs tests/electron/studio/route.test.ts 通过 38 项，
包括九条手机输入串行产生九次 turn/start、手机任务后追加本地消息、普通本地追加。
使用模拟收件和内核，未用手机真机。未修改协议或代码。

## 7.0.9 修正与复验

`9c5391f1d` 将当前用户的本地和手机输入交给同一 submit 路径。启动期间只允许绑定到
指定任务的追加在首次获得轮次 ID 时按顺序提交。审批、单独计划、定时、其他工作站、
正在中断以及已有独立任务排队时保留隔离。手机追加确认后由第一条手机输入承接回复，
其他手机消息各自收到合并回执。终态和重投记录一起持久化，未确认的请求不自动重放。
IM 帧格式不变。

变更前路由用例有五项失败，变更后路由 42 项、数据库 14 项通过。默认开发 SDK 缺旧版
空配文修复，正式构建明确使用 7.0.8 已验的 MaiIM 7.1.18（MaiChat 68aea7390）。
首次全量测试有一项 Git Diff 子模块测试超时，限制四个 worker 和 20 秒超时复跑
1339 项通过，4 项跳过。源码构建通过桌面回归。连续快速发送 A、B 时，首个模型请求
只有 A，24 ms 后下一请求同时含 A 和 B，界面两条用户消息与回复的轮次 ID 一致。

使用 .cache/maistudio/publish709 的签名 arm64 应用与 Codex 0.179.0、
本地 MaiChat 账号服务、Swift 编解码、隔离模拟模型。保持首个推理请求不返回，
第二条消息必须在同轮触发包含两条用户输入的模型请求。手机消息重复发送两次，
断言每轮只有两条用户消息和一份完整回复。logs/steer2 使用原生 MaiIM，
logs/steer-tencent 使用腾讯测试通道。两者均通过手机到手机、手机到电脑、
电脑到手机和电脑到电脑四种组合。八张表左右边界偏移为零。另验链接、
模拟重连计时与恢复、附件重投、原音回放和双工作站互通。未用生产模型或手机真机。

## 发布核验

2026-12-28 23:40（上海）公开 [maistudio-v7.0.9](https://github.com/wanhongqing123/multi-ai-code/releases/tag/maistudio-v7.0.9)，双端源码为 9c5391f1d3fc339a9e34d99a77f7fc0d49d329c7。七项资产的摘要均已核对。
Mac arm64 DMG 完整分段回读共 245383090 字节，SHA-256 为
`1d7583cb6271864f588844bebb6519758dd4d2fa905e25a81375488f04997b29`。
回读文件通过 codesign、stapler 和 Gatekeeper 验证。house-multi-ai-code 报告 Windows x64 解包验证通过，未执行安装器，Windows 包未签名。
本机 /Applications/MaiStudio.app 仍为 7.0.8。后续协作回复 Markdown 修复 a5672b43c 未包含在本次发布中。
