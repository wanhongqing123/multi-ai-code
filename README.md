# Multi-AI Code

本产品在 `multiaicode/main` 维护。MaiStudio 在 `maistudio/main` 维护。详见[产品主分支与 Codex 版本管理](docs/development/aicli-submodule-branch-policy.md)。

> 本地优先的 AI CLI 工作台，支持从 IM 远程操控本机 AICLI。桌面端围绕本地仓库驱动 `codex` / `claude` 开发；离开电脑时，用手机或另一端 IM 直接给这台机器的 AICLI 发任务、切模型、看 diff、收结果。

**核心是 IM + AICLI**：它不内置大模型，而是驱动 AI CLI 干活；每台机器登录一个 IM 身份，你把它当聊天联系人，发消息即可驱动它的当前 AICLI，结果清成 Markdown 回传。多台机器就是多个联系人，各自独立驱动。

> **`codex` 只用随应用打包的内置版本**（已做大量定制，不再兼容宿主机上自行安装的版本）；缺少内置二进制会直接报错、绝不回退宿主机版本。`claude` 仍使用你本机安装并登录的版本。

![远程 IM 客户端：多台机器作为联系人，AICLI 回传控制命令结果](docs/readme/qt-im-remote.png)

## IM 语音输入

授权好友在 MaiChat 发送语音时，Multi-AI Code 会将录音投递到该项目收到消息时的 Codex 会话。
模型须声明支持音频输入。旧版内核、其他终端或不支持语音的模型会收到明确提示。
支持 M4A、WAV、MP3、WebM、Ogg 和 Android 单声道或立体声 AAC-LC 录音。单条上限 20 MiB、20 分钟。
Android ADTS 只更换容器，保留原有 AAC 帧。录音缓存在本机账号目录的 `remote-im/voice` 下，
并随任务发给所选模型。下载链接不会进入模型提示词。

构建时运行 `npm run build:aicli` 生成与桌面端配套的内核。
构建脚本读取固定子模块提交，在临时副本应用 `scripts/patches/codex-im-voice.patch`。
内核清单记录原始提交、应用补丁后的源码树和补丁 SHA-256。子模块检出保持只读。

## IM 控制命令

MaiChat iOS、Android 或桌面客户端，以及通过 `imcli` 的 AICLI，均可给目标机器发消息。MaiChat 客户端、MaiAgent 与配套服务的源码位于独立的 [MaiChat 仓库](https://github.com/wanhongqing123/MaiChat)；双方沿用远程 IM 互操作协议。除直接发任务文本外：

| 命令 | 作用 |
| --- | --- |
| `/status` | 查看 AICLI 状态 |
| `/plan` · `/build` | 切换计划 / 执行模式 |
| `/models` · `/model <序号\|ID\|档位>` | 查看 / 切换模型或推理档位 |
| `/goal [目标\|clear\|pause\|resume]` | 管理 Goal |
| `/btw <任务>` | 起子 Agent 处理并回传 |
| `/diff [--stat] [路径]` | 发送未提交改动 |
| `/interrupt` · `/compact` · `/clear` | 中断 / 压缩 / 清空会话 |

> `codex` 支持全部命令；`claude` 仅任务注入 + `/status` + `/diff`。仅白名单联系人可下发，桌面端不执行远程 shell。

在 AICLI 中执行 `imcli send-capsule <好友ID>`，可将右上角的「时光胶囊」作为一份 Markdown 文件发送给指定好友。
命令行和弹窗的「时光胶囊」均导出当前账号在本机保存的全部 IM 会话历史，排除系统回执。弹窗默认预览最近 3,000 条记录。
**指定的好友会收到所有会话的历史。** 好友 ID 只指定收件人，发送人筛选和 `--project` 都不会缩小分享范围。
图片和文件沿用汇总中的引用或文件名，不额外上传原件。已清除或未同步到本机的消息不在导出范围内。

## 快速开始

```bash
npm install
npm run dev      # 开发启动
npm run build    # 构建
```

`codex` 用随应用打包的内置定制版——源码开发需先构建：`git submodule update --init --recursive && npm run build:aicli`（生成 `bin/aicli`），否则启动会报「未找到内置可执行文件」。`claude` 需本机安装并登录。数据按 IM 账号隔离存本机。

Multi-AI Code 安装包见本仓库的 [Releases](https://github.com/wanhongqing123/multi-ai-code/releases)（Electron tag `electron-<日期>`）。MaiChat 的源码和发布信息见 [MaiChat 仓库](https://github.com/wanhongqing123/MaiChat)。
