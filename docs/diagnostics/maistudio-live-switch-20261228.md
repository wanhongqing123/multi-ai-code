# 运行中修改 MaiStudio 模型与权限

2026-12-28 15:56 至 16:06，上海时间。macOS 27.2 arm64，Electron 33.4.11，内置 Codex 0.179.0（def35dcf1e）。

## 复现与原因

从 7.0.5 的独立副本打开测试会话，模拟模型收到首个请求后暂停返回。检查输入框的“模型和推理强度”与“审批方式”，预期能展开并选择。两个控件的 disabled 均为 true。放行只读工具后，同轮两次请求均为 gpt-6.3-astra、low。

源码基线 c70f5065c。src/studio/index.tsx 按 active(t) 禁用两个菜单，electron/studio/studio.ts 也拒绝活动期间的 configure 和 approvalMode。官方内核的 step_model_switching 默认关闭。turn/settings/update 可更新后续推理步骤和审批人，不支持重设正在运行的沙箱或处理已经发出的审批卡。

## 修复

dc283cc0b 开启内核实验能力，保留配置文件中的显式选择。将偏好和本轮状态分开，以当前任务和原生轮次为范围串行更新。滑条连续输入保留最后的选择，过期结果不能应用到新任务。内核拒绝或未确认时，显示下轮生效。开启或关闭完全访问沿用原有确认规则，下一轮才改变沙箱。已发出的请求保持原有设置。

## 本地验收

隔离的签名实包路径为 .cache/maistudio/live-switch-1228/src/release/mac-arm64/MaiStudio.app，仍使用测试版本号 7.0.5。app.asar SHA256 为 e387a1d62f134d7659adc784dcaf3f81a2ec397606a6bf381ee6d270dc47147a。使用本地模拟账号、模型接口和测试钥匙串，实际内核调用 Code Mode 工具，按请求检查模型、强度和命令回执。

- 首次请求为 gpt-6.3-astra、low。运行中改选 gpt-6.2-astra 后连续把强度调到最高、最低、最高。同轮第二次请求和下一轮请求均为 gpt-6.2-astra、max。首轮仅一次 turn/start。
- 运行中从请求批准切至帮我批准再切回，均收到确认。选择完全访问后仍显示本轮请求批准，下一轮参数为 never 与 dangerFullAccess。单测验证已有审批未自动回复。
- 显式关闭 step_model_switching 时，同轮仍用原模型，按钮显示下轮生效，下一轮改用所选模型。780 像素宽窗口验证两个菜单均可见。
- GUI 回归最初假设自定义模型也有二级菜单，实测目录外模型直接展开列表。修正测试入口并按冷启动请求超时等待真实模型调用后通过，未取消运行中菜单断言。全量自动测试 1320 项通过，4 项跳过。类型与行宽检查通过。

证据日志和窄窗截图保留于 .cache/maistudio/live-switch-1228。仅在 Mac 隔离环境验收，未验证 Windows 或真实云端模型，未替换已安装程序或发布。
