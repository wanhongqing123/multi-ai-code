# 工作站双线路本地验收

2026-12-26 北京时间，macOS arm64。MaiStudio 基线 `1dee177a8`，实现 `2380c3714`，
分支 `refactor/3.0`。MaiChat 本地 main 的 iOS 工程登记 `05b6a3b06`、
工作站接入 `bc8f6dcc6`，Qt 工作站 `5ddf5375e`。现有界面和会话帧保持不变。

## 操作与期望

1. 按 README 准备 SDK 和本地账号测试服务，运行 `npm run build`。
   用 `node scripts/test-studio-maichat.cjs` 和同一命令加 `--tencent` 分别启动独立 Electron 测试进程。
   两次使用同一个 `out/main/main.js`。期望扫码拒绝后可重扫，授权与启动线路一致。
2. 打开两个会话，向后台会话定向发多行文本和附件。检查目录、收据、进度、结果、重复投递、
   已失效目标及原图回传。MaiIM 另测两台电脑共用账号、重新扫码、附件下载暂失败和丢失 ACK。
   期望失败项保留或延期，同页有效消息独立提交，不重复执行任务。
3. 用 `MAICHAT_STUDIO_TRANSPORT` 分别指定 `maiim`、`tencent` 或 `auto`。
   Qt 用 `main_window_layout_test` 跑 `studioMaiIMUsesInstalledRouteAndAck`、
   `studioSessionsUseOrdinaryComposer`，自动模式同时跑两项。iOS 模拟器执行
   `DesktopLoginUITests/testStudioLoopbackScanner` 和 `testStudioMaiIMDelivery`。
   期望只处理授权设备，沿用既有草稿、会话和附件预览。

## 公共契约与授权边界

- MaiStudio 的 `WorkstationChannel` 提供已核验的公开身份和订阅。业务通过订阅收发
  `maistudio.session` v1 目录帧、输入、回执、进度、结果和错误。文件原件按需读取。
  手机及桌面客户端按各自语言实现同一行为。客户端的普通聊天线路偏好独立。
- 校验主账号、登录身份、设备和 IM 身份唯一性、授权有效期、实际发件人、目标和授权代次。
  名称仅供展示。账号切换或撤权后，迟到的回调不得写入新授权的会话。
  同账号输入副本只用于展示。没有跨账号代转或跨线路重投。
- 每次登录固定线路。MaiIM 逐条以收件处理结果确认，暂失败时由支持延期的服务安排重投。
  腾讯 C2C 使用原有业务回执，缺少服务端逐项延期。腾讯授权快照没有公开代次，
  MaiStudio 生成本地代次隔离旧待发队列。身份未变但授权代次变更时，MaiIM 会重新请求会话目录。

## 结果和边界

- Electron 33.4.11、Codex CLI 0.179.0、MaiIM 7.1.14 ABI 1、Lite Chat 4.4.0。
  `out/main/main.js` 的 SHA-256 为 `ce84d066f72ea56592ec4e61ceebd51fcf3668448e79b106dac1b90547b02efc`。
  两条线路的本地回环均通过。MaiIM 使用原生桥和本地服务。腾讯线路加载真实 SDK 的测试仅检查模块入口，
  界面回环使用独立进程内的 C2C 替身和合成授权响应。模型及对象存储均为本地模拟。
- 类型检查、行宽检查通过。全仓 Vitest 142 个文件，1,285 项通过，4 项跳过，
  跳过项位于 imcliCommand 和 codexRuntime。工作站相关 Studio 测试 99 项全部通过。
- Qt 6.12.0 离屏三组及 Cocoa 实窗均通过。同页首项找不到原请求时只延期这一项，
  同账号副本和有效结果照常确认。iOS 26.5 模拟器两轮均通过上述两项，
  构建命令指定应用原有的 `IPHONEOS_DEPLOYMENT_TARGET=16.0`，未修改 Pods。
- 额外的 `scripts/test-studio-desktop.cjs` 与跨仓回环同时运行时出现一次 `A not started`。
  隔离测试目录的 Codex 日志显示 23:12:08 收到 thread/start，23:12:29 测试已断开，
  23:13:05 才发出 thread/started。首轮未赶上脚本的 20 秒等待时间，内核变慢的具体原因未确定。
  同一构建在回环结束后单独重跑得到 GUI PASS，未修改等待时间或内核。
- 未实测腾讯线上、真实 OSS、iPhone 真机、Android 和 Windows。此次只验收本地构建，
  未更改已安装客户端，未推送、部署或发布。
