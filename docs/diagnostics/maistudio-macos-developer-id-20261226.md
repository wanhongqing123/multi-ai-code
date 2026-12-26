# MaiStudio macOS 发行签名和 Gatekeeper 检查

2026-12-26，macOS arm64。原版 `3.0.0-alpha.2` 对应 `729c6f7ad`，本地开发基线
`8495f5f22`。两者的 Bundle ID 均为 `com.maistudio.desktop`。在生成安装包后，
需要校验镜像及复制出的应用，确认所有原生组件可运行，启动不访问真实账号。

## 原始现象

下载的 DMG 为 245117515 字节，SHA-256 为
`bc272331b2a9b355219e99a00c3f3d1b9e341ea10a2682a52b056a4fe0210202`。
只读挂载件和交接副本的 154 个文件与链接逐一一致。原 App 通过严格完整性验证，
但 codesign 返回 adhoc，spctl 拒绝执行。原配置将 identity 设为 null，关闭了 Hardened Runtime。

## 构建与验证

- `npm run dist:mac` 在 macOS 本机使用钥匙串里的 Developer ID Application。
  `scripts/studio-sign-mac.cjs` 签内置原生文件、Framework 和 Helper，启用运行时及安全时间戳，
  只给 Electron 可执行应用配置 JIT 权限。命令行程序和库不使用应用权限。
- 对 Codex 及 MaiIM 的打包副本，先校验原始二进制，再签名。仅重算包内
  `codex/manifest.json` 的 sha256 项与 `maiim/bridge.json` 的 binary 项。
  外层应用最后封签，逐个核实团队、签名类型、运行时与时间戳。
- electron-builder 在生成 blockmap 前签署 DMG。artifactBuildCompleted 只读核实发行签名。
  签名构建不自动提交公证。正式发布前还需 Apple 公证、装订、重新生成受影响的更新元数据、
  校验清单，再对镜像和复制件执行 Gatekeeper 检查。
- 原版只在独立副本操作，保留版本和原 app.asar。20 个 Mach-O 文件通过检查。
  核对原始文件与重签件，变化只涉及原生签名、签名资源和 Codex 摘要。挂载副本与
  复制件逐一相同。签名镜像 SHA-256 为
  `3b1c5935c5319d72f55946496150426886c1cb10a365e6f529a1bdeb97e312cb`。
- 新版使用隔离的构建目录，复用原发行版的 Codex release 内核及 Electron 33.4.11，
  以实际打包钩子构建 DMG 和 blockmap，21 个 Mach-O 文件通过检查。按原版本号保留作本地验证，
  不覆盖原版。镜像 SHA-256 为
  `8bad26d2aa406c32df13ef947a36d6fec7e788b919402ec2c86c365fc3dd176a`。
- 两个镜像均通过 hdiutil verify 和严格代码签名校验。在单独 HOME 和本地扫码测试服务上，
  包内 Codex 0.179.0、SQLite 查询、图形登录窗口均通过。新版另加载已签名的 maiim.node，
  实际创建 SDK 实例并生成 poll 请求。未测试真实账号。
- 原版重签后 Gatekeeper 返回 Unnotarized Developer ID。尚未向 Apple 提交，也未发布。
  产物、各自的 SHA256SUMS.txt 和 signed-files.json 在
  `release/MaiStudio-3.0.0-alpha.2-mac-signed/`，其中 `MaiIM-local/` 是隔离的新版测试件。
