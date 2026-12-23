# MaiStudio 扫码登录与手机回执联调

2026-12-24，macOS arm64，Electron 33.4.11 内置 Node 20.18.3，
Tencent Lite Chat 4.4.0，Codex 0.179.0。桌面基线 `e669764d9`，修复 `b561a16f7`。
联调使用 `out/main/main.js` 和 `out/renderer`，以及相邻 MaiChat 仓库的 Studio 接口、Swift 帧类型。

## SDK 加载

在 Electron 的 Node 运行时直接动态导入 `@tencentcloud/lite-chat`。旧路径选择
`node.es.js`，抛出 `Cannot use import statement outside a module`。
此前的 SDK 替身测试未覆盖真实的包入口。桌面主进程现用 createRequire 按包的 Node
导出规则加载 CommonJS 入口，离线模式不初始化 SDK。原生运行时测试直接加载依赖并核对
C2C、自定义消息和事件类型。仅加载模块即可，创建实例时 SDK 就可能主动尝试连接。

## 已完成但未收到执行中

从 Swift 发起一条手机输入，桌面数据库已经出现最终正文，跨仓脚本仍在等待 progress。
最小用例中，让 turn/start 响应先赋值 job.turn，再发同 ID 的 turn/started。
旧代码只在通知首次赋值时发进度，观察到 0 条 running。两条路径现在共用 bindTurn，
只在首次绑定时发送。桌面刚就绪时会提示手机刷新目录，提示失败不会阻塞收件和回执。

## 回归范围

按 README 的跨仓命令运行。测试读取真实桌面二维码 PNG，检查拒绝、重新扫码、确认、
设备登记。切到其他前台会话后，从 Swift 编码器发列表和中文多行输入。Swift 解析
receipt、progress、result 和目标不存在的 error。无关发送者、执行中重投和完成后
重投均未增加执行次数。测试结束后关闭临时服务、窗口并移除独立测试数据。

审批和登录回环采用 MaiChat 的内存账号服务。模型服务和腾讯网络使用本机替身。
未发布、未变更线上配置，未验证正式账号签发、真机摄像头或公网腾讯投递。

## 跨仓复核

配套 MaiChat 实现为 `d10bcf50a`，模拟器验收记录为 `a3d1d5f9e`。
正式签发路径由 MaiChat 的 `services/auth/studio.js` 调用与 `service.js` 相同的
`usersig.js`，用本次安装的设备 IM 身份签发一小时的 UserSig。桌面只从领取响应读取
临时凭据。隔离服务专用标志 `im.mock=true` 只能搭配显式隔离的桌面测试环境和进程内替身。

桌面全量测试 1224 通过、4 跳过。独立复测后端 6 项 Studio 测试及 Swift 6 收件箱通过。
用上述 MaiChat 提交再次联调时，消息断言通过，退出阶段临时 HOME 有延迟写入导致
ENOTEMPTY。清理前增加等待，异步重试移除本次创建的目录，再跑脚本完整退出码为 0。
