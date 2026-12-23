# Multi-AI Code 与 MaiStudio

本仓库暂时共同维护两个独立产品，后续计划拆分为两个仓库。

| 产品 | 当前维护分支 | 开发入口 |
| --- | --- | --- |
| Multi-AI Code 2.x | `main` | 该分支的 README 和构建脚本 |
| MaiStudio | `refactor/3.0` | `src/studio/`、`electron/studio/preload.ts`、`electron/studio/main.ts` |

通过腾讯 IM 收发的自定义业务消息协议可以不向后兼容。每次变更必须同步修改 MaiChat、Multi-AI Code 和 MaiStudio 三端代码并联调，见[三端维护约定](docs/design/maistudio.md#腾讯-im-业务消息协议的三端维护约定)。
以下命令和说明适用于当前分支的 MaiStudio。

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
- `MAISTUDIO_AUTH_ORIGIN` 指向实现了[设备授权和会话协议](docs/design/maistudio.md)的服务源。支持 HTTPS 根地址或带 /api 的网关地址，末尾不带斜杠。打包版默认使用 MaiChat 的 https://ichat.life/api，服务端需单独启用 Studio 路由。不要把旧 desktop 登录接口配置为替代服务。
- 构建正式内核使用 `npm run build:aicli`。正式包检查内核版本、平台文件和摘要，拒绝开发内核。当前分支未正式发布。

## 添加图片、文件和文件夹

点击输入框的加号或按 ⌘U / Ctrl+U 多选附件，也可以拖入文件、粘贴截图。在“来源”里点击文件名可回到对应消息。图片直接发给模型，文档和文件夹使用本地路径引用。

连接 MaiChat 后，手机可向指定会话发图片或文件。桌面通过“加号 → 发送文件或图片到手机”选择并确认，单个附件上限 20 MiB。详见[三端附件约定](docs/design/tencent-im-attachments.md)。

## MaiStudio 数据和定时任务

MaiStudio 使用独立 SQLite 数据库，首次打开没有历史会话。Multi-AI Code 的工作区和 Codex 历史原样保留，不导入。
可在右侧「定时任务」点加号，或在会话里描述重复任务并确认。任务依赖桌面程序运行和登录，
结果保存在原会话。详见[消息存储和调度行为](docs/design/maistudio.md#30-消息存储)。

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


## MaiChat 扫码与手机收发联调

在 macOS 上准备相邻的 MaiChat 仓库、该仓库的 services/auth 依赖、Swift 编译器和上文的 Playwright Core。
如仓库位置不同，设置 `MAICHAT_REPO`。在构建 MaiStudio 后运行以下命令。

```sh
NODE_PATH="$PWD/.cache/maistudio/qa/node_modules" node scripts/test-studio-maichat.cjs
```

脚本在随机回环端口启动 MaiChat 的独立测试服务，用 Swift 读取桌面显示的二维码，
验证拒绝、重新扫码和设备登记。iOS 的实际编解码器生成会话列表请求和中文多行输入，
并解析桌面返回的回执、进度和最终结果。账号、模型服务和腾讯网络为测试替身。
不使用真实手机登录态，不会发送线上 IM，退出时清理独立测试目录。
