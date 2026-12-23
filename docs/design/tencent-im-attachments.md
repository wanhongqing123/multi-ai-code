# 腾讯 IM 附件约定

MaiChat、Multi-AI Code 与 MaiStudio 共用这份业务约定。每次修改都须同步更新三端并联调。无需支持新旧版本混用。

## 普通会话

沿用腾讯 C2C 原生消息，`cloudCustomData` 使用 UTF-8 JSON，`namespace` 为 `multi-ai-code`，`version` 为 2，`origin` 为 `human` 或 `machine`。可选的 `attachment` 描述附件的类型、文件名和字节数。已有的引用、审批和 Diff 字段保持独立。普通文件超出描述范围时仍可走原有文件传输，省略描述。普通文件元素要按原图展示，必须同时满足类型为 `image`、名称与原生元素一致、长度与原生元素一致。不得重复交给文件和图片两条处理路径。

## 定向会话

原图和文件都使用单个腾讯 C2C 文件元素 `TIMFileElem`。原始字节交给 SDK，`cloudCustomData` 最多 1000 字节。手机发向桌面的示例。

```json
{
  "namespace": "multi-ai-code",
  "version": 2,
  "origin": "human",
  "attachment": { "kind": "image", "name": "图.png", "size": 123 },
  "studio": {
    "ns": "maistudio.session",
    "v": 1,
    "id": "request-123",
    "kind": "input",
    "from": { "device": "owner", "session": "inbox" },
    "to": { "device": "mac", "session": "session-1" },
    "text": "请查看图片"
  }
}
```

- 每条消息一个非空附件，上限 20 MiB。文件名必须是安全的单一名称，最多 180 个 UTF-8 字节。PNG、JPEG、GIF、WebP 可标为 `image`，其他内容按 `file` 传输。名称和长度必须匹配原生元素。消息中不写入本地路径、下载地址或凭据。
- 存在 `studio` 字段的消息由 MaiStudio 会话独占。Multi-AI Code 即使收到无效地址，也不得将其交给当前项目。接收方核对 SDK 收发账号、授权设备、目标会话及请求 ID 后再处理内容。手机说明文字为空时补充“请查看图片”或“请查看文件”。
- 桌面发往手机时使用 `origin=machine`、`studio.kind=attachment`，发送地址是本机设备与会话，接收地址是 `owner/inbox`。来自手机任务的附件携带原请求的 `replyTo`，本机主动分享时省略。附件不代表任务结束，最终状态仍由 `result` 或 `error` 决定。
- 联调覆盖普通图文、文件原图识别、定向附件与普通路由隔离、重复投递、图片和文档进入指定会话、桌面分享原图以及手机解码。使用隔离身份和本地模型即可检查编解码，真实腾讯上传下载另需有效的测试应用和账号。
