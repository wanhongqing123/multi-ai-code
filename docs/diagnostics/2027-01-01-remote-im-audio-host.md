# 腾讯 IM 语音媒体地址校验

北京时间 2027-01-01，macOS arm64，Multi-AI Code 7.0.4，multiaicode/main 基线 2fd728366。

- 操作是在 iPhone 直聊向本机 Codex 发送 2 秒原声，预期接收端能下载真正的语音附件。手机显示“语音下载地址无效”。接收记录确认先收到语音，随后回发错误。手机在同秒内的显示排序由 MaiChat 另行修复。
- electron/remote-im/audioCache.ts 在调用下载器之前拒绝 URL。现用 lite-chat SDK 的富媒体域名包含 rich.my-imcloud.com 和 imrich.qcloud.com。构造前者的 HTTPS 测试地址，修改前复现同文案，5 个用例中 1 项失败。原始带签名地址未入库，不能证明该次请求的确切域名。
- 仅添加 rich.my-imcloud.com 精确匹配。保持既有腾讯域名、HTTPS、非默认端口和用户信息拒绝、禁止重定向及凭据、内容格式和大小校验。对两个正式域、相似域、其他子域、HTTP、带用户信息和端口的地址补充验证。
- 两个定向测试文件 54 项通过，npm run test:remote-im 为 544 项通过、2 项跳过。npm run typecheck、npm run build 通过。用例使用内存响应，未访问用户媒体地址。未替换 /Applications 内正在运行的应用，未验证本次真实消息的重新接收。
