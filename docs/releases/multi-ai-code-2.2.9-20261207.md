# Multi-AI Code 2.2.9

Windows x64 / macOS arm64 联合版本，内置 Codex `0.174.0+multi-ai.2d42293d1d`。

## Changed

- Codex 同步到官方 `rust-v0.174.0` 正式发布，保留结构化 IM、工具生命周期与持久片段、
  审批、逐条回复、侧会话自动返回、本地接管和宿主主题控制。
- 本地 `/status` 跟随上游使用 StatusReport；Remote IM 仍从共享报告返回 Markdown。
- Code Mode 继续使用 gRPC over stdio；普通宿主交互保留内嵌 app-server 入口。

## Fixed

- 带入上游 Responses WebSocket 修复：写缓冲压力下刷新 pong、写失败后读取服务端回复、
  上传阻塞时继续处理输入消息。对应官方回归在当前 fork 实际通过。
- 适配新 palette 类型及线程会话字段，保留现有 8 MiB 栈预算和审批语义。
- 校准 Windows 分离验证/上传工作流的本轮版本与子仓身份，继续仅上传到精确目标草稿，
  不覆盖旧资产，不让构建步骤自动发布。

## Source and validation

- 官方基线：`2d42293d1d32079068f1e4ed8aa70fdbf146ec01`；定制子仓：
  `b2683c6df9387ec24230a28f0e9e3b1f886b8a3a`。正式产品父提交以本 Release 的 target/tag 为准。
- Windows 源码验收：七包检查、338 项定向回归、IM 521 通过/1 跳过、启动/工具事件 195 通过，
  新 CLI 首启与 Code Mode 本地双会话实际运行通过。libtest fixture 的 leaky 警告与受控清理已记录，
  不把它当作产品运行探针的自然退出证明。
- 正式安装包必须另外完成平台执行者的实包验收，核对包内版本/manifest、原生依赖、实际新
  kernel 与 Code Mode、隔离 GUI/真实 PTY，以及工具事件成功/失败链路。版本号、producer、
  实际 release profile、文件字节数和 SHA-256 以平台 verification JSON / SHA256SUMS 为准。
- Windows EXE、ZIP、blockmap、latest.yml 和平台报告；Mac arm64 DMG、blockmap、latest-mac.yml
  和平台报告，上传后独立回读再统一公开。构建使用 Rust 1.99.1 和原固定 V8 pin。

## Boundaries

截图中的通用 `stream disconnected before completion: error sending request` 仍需对应端
版本及底层错误链才能确定现场原因；不承诺这些相关修复解决所有同文案断流。
本轮不替换现装应用、不运行 Windows 安装器，不用真实账号触发模型或付费测试。
开发检查和本地 fixture 不代替完整登录后 IM/模型任务验收；签名及公证状态按实际产物记录。
单个工作区中创建的每日源码同步任务属于本机配置，不会作为其他用户安装包的默认任务。

[同步与回归记录](../diagnostics/codex-release-0174-integration-20261207.md) ·
[官方 0.174.0 发布说明](https://github.com/openai/codex/releases/tag/rust-v0.174.0)。
