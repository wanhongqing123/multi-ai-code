# Antigravity 登录钥匙串提示和输入栏错位

2027-01-02 23:28 至 23:34，上海。macOS 27.2 arm64，现装进程
`/Applications/MaiStudio.app/Contents/MacOS/MaiStudio` 7.1.8，Homebrew agy 1.6.6。
源码基线 `9f2f29f64`。两项现象各有独立原因。

## 登录时找不到钥匙串

通过 MaiStudio 连接 Antigravity，浏览器显示 Google 登录成功后，macOS 提示找不到用于储存
antigravity 的钥匙串。预期登录凭据仅用于当前账号，且无系统重置提示。

原机只读对照。默认环境执行 `security default-keychain -d user` 返回系统登录钥匙串。
同一命令只把 HOME 改为该 MaiStudio 账号下的 antigravity 目录，返回
`A default keychain could not be found`。现装 app.asar 的 agentEnv 将 HOME 指向该独立目录。
CLI 由 MaiStudio 启动，工作目录与之吻合。agy changelog 提及钥匙串写入失败可回退文件存储。
截图显示两个助手在线，不能据此保证重启后仍能自动登录。

仅复现默认钥匙串查询差异，没有读取凭据、操作系统弹窗或执行真实登录。保留账号隔离和现有存储方式。
未修复该弹窗。排查时不要重置系统钥匙串或把多个账号的配置目录合并。

## 双助手输入栏

同时连接两个助手，打开空的 Antigravity 会话，观察发送键，再进入运行状态观察停止键。
预期与 Codex 一致，两个按钮都在工具栏右端。原布局将自动左边距放在 Codex 专用的
ModelPicker，去掉该组件后动作按钮紧挨左侧助手名。麦克风仅检查模型列表，漏掉了 ACP 握手的音频能力。

修复 `5117c8f83`。用独立工作树 .cache/maistudio/agy-status 的生产构建，
执行 `node_modules/.bin/electron --use-mock-keychain scripts/test-studio-composer.cjs`，
真实 Electron 渲染器与 preload 配合模拟的双助手快照。1512 像素宽时修复前发送键距工具栏右端
651.10 像素，修复后 0。900 像素宽时含长模型名，间距误差小于 1 像素。
两助手、两种宽度、发送与停止共 8 种组合通过。检查空会话图标和按钮文字，确认已移除重复的助手名称。

263 项测试、类型检查、行宽检查、生产构建、Mac 桌面回归通过。
隔离桌面测试使用同一 out、正式 Codex 0.179.0 和模拟服务。真实 agy 在未登录临时目录握手返回
audio=true。音频提交、模型名称使用模拟 ACP 对端验证。没有替换现装程序、测试真实 Google 推理或 Windows。

## 会话权限和模型选择缺失

2027-01-02 23:41 至 23:50，上海。同一台 Mac，现装进程仍是
`/Applications/MaiStudio.app/Contents/MacOS/MaiStudio` 7.1.8。
源码基线 `8a271e8b2`。选择 Antigravity 空会话，点击底栏权限和模型名称，
预期可以在首条消息前修改会话设置。基线只渲染两个静态 span，
运行时只提取模型名称，未接入会话配置接口。新增回归测试在读取设置时失败。

修复 `41186e846`。隔离工作树 `.cache/maistudio/agy-status` 执行生产构建，
用真实渲染器、preload、Studio 和本机 agy 1.6.6 通过隔离 IPC 测试窗口操作新建的空白会话。
界面选择计划模式，推理从高到低再回高，Gemini Helium 切换为 Gemini Hydrogen，
回到请求批准。各步均收到对应的原生配置回执。另用实际适配器切换并还原模型，调用原生分支，
子会话 ID 独立、默认审批，父会话保持计划模式。单独关闭再加载空会话时返回默认模式。
不重放旧授权。

类型、行宽、266 项测试和双宽度输入栏测试通过。相同 out 复制到 .cache/release-ui 后逐文件核对，
使用正式 Codex 及模拟服务执行 Mac 桌面回归通过。上下文用量、分支历史边界和越权选项拒绝
通过模拟 ACP 或单元测试覆盖。未发起真实模型推理、编辑或自动批准操作，未测试 Windows，
未替换现装程序。
