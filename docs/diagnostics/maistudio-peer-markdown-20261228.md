# 收到的协作回信直接显示 Markdown 标记

2026-12-28 23:48 上海时间，macOS 27.2 arm64，Electron 33.4.11。用户截图中
house-maichat 的表格竖线、粗体星号、提交号反引号和列表标记均按原文显示。
现场 /Applications/MaiStudio.app 为 7.0.8，未修改。隔离复现使用 7.0.9
发布提交 9c5391f1d，app.asar SHA-256 为
`52bb0a859fd2b408435c0597aa238bc353aaa6434daa7ffed2662ca55bc2cc94`。

在隔离 SQLite 中写入协作回信，内容包含三列表格、右对齐字节列、64 字符摘要、
加粗文本、行内代码、列表、网页及本地链接和外部图片。打开历史会话，分别将窗口调为
1512 和 780 px。期望回信显示与普通助手回复相同的排版，并保留协作者名称。
修复前两档均没有 table、strong、code 或 li 节点。普通回复的表格宽度规则没有参与渲染。

src/studio/index.tsx 的 Transcript 只有 assistant 分支调用 ReactMarkdown 和 remarkGfm，
peer 分支与右栏直接输出字符串。a5672b43c 将渲染和网页链接处理抽为 ReplyMarkdown，
由助手回复和协作回信共用。保留发送方、文件名和发出的请求原文。卡片正文恢复标准空白规则。

本地签名复验包位于 .cache/maistudio/publish709/peer-src/release/mac-arm64。
版本字段仍为 7.0.9，app.asar SHA-256 为
`325f1d7a2de9434ec2403bb2f741ecc6d03eaf2a4df8fa99692ddb982b7fbb89`。
两档均显示一张表、一个粗体、三处代码、两个列表项和一个网页链接，计算样式右对齐，
没有横向溢出。系统打开由测试拦截，本地链接不可点击，未加载外图。
scripts/test-studio-desktop.cjs 新增真实会话间回信测试，发送后及重启后分别检查聊天区和右栏，
完整 GUI PASS，类型和行宽检查通过。证据在同目录上级的 logs/peer-after2、logs/peer-ui2
及 peer-after-1512.png、peer-after-780.png。没有在 Windows 上验证该修复，未更新已发布安装包。
