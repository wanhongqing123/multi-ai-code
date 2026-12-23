# MaiStudio 启动时 Codex 未登录仍能排队

2026-12-23，北京时间，Mac arm64，Electron 33.4.11，官方 Codex 0.179.0 开发内核。宿主基线 5e9c4e5ad，修复 7b62defe1，均位于 refactor/3.0。

## 操作与现场

在独立空白 CODEX_HOME 中完成 MaiStudio 测试登录，立刻打开已有会话并提交“你好”。期望先检查 Codex，需授权时只展示登录页。原体验程序位于 .cache/maistudio/experience-s8GJUQ，PID 85984，内核 PID 86023。现场会话 idle，没有 threadId，队列有一条待发。独立实窗重放同样看到工作台先挂载、主进程接受输入，稍后右上角出现登录按钮，队列仍为 1。

## 定位与修复

activate 先扩大窗口并发布会话，随后才异步 initialize 和 account/read。输入组件仅识别“登录 Codex”显示文案，处于“连接中”时仍可发送。Studio.input 在没有 server 时允许入队。修复后入口按账号状态控制，真实账号或明确不要求 OpenAI 授权的提供方通过检查后才挂载工作台、接入消息并开放操作。登录通知只触发重新查询。设置中显示实际 CODEX_HOME，目录按主账号和安装实例隔离，项目路径只在标题旁显示简称。

## 验证

- 相同“你好”操作返回拒绝，没有工作台、输入框或持久化排队项。实名授权由用户本人完成。
- scripts/test-studio-desktop.cjs 在未授权和回环提供方两条路径复测登录、侧栏、工作区、设置目录、同项目并行、协作、重启与工具回调。运行目录 .cache/maistudio/probe-YWAHUW。
- 类型检查、行宽和构建通过。全量 1193 通过，4 跳过。使用本机扫码与模型夹具，未验证真实浏览器授权、付费模型、生产 IM、Windows 和安装包。
- 旧体验进程退出后单独启动 .cache/maistudio/experience-login-jlg47A，使用新的临时测试身份目录，不搬运旧队列。主进程 94803，内核 94818，窗口显示“登录 Codex”。
