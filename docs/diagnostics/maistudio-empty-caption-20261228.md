# MaiStudio 空配文附件接收与任务恢复

2026-12-28 20:04 起，上海时间，macOS 27.2 arm64，Electron 33.4.11。接收端基线 57ff48d33。

## 复现

1. 在已授权的手机和工作站之间，向有效会话分别发送图片、文档和原始录音。保留 v1 input 的
   `text: ""`，随附匹配的附件描述与文件。对照组发送有配文的同一附件和无附件的空消息。
2. 预期只有验证成功的附件可以单独入队，不添加替代指令。下载失败重投、重启恢复时，同一任务只启动一次。
3. 直接调用收件箱时，有配文的文档下载一次，空配文下载零次。单独向原生 SDK 投递同一文件，
   有配文到达接收回调，空配文零回调。MaiIM 7.1.14 和本机未修订的 7.1.18 均能复现。

## 分层原因和改动

- MaiChat 基线 57253d824 中，MaiIM.cpp 的 validMessage 对所有帧拒绝空白文字，先于桌面回调执行。
  MaiStudio 的 protocol.ts 还会在下载前统一调用 checkText，排队和下载结束后的再次检查也使用同一规则。
- MaiStudio f006e5d6a 把两条线路已核对元数据的附件信封传给解析器。要求原始 wire 相同、手机来源、
  input 类型，且只有精确空串能例外。未放宽文本编码、普通指令、协作工具、地址或授权校验。
  仍先验身份再下载，落地前校验长度与媒体类型，准备失败不提交任务。已有转写原样传递，未引入语音识别服务。
- Multi-AI Code main 742a25648 增加腾讯路由隔离回归。带 Studio 地址的上传不能触发当前项目，
  即使配文为空或元数据不完整。49 项腾讯消息测试通过。

## 本机联调

- 隔离目录 `.cache/maistudio/empty-caption-1228`，应用 `copy/MaiStudio.app` 显示 7.0.8。
  源码树 11400c4641c7a97b20d74ec119234684b0405d8d，app.asar SHA-256
  `51937741efab9450f256c1bfc67358e7340c2b55b89108bc4cfb022f322c3713`。
  使用 0.179.0 正式内核、测试账号、回环服务、模拟模型与麦克风。保留现装和原发布产物。
- 在独立的 MaiIM 源码副本上按约定仅允许附件 input 的空字符串，未写入 MaiChat 仓库。
  该测试库仍显示 7.1.18，libMaiIM.a SHA-256
  `100dad2fda229ddb8971ea5670285de891369267c2bb00241aa837179f6cbb92`。
  CTest 4/4 通过。设置 MAIIM_SDK_DIR 指向该副本，npm test 通过 1331 项，跳过 4 项。
  npm run typecheck 和 npm run check:line-width 通过。
- 使用 MaiChat 同期本地 Swift 编解码和账号服务。服务测试
  `node --test --test-name-pattern='a verified input object' studio.test.js` 通过。
  签名实包分别走 MaiIM 和腾讯模拟通道。核对原图输入、文档本机路径和正文、AAC 原件、
  WebM 回放、执行回执、任务结果、重复投递及会话隔离。MaiIM 下载首次 503 后重投只执行一次。
  SQLite 测试关闭并重开数据库，同一消息再投无重复下载，模型只收到一次原始音频或原文与音频。
- 隔离构建实跑 `node scripts/test-studio-maichat.cjs --voice --captionless`，
  加 `--tencent` 验证腾讯线路，去掉 `--captionless` 验证带配文的 MaiIM 流程，三次均通过。
  MaiIM 两次均另验重启恢复登录与本地回复历史。

复测原生接收时，指定协作方 SDK 的 MAIIM_SDK_DIR，运行
`npm test -- tests/electron/studio/maiim.test.ts -t captionless`，应见一次收件回调，且帧中的 text 仍为空字符串。
本地临时库只用于验证接收端。旧 SDK 上新增的原生轮询用例仍会失败，需用协作方的实际修订重跑。
未部署、未发布、未操作生产账号或真实手机。

## 21:23 使用协作方修订复验

2026-12-28，上海时间。此前临时库的限制由本节更新。中间版本 aaf01130d 给 poll 增加了能力字段，
分页请求体回归出现一处差异。MaiChat 随后在 68aea7390 撤下协商及旧客户端占位文字。
本轮按该提交直接构建 SDK、Swift 编解码和本地服务，未修改协作方源码。SDK 的版本号仍为 7.1.18，
须核对提交和静态库 SHA-256 `9abb7beecdb7908b182d2932c10dd2e97ab3e75552f314d82415abd87d079bbd`。

- MaiStudio bbfe247a9，Mac arm64 本地签名测试包
  `release/local/MaiStudio-7.0.8-bbfe247a9/MaiStudio-7.0.8-arm64-local-bbfe247a9.dmg`，
  245384590 字节，SHA-256 `73bc2be0cd8e00024789c0bfaa743a4591356268cd21aff055caf60afbfb8972`。
  与早先公证的 7.0.8 DMG 分开存放。签名及镜像校验通过，挂载、复制和构建目录内的 app.asar
  和 maiim.node 摘要分别一致。未公证或发布这个新包。
- `python3 MaiChat/MaiIM/build-sdk.py --target darwin-arm64` 的 CTest 4/4 通过。
  services/auth 下 `node --test studio.test.js` 31/31 通过。MaiStudio 隔离目录内
  `node scripts/test-studio-suite.cjs` 145 个文件通过，1331 项通过，4 项跳过。
  另用实际 SDK 和模拟轮询页把 11 秒空配文语音与下一条文字放在同页，原空串和后续文字均到达，
  两个投递 ID 分别只确认一次。
- 使用测试账号和回环模型，挂载和复制的应用完成 MaiIM 与腾讯模拟通道的空配文图片、文档、
  原始语音及桌面录音测试。MaiIM 首次下载失败重投只执行一次，同账号双实例互发和结果回传通过。
  未连接真实手机，未在 Windows 复测，未替换用户现装。

## 7.0.8 双端发布结果

2026-12-28 21:43:20 北京时间，[GitHub Release 500914269](https://github.com/wanhongqing123/multi-ai-code/releases/tag/maistudio-v7.0.8)
公开。标签指向 bbfe247a923476dab8ddc4b5ba9a885ad1761b0d，两端均使用 MaiChat 68aea7390 的原生 SDK。
前述 Mac 测试镜像经苹果公证和票据装订，正式文件保存在 release/MaiStudio-7.0.8。
旧的本地候选包已单独归档。Windows x64 使用 VS2022 重编同源 SDK，解决与 Node-API 桥的链接差异。

Mac 整包匿名下载摘要为 `96e941feb0b1b62c41533dc8e8c57957921ada1dee3a179cb86eaf642e9ab316`，
Gatekeeper、160 项载荷比对、挂载运行链接和分段回复检查通过。
Windows 构建机报告，两个程序副本在隔离账号下均通过无配文附件、后续文字、下载重试、重投去重、
双按钮权限切换与单次续做。EXE 只做静态解包，比对 ZIP 及构建目录 113 个文件一致，未运行安装向导。
21:55 构建机匿名下载完整 EXE 和 ZIP，分别按 49 和 67 段复算 SHA-256，与清单一致。
Mac 另对 Windows ZIP 做了整包摘要、CRC 与 SDK 清单比对。七件文件的公开编号、长度及摘要与草稿一致。
未在用户现装设备上操作，未使用真实手机或生产账号。
