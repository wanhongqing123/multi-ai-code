# MaiStudio

`refactor/3.0` 是 Multi-AI Code 的 Codex 单内核重构分支。2.x 的维护入口留在 main。新窗口、预加载和宿主入口分别在 src/studio、electron/studio/preload.ts 和 electron/studio/main.ts。2.x 历史源码用于回归对照，不在新版窗口启动链路内。

## 开发启动

需要 Node.js 22、Python 3.11+、Rust 1.99.1 和本平台的编译工具。先构建官方内核，再启动 Electron。

```sh
npm ci
npm run icons
npm run build:aicli -- --dev
npm run dev
```

- 从当前 Codex 子模块的 Git 对象或官方上游提取固定提交，独立构建到 bin/aicli/studio。无需切换子模块。构建缓存位于 .cache/maistudio。
- 未配置账号服务时，源码开发窗口提供「本地开发」。扫码账号和本地开发分开保存。独立授权 Codex 后，选择项目目录并新建会话。通过输入框旁的 @ 联系其他会话。
- `MAISTUDIO_AUTH_ORIGIN` 指向实现了[设备授权和会话协议](docs/design/maistudio.md)的服务源。服务地址不带路径或尾斜杠。该接口仍待 MaiChat 端实现。不要把现有 MaiChat 登录接口配置为替代服务。
- 构建正式内核使用 `npm run build:aicli`。正式包检查内核版本、平台文件和摘要，拒绝开发内核。当前分支未正式发布。

## 验证

```sh
npm run typecheck
npm run check:line-width
npm run test:studio
npm test
npm run build
```

全量测试沿用匹配 Electron 原生模块的运行时。桌面回环脚本额外使用开发机上的 qrencode 和 Playwright Core，下面是 macOS 例子。脚本启动本地模拟扫码服务和模型，运行构建出的真实窗口与内核，结果保存在 .cache/maistudio/probe-*。

```sh
npm install --no-save --ignore-scripts --prefix .cache/maistudio/qa playwright-core@1.58.0
NODE_PATH="$PWD/.cache/maistudio/qa/node_modules" node scripts/test-studio-desktop.cjs
```
