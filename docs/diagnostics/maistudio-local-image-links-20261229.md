# MaiStudio 回复中的本地设计图只显示文字

2026-12-29 15:20，macOS arm64，MaiStudio 7.1.1，提交 b8cbad3fe。
现装 /Applications/MaiStudio.app 与隔离复测副本的 app.asar SHA-256 均为
`fcd9e0d21d0dae0b1726a76a1ef84e2ceffd3546cfb628417e49f87c3aea8537`。

## 操作与观察

在项目下放置真实 PNG，在助手回复中插入 Markdown 图片和文字链接，目标均为
`.cache/maistudio/design/collaboration.png`。预期看到图片或可打开原图的入口。
在隔离账号下回放同样的相对路径，图片说明和两个链接标题均渲染为 span。
点击三处没有打开请求，也没有页面跳转。对照的三个网页链接正常生成，点击和回车通过。
系统打开调用由测试替身记录，未访问外站。

## 两个独立环节

- `src/studio/index.tsx` 的 replyComponents 只取图片 alt。
  `electron/util/externalUrl.ts` 的 replyWebUrl 仅接受符合校验的 HTTP(S) 网址。
  工作区相对路径不会生成链接，也不会随 Markdown 上传。
- 本机记录显示随后调用的 studio_send_file 返回“用户已取消”。
  `electron/studio/studio.ts` 的 share 在未取得选择结果时直接返回，
  未调用附件上传。该结果不能证明是谁关闭了选择器。
  `electron/studio/main.ts` 仅提示建议文件名，仍需桌面选择。
  `phoneFiles.ts` 将附件接收方固定为当前账号手机。

## 修复和复测

修复提交 `9105ee2e36`。主进程把项目内目标与原会话已完成的助手消息对应，解析真实路径，按需读取图片。
常用文档和图片交给系统默认应用，其他格式在文件管理器中定位。
分享入口和工具保留项目子目录，核对目标后发送确认时读取的原件。手动选择入口保留。

15:30 至 15:32 在 Mac 隔离目录 `.cache/maistudio/reply-1229/test/MaiStudio.app`
复用 7.1.1 已验内核和原生桥，本地签名，版本字段未变。
app.asar SHA-256 为 `2ffebdb1af9d334553e482d830ee60a5cd228f04c09e85215d0843bca7951b62`。
同一份 1536 × 1024 图片和历史 Markdown 复测显示原图，点击放大、Escape 关闭，
中文空格文件名、项目内 file URI 和两个原图链接均进入正确的系统打开调用。
窄窗下图片 590 像素，正文区 648 像素，底部跟随正常。系统打开操作和确认对话框使用测试替身。

真实 MaiIM 原生桥和隔离 QUIC 服务实测，预览、取消均无上传。确认后只有一次上传授权，
未再打开文件选择器，附件消息含 file_id，手机模拟端单独申请读取并下载。
Swift 文件信封解码通过，原件 1,203,162 字节逐字节相同。
截图在同一测试目录的上一级 preview.png、zoom.png，传输日志为 final-live。
全库测试 1,355 项通过，4 项跳过，类型检查、桌面 GUI 回归通过。
行宽检查仍有 4 行超过 120 字符，逐行核对与修复前相同。

未连接生产 OSS、真实手机或 Windows，未替换用户现装程序。
