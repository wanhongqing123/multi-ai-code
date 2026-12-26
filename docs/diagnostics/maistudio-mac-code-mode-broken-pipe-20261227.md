# MaiStudio Mac 工具执行时报 gRPC BrokenPipe

2026-12-27 北京时间，macOS arm64，Electron 33.4.11。现场安装的是 3.0.0-alpha.4，
构建提交 `82d755c8b`，位置 `/Applications/MaiStudio.app`。核实应用 PID 7747，
子进程 PID 7816，运行包内 `Contents/Resources/codex/codex app-server --listen stdio://`
并启用了 respect_system_proxy。修复提交 `40b8b20e0`。

## 现象与证据

打开工作站会话，用户已选择完全访问。请求检查磁盘占用，模型能回复文字，但连续调用
exec 得到服务不可用、会话关闭或 BrokenPipe。预期调用本地命令后取得标准输出。
复现只使用固定 printf 标记，不执行用户截图中的磁盘扫描。

- 02:58 的账号隔离日志记录了 gRPC code-mode host transport failed、BrokenPipe。
  与其时间对应的 macOS 崩溃记录中，父 PID 是 7816，崩溃路径为
  `Contents/Resources/codex/codex-code-mode-host`。首次初始化 V8 进入
  `IsolateGroup::EnsureCodeRange`、`FatalOOM` 和 `OS::Abort`，以 SIGTRAP 退出。
- 内核是固定的上游 Codex CLI 0.179.0，提交 `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`。
  alpha.4 现装 CLI 摘要与验收清单一致。alpha.3 到 alpha.4 没有改内核或工具启动逻辑。
  `fa226e6db` 引入的签名流程为所有 Mach-O 启用 Hardened Runtime，
  仅向 Electron 应用分配 JIT 权限。单独运行的 Code Mode 宿主没有该权限。
  [Apple 的 JIT 权限说明](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.allow-jit)
  解释了缺少此权限时动态编译代码可能崩溃的原因。
- 03:00 使用原镜像复制件和本地 Responses 测试服务返回一条真实 exec 工具请求。
  子进程崩溃，工具结果为 BrokenPipe，CLI 仍以 0 退出。
  03:01 保持 CLI 逐字节不变，仅给同一辅助程序的临时副本补上 JIT 并重签，
  相同只读命令得到 STUDIO_EXEC_42。用户项目的“完全访问”选项不控制 macOS 代码签名权限。

## 修复与实包复测

在 `scripts/studio-sign-mac.cjs` 中对精确的 Code Mode 二进制路径使用独立权限文件，
只授予 `com.apple.security.cs.allow-jit`。保留 Hardened Runtime 和安全时间戳，
Codex CLI 本身无额外权限，辅助程序不继承麦克风授权。签名后执行以下验证。
该脚本构造隔离 HOME，启动本机回环服务，使用真实 CLI、V8 和只读命令。
只有对应调用的输出包含正确标记才通过。

```sh
node scripts/verify-studio-code-mode.cjs "/path/to/MaiStudio.app/Contents/Resources/codex/codex"
```

独立检出 `40b8b20e0`，使用上轮相同的 Codex release 内核及 MaiIM 7.1.14，
通过 electron-builder 的 `--config.extraMetadata.version=3.0.0-alpha.5` 标注本地候选包，
未修改公开版。镜像为 `release/MaiStudio-3.0.0-alpha.5/MaiStudio-3.0.0-alpha.5-arm64.dmg`，
241731162 字节，SHA-256 为 `c63b393e9ef37b5464441d6bbb41758d0aad06edd8014b519dd519b260b14900`。

- 19 个 Mach-O 完成签名与校验，DMG 完整性、深层验签、包内摘要与权限隔离核对通过。
- 从只读镜像复制应用，用临时账号与本地模型服务进行 GUI 验收。
  真实 app-server 在同一会话连续两次、第二个会话一次调用 exec 和 exec_command，
  逐次收到不同的 printf 标记并显示到对应会话。拖动输入框上沿同步通过。
- 1,290 项测试通过，4 项跳过。未使用真实云端服务，未替换运行中的应用。
  验收时新镜像已签名但未公证，Gatekeeper 报告 Unnotarized Developer ID，
  属于独立的首次打开检查。未验证 Windows。
