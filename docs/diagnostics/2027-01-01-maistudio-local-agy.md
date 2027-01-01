# Antigravity CLI 已安装仍提示安装

2027-01-01 21:07（上海），macOS 27.2 arm64。现装进程为
`/Applications/MaiStudio.app/Contents/MacOS/MaiStudio` 7.1.6。源码基线 `303e04f84`，修复 `e7a6a7eef`。

## 复现与证据

Homebrew 安装 agy 1.6.6，MaiStudio 账号下没有专用 CLI 包。打开工作台，预期只需「连接」，
实际提示「安装并连接」。侧栏和助手卡片下方同时出现「新建会话」。

现装 app.asar 的 out/main/main.js 和基线 electron/studio/google.ts 均只检查
1.6.2-5702762789470208 的 cli.tar.gz。临时目录调用 GoogleConnection.connect(false)
得到 installed=false。/opt/homebrew/bin/agy 指向 Homebrew 包装脚本，相邻的实际程序有 Google 签名，
且支持 acp --process-per-session。

## 修复与验证

没有专用包时解析常用路径，核验实际程序签名后复用 CLI。保持独立账号目录。
同一临时目录探针在修复后得到 installed=true、idle，无下载，真实 ACP 初始化完成，未登录。
隔离构建位于 .cache/maistudio/agy-status/out。运行
`STUDIO_TEST_LOCAL_AGY=1 node scripts/test-studio-desktop.cjs`，
确认工作台显示「连接」，中央按钮消失，侧栏和折叠后的顶部加号都可创建会话。
254 项测试通过，覆盖未安装、安装被移除、签名不符和关闭账号。
未替换现装程序，未完成真实 Google 浏览器授权，未验证 Windows 实机。
