# MaiStudio alpha.4 首次打开被 macOS 拦截

2026-12-27 北京时间，macOS arm64。GitHub 验收预发布 `maistudio-v3.0.0-alpha.4`，
构建提交 `82d755c8bee5b568e9c241993c7d3730c7680c14`，发行记录 `498723632`。
从公开链接获取的 DMG 为 241725810 字节，
SHA-256 为 `15e8c4e1c7a8534b4ee8670319b7a3b603371c98d88650e082f5b3f41568a50b`。

## 复现和核对

从 GitHub 下载 DMG，把 MaiStudio 拷入“应用程序”，首次打开。用户截图显示 Apple 无法验证应用是否含有恶意软件。
预期通过系统的开发者身份和公证检查。用下列只读命令分别检查安装件和发布镜像中的应用。

```sh
codesign --verify --deep --strict /Applications/MaiStudio.app
codesign -dv --verbose=4 /Applications/MaiStudio.app
spctl --assess --type execute -vv /Applications/MaiStudio.app
xcrun stapler validate /Applications/MaiStudio.app
```

- 02:37 现场安装的 MaiStudio 3.0.0-alpha.4 与 DMG 复制件的 CDHash 均为
  `e94a47d4b4311275e1089b16250737402392f037`，两份 app.asar 逐字节一致。
  两处代码签名严格校验通过，两处 Gatekeeper 均拒绝，原因为 `Unnotarized Developer ID`。
- 同机 MaiChat 7.1.13 签名严格校验通过，系统认可 `Notarized Developer ID`。
  两个已安装的应用都保留了下载隔离属性，两个 App 自身均未装订票据。
  单独检查 App 内是否装订票据无法判定开发者是否已提交公证。
- 该版 package.json 的 build.mac.notarize 为 false。打包日志明确跳过了公证。
  签名和镜像完整性验证没有覆盖公证。设置及系统检查结果见
  [Apple 官方说明](https://support.apple.com/zh-cn/102445)。

## 处置边界

诊断时未关闭系统保护，未删除隔离属性，未替换应用。修复路径是提交经过核对的签名镜像，
等待 Apple 接受并核查审核日志，然后重新评估现装应用。如需离线验证，可在副本装订票据，
对新镜像重新生成校验清单。装订会改变文件摘要，不能沿用原 DMG 摘要。
