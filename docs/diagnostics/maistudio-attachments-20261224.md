# 2026-12-24 · MaiStudio 桌面附件与 MaiChat 手机收发

## 操作和预期

1. 在同一项目开两个会话。在 A 里用加号选择一张图片和一份文档，粘贴另一张图片，拖入第三张再移除。切到 B，预期看不到 A 的附件。返回 A，发送并重启，预期原文档引用和两张图片仍在，右侧“来源”能回到原消息。
2. 用隔离手机账号扫码，向后台会话发图片和中文文件名的文档，各重复投递一次。预期仅目标会话各执行一次，图像进入模型输入，文档字节与原件一致。桌面用“发送文件或图片到手机”回传，手机按原会话显示。
3. Multi-AI Code 接收普通图片、文件和带 Studio 地址的文件。预期普通附件可处理，带 Studio 地址的附件不会传给活跃项目。

## 实现和构建

初始版本 f95bf0d95 的 reference 选择器只拼接文本路径。原生图片输入和 SQLite 附件表只处理一张草图。手机转发只接收自定义文本消息。

| 产品 | 本地提交 | 验证范围 |
| --- | --- | --- |
| Multi-AI Code 2.2.13 | main f06bb754f | 腾讯 IM 附件描述、原图识别及 Studio 分流 |
| MaiStudio 3.0.0-alpha.1 | refactor/3.0 2136b67a3、3fee4c14d | 多附件、入库、窗口、手机双向传输 |
| MaiChat iOS | main dead2a10b | Swift 文件编解码、收件箱和模拟器附件用例 |

macOS arm64，Node 22.19.0，Electron 33.4.11，Codex 0.179.0 debug，内核提交 def35dcf1e9d26e96d542cbe87d9db15d088cb6b。
桌面脚本以本仓库为应用路径，运行 out/main/main.js 和 bin/aicli/studio/darwin-arm64/codex。实测 MaiStudio 主进程构建 SHA-256 为 4135c4690acf6dd3691cce6c32d5f6dd05b7e8d597a76421316a2d673cb99fdb。

## 结果与边界

- 两个桌面产品的类型检查和构建通过。Multi-AI Code 在临时 main 工作树运行 npm run test:remote-im，523 项通过，2 项跳过。MaiStudio 的 npm test 通过 1230 项，4 项跳过，包含 62 项 Studio 测试。
- 按 README 运行 scripts/test-studio-desktop.cjs 和 scripts/test-studio-maichat.cjs 均通过。实窗记录位于 .cache/maistudio/probe-YIXFDH。后者编译 MaiChat 的实际 Swift 编解码器，校验扫码、授权、会话隔离、收发、重复投递和原图字节。原生文件选择器、剪贴板和拖放使用测试数据。
- Swift 6 编译并运行 MaiChat 的 test-studio-inbox.swift 通过。核对 MaiChat 模拟器 UI-011203.log，testStudioLoopbackScanner 用例包含附件发送和电脑回传，37.418 秒通过。
- 测试使用本机账号服务、模拟腾讯投递与本地 Responses 服务。尚未验证腾讯真实上传下载、真实模型对文档的解析效果、iPhone 实机、macOS 截图授权和 Windows。未安装或替换用户正在运行的程序，未部署或发布。
