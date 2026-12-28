# MaiStudio 回复表格右边界和分隔线错位

2026-12-28 23:05 起，上海时间，macOS 27.2 arm64。基线 `deb828add`，运行中的
`/Applications/MaiStudio.app` 为 7.0.8，安装包和基线构建的样式均为 `index-DEdheTjy.css`。

在同一回复中显示“场景 / 处理方式”和“文件 / 职责”两张内容长度不同的两列表格，
展开和收起工作区，再缩窄窗口。预期表格铺满正文、与代码块两侧对齐，分隔线重合。

旧的 `.prose table` 只合并边框，由浏览器按内容定宽。隔离 Electron 加载现装样式，
1247 px 聊天区内两张样表分别宽 540 和 517 px，代码块宽 1129 px。
桌面回归的模拟回复也失败，两表右边界分别在 687.61 和 795.88 px，正文右边界为 1014 px。

修复 `603cb116e` 将表宽设为 100%，固定布局等分各列，沿用正文的长词换行。
`npm run build` 生成 `index-I1TfVojP.css`。同一隔离样例中，两表与代码块均宽 1129 px，
窄屏均宽 362 px，两表分隔线分别距左边 564 和 181 px。
`NODE_PATH="$PWD/.cache/maistudio/qa/node_modules" node scripts/test-studio-desktop.cjs`
完整通过，覆盖工作区开关、980 px 窗口、单元格溢出和原有链接、输入框对齐等检查。
本机截图在 `.cache/maistudio/probe-DC0L6g/chat.png`。使用本地模型替身，未替换现装、发布或验证 Windows。
