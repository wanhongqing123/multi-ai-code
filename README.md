# Multi-AI Code 与 MaiStudio

本仓库暂时共同维护两个独立产品，后续计划拆分为两个仓库。

| 产品 | 当前维护分支 | 开发入口 |
| --- | --- | --- |
| Multi-AI Code | `multiaicode/main` | 该分支的 README 和构建脚本 |
| MaiStudio | `maistudio/main` | `src/studio/`、`electron/studio/preload.ts`、`electron/studio/main.ts` |

MaiStudio 的 [TypeScript 工作站接口](docs/design/maistudio.md#工作站通道) 默认使用 MaiIM，也支持腾讯 IM。扫码授权由配套的 MaiChat 服务提供。
以下命令和说明适用于 MaiStudio。分支同步与发布请参阅[产品主分支与 Codex 版本管理](docs/development/aicli-submodule-branch-policy.md)。

## 开发启动

需要 Node.js 22、Python 3.11+、Rust 1.99.1 和本平台的 C++17 编译工具。
MaiStudio 链接含原生会话的 MaiIM SDK（ABI 1）。7.1.1 基线为 MaiChat `b1f34d2c4`。
同版本旧包可能缺少会话实现，须核对 `manifest.json` 内的 `session_transports` 和 `session_system_links`。
已发布的 v7.1.19 旧 SDK 缺少原生会话，请使用上述提交构建或选用具备这些能力的后续发行包。
构建时按下表从上到下选择来源。

| 环境变量 | 来源 |
| --- | --- |
| `MAIIM_SDK_DIR` | 指向已解压的 SDK 目录，目录内包含 manifest.json |
| `MAIIM_RELEASE_TAG` | 指定 [MaiChat Release](https://github.com/wanhongqing123/MaiChat/releases) 标签，自动下载当前平台的 SDK |
| `MAICHAT_REPO` | 从本地仓库的 `.cache/maiim-sdk/<platform>-<arch>` 读取，默认仓库位置为 `../MaiChat` |

独立构建可以只设置 `MAIIM_RELEASE_TAG`。选择包含原生会话 SDK 的已发布标签，将下方占位符
`vX.Y.Z` 换成该标签，随后运行 `npm run build`。macOS 的 shell 用
`export MAIIM_RELEASE_TAG=vX.Y.Z`，Windows PowerShell 用 `$env:MAIIM_RELEASE_TAG = "vX.Y.Z"`。

构建脚本下载 `MaiIM-SDK-X.Y.Z-<platform>-<arch>.zip` 和同名 `.zip.sha256`。
文件名使用 MaiChat 版本，包内 manifest 分别记录 release_tag、commit、SDK 版本及 ABI。
校验成功后按标签和平台缓存到 `.cache/maistudio/maiim-releases/`，重复构建会重新校验本地内容。
缺件、目标平台不符或校验失败会终止构建。早期未附带 SDK 的 Release 仍可配合本地 SDK 目录开发。

需要自行生成本地 SDK 时，在 MaiChat 仓库执行相应平台的命令。
Windows 需要 VS2022 x64 开发环境、Perl 和 nmake。静态库包含 OpenSSL、curl 和 SQLite，
分发时随包保留两份许可证。

| 平台 | 在 MaiChat 仓库根目录生成 SDK | 库文件 |
| --- | --- | --- |
| macOS arm64 | `python3 MaiChat/MaiIM/build-sdk.py --target darwin-arm64` | `lib/libMaiIM.a` |
| Windows x64 | `python MaiChat/MaiIM/build-sdk.py --target win32-x64` | `lib/MaiIM.lib` |

`npm run build:maiim` 核验包的 ABI、目标架构和清单摘要，只编译 Node-API 桥接层。
dev、build、test 和 dist 会自动执行这一步。首次准备好 SDK 后在 MaiStudio 仓库运行以下命令。

```sh
npm ci
npm run icons
npm run build:aicli -- --dev
npm run dev
```

- 从当前 Codex 子模块的 Git 对象或官方上游提取固定提交，独立构建到 bin/aicli/studio。无需切换子模块。构建缓存位于 .cache/maistudio。
- 未配置账号服务时，源码开发窗口提供「本地开发」。扫码账号和本地开发分开保存。独立授权 Codex 后，选择项目目录并新建会话。通过输入框旁的 @ 联系其他会话。
- `MAISTUDIO_IM_TRANSPORT` 取 `maiim`（默认）或 `tencent`。完全退出 MaiStudio 后设置环境变量，再启动并扫码。同一次启动的所有登录都使用所选线路，失败时不会自动换线。要测试同账号跨电脑协作，请把两台电脑设为同一线路。
- `MAISTUDIO_AUTH_ORIGIN` 指向实现了[设备授权和会话协议](docs/design/maistudio.md)的服务源。正式 MaiIM 工作站固定使用 `https://ichat.life/api` 的配套会话服务，另支持本机回环测试。不要把旧 desktop 登录接口配置为替代服务。
- 构建正式内核使用 `npm run build:aicli`。正式包检查内核版本、平台文件和摘要，拒绝开发内核。当前分支未正式发布。

### 工作站长连接

工作站短令牌用于原生会话，直连时优先 QUIC（UDP），失败时由 SDK 尝试 TLS 与 WSS。
系统指定 HTTP CONNECT 代理时经代理使用 WSS。扫码和续期继续使用 HTTPS，附件原件仍走授权地址。
启动、重连及收到推送时拉取消息，空闲时不定时轮询。详见[收件与确认](docs/design/maistudio.md#maiim-c-sdk)。

## Mac 发行签名

在 macOS 上准备好 release 内核和有效的 Developer ID Application 签名身份后，执行
`npm run dist:mac`。打包流程依次签署内置程序、应用和 DMG，并校验签名及安全时间戳。
签名在本地完成，当前脚本不会自动提交公证或发布。验收步骤见
[Mac 签名记录](docs/diagnostics/maistudio-macos-developer-id-20261226.md)。

## 分支到新聊天

在已结束轮次的最后一条回复下点「…」，选择「分支到新聊天」。新聊天会出现在同一项目下，保留截至该轮的上下文。之后两边可以分别追问，原会话的后续消息和草稿不受影响。

两条聊天共用同一项目目录，文件修改对双方都可见。创建分支不会创建 Git 分支或还原文件。新聊天默认请求批准，不复制原聊天的定时任务、目标或待审批操作。

## 给会话发语音

打开支持音频输入的模型后，在 MaiStudio 输入框下点击麦克风。停止后可以试听、取消或添加配文，再点发送。
录音过程中切换会话会丢弃正在录制的片段。已经停止的语音留在原会话草稿里。
也可以选择或拖入 WAV、MP3、M4A、WebM 或 Ogg 音频。发送时会把音频原件交给当前会话的模型。

在 MaiChat iPhone 的工作站会话中，点语音按钮，按住录音，松开发送，上滑取消。
桌面会把回执和结果发回这个会话。模型不支持音频时，先在电脑切换模型再重发。

## 添加图片、文件和文件夹

点击输入框的加号或按 ⌘U / Ctrl+U 多选附件，也可以拖入文件、粘贴截图。在“来源”里点击文件名可回到对应消息。图片直接发给模型，文档和文件夹使用本地路径引用。

助手回复中的项目内 Markdown 图片和当前会话新生成的图片会直接显示。点击图片或本地图片链接可在会话内查看大图。其他本地文件链接可打开常用文档，或在文件管理器中定位。历史消息仍引用项目原件，文件移走后预览会失效。

使用 MaiIM 时，在本机或本人手机发起的会话中新生成的图片会自动发给本人 MaiChat，无需再请求发送。手机发起的图片归入原任务，电脑发起的图片作为独立附件投递。支持独立图片历史的 MaiChat 服务端和客户端可在七天内恢复这两类图片。旧消息和普通 Markdown 链接不会触发上传。

连接 MaiChat 后，手机可向指定会话发图片或文件。点回复中图片下方的“发送到手机”或文件链接旁的手机图标，会直接发送给本人 MaiChat。AI 调用 studio_send_file 发送项目文件或本会话生成的图片时，无需电脑端操作。要手动选择其他文件，请用“加号 → 发送文件或图片到手机”。单个附件上限 20 MiB。详见[MaiIM 传输约定](docs/design/maistudio.md#maiim-c-sdk)。

## MaiStudio 数据和定时任务

MaiStudio 使用独立 SQLite 数据库，首次打开没有历史会话。Multi-AI Code 的工作区和 Codex 历史原样保留，不导入。
可在右侧「定时任务」点加号，或在会话里描述重复任务并确认。任务依赖桌面程序运行和登录，
结果保存在原会话。详见[消息存储和调度行为](docs/design/maistudio.md#30-消息存储)。

## 验证

```sh
npm run typecheck
npm run check:line-width
python3 scripts/test_fetch_maiim.py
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
跨仓回环测试另需 MaiChat 本地服务和 Swift 源码，如仓库位置不同，设置 `MAICHAT_REPO`。在构建 MaiStudio 后运行以下命令。

```sh
NODE_PATH="$PWD/.cache/maistudio/qa/node_modules" node scripts/test-studio-maichat.cjs
NODE_PATH="$PWD/.cache/maistudio/qa/node_modules" node scripts/test-studio-maichat.cjs --tencent
```

使用原生工作站回环时，先按 MaiChat 的 `MaiChat/MaiIM/README.md` 构建本机 QUIC 网关，
将 `MAIIM_TEST_GATEWAY` 指向可执行文件。以下测试使用临时 CA 和模拟账号。

```sh
node scripts/test-studio-session.mjs quic
node scripts/test-studio-session.mjs wss
node scripts/test-studio-session.mjs proxy
NODE_PATH="$PWD/.cache/maistudio/qa/node_modules" node scripts/test-studio-maichat.cjs --session=quic --voice --captionless
```

没有网关时可单独测试 WSS 和 CONNECT。桌面脚本未指定 `--session` 时保留旧回环夹具的验证。

安装 FFmpeg 后可在这两条命令末尾追加 `--voice`，用合成静音和虚拟麦克风验证手机原件和桌面录音，
并在本地 Responses 端点比对音频字节。该测试使用随内核列出的音频模型，完全在本机运行。

脚本在随机回环端口启动 MaiChat 的独立测试服务，用 Swift 读取桌面显示的二维码，
验证拒绝、重新扫码和设备登记。iOS 的实际编解码器生成会话列表请求和中文多行输入，
并解析桌面返回的回执、进度和最终结果。默认线路用两个独立的 Electron 实例验证第二台电脑上线、同账号协作、重登和原件回传。
`--tencent` 在独立测试进程中模拟腾讯 C2C 收发和原件下载，验证登录协商、消息过滤、回执和附件。
两条线路都模拟模型和对象存储。
不使用真实手机登录态，不会发送线上 IM，退出时清理独立测试目录。
