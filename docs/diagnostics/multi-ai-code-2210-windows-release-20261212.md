# Multi-AI Code 2.2.10 Windows 发布验收（2026-12-12）

用户于北京时间 16:38 明确要求出包并发布 GitHub Release。本轮沿既有联合流程：Windows 执行者负责 EXE/ZIP 与实际验收，Mac 执行者负责 arm64 DMG、独立互核和统一发布。没有运行安装器、替换现装应用或修改用户账号。

## 固定身份与实际生产

- 宿主 `2.2.10`，实际 CLI `codex-cli 0.177.3+multi-ai.58a34cdec0`。
- 冻结父仓 `82bc967f259853d3464073b2cb33dd4b73263b43`。
- Codex 子仓 `48d1c431f93a225bde1fc25e5465637fe86b5071`；官方 stable 实际提交 `58a34cdec07973026e933ce8ee6d436df11d22b9`。
- Release `479314682`，tag `electron-20261212`；公开后 Latest 指向此 ID。
- 工作路径 `E:\OpenSource\multi-ai-code`；独立输出 `.cache/electron-20261212-win32-x64/`。
- Windows 11 家庭中文版 x64 / build26300，MSVC14.44，实际构建 Node24.14.0/npm11.9.0，Rust1.99.1；没有把其他机器的 Node22 或 profile 冒作本机。
- 源 release 配置：opt3、thin LTO、4 codegen units、line-tables-only、split-debuginfo=off、strip=false、2 jobs、incremental=0；实际最终 rustc 命令已保存。没有以环境覆盖 release profile。
- 固定 V8 152.2.0/rev90a65f，沿仓库 resolver 验证对应 Windows archive/binding 摘要后构建，未放宽 pin。

`cargo build --locked --release --bin codex --bin codex-code-mode-host` 实际成功，Cargo 耗时 **56m29s**。同一自动链紧接原始 PE 预检、官方 `scripts/build-aicli-codex.mjs` 复制/manifest、`npm run dist:win -- --publish never`，各步 exit0。没有把编译完成后的空闲误报为仍在构建。

提交只递增宿主三处版本并校准旧发布流程身份常量，依赖未变；JSON、两份 YAML、两个嵌入 Python 块检查通过。冻结源码 typecheck、line-width、IM521通过/1平台跳过、启动/原生打包9文件173项通过。子仓此前410项 Windows 定向断言是源码证据，不替代本节实际优化包验收。

## 实际安装包验收

安装器只用 7-Zip 静态提取。实际 ZIP 最后补齐与 staging/安装器一致的 Electron `resources/elevate.exe`；这不是 Codex 已禁用的 elevated sandbox helper，也没有运行该文件。最终三份 payload 全量重算一致：**657文件、1,018,532,318字节**。ZIP 补齐前后身份和原因均保留，正式哈希只取补齐后的容器。

最终 staging 和实际 ZIP 解压副本分别通过：

1. 完整 PE/延迟导入/包内 DLL 闭包预检，拒绝开发机 PATH 和仅系统安装 VC Runtime 的偶然满足；预检之后才启动程序。
2. 真实版号、源 manifest 与复制字节；六组 file-store 配置解析；实际 Electron33.4.11/ABI130/SQLite/node-pty 加载，使用隔离 home 和系统级裸 PATH。
3. 真实 GUI 登录页、生产 preload 版本 IPC、空 caller args 的默认宿主 PTY、实际包内内核路径/来源/隔离 home、`--no-daemon` 与三项当前登录入口。
4. Ctrl+C 仍保留复制用途、未发送 ETX；显式 `cc:kill` 受控关闭自己的终端，随后 GUI 自然 quit0，自有进程正常 drain，无救援强杀或残留。终端受控关闭不称为自然 CLI 退出。
5. 官方 Rust 客户端与独立 Node 客户端，分别调用每份实际包内 RELEASE helper，验证同 host 双 session、本地42/undefined/42、关闭及自然退出；不是 V1 JSON 冒烟。
6. 每份包内 CLI 的 tool0/tool7 环回模型夹具，检查完整工具生命周期、输出返回模拟模型、预期命令退出码与自然 Ctrl+C/内核0/进程回收。保留产品插件功能，公网依赖在本轮夹具进程中受限，不使用真实模型或付费请求。

Root 已亲自查看两份新 PNG：蓝色 M 图标、中文欢迎标题、账号输入框和禁用的登录按钮完整居中，无空白或损坏布局；未展示真实账号。两个截图 SHA256 均为 `96567f384c103451b02381715e75bbd8dc8e806cc016e48130de299cfea97914`。

当前官方 core DEV 测试程序 `codex_core-ab007d3017f6648e.exe` 的 SHA256 为 `dbd915bd679e7549b1835efccb696e2794865cba75ff5e3f046b6c62dc57ed39`；对应0177元数据版本、PE、编译回执 diff SHA 和提交 tree 均独立核对。它作为客户端验证实际包内 RELEASE helper，不被称作优化产品。

## 两个 QA 故障的证据与修正

首轮 `stage-verify` 退出1。实际新 CLI 返回0、正确版号，但 stderr 有 PATH aliases 保护告警。根因是旧隔离夹具把 `TEMP/TMP` 与 `CODEX_HOME` 设为同一目录，新版合理拒绝在系统临时目录内创建 helper。Root 用同一393714688B/`e7ea87a5…40f61`包内程序复现，再只把 TEMP/TMP 分到 sibling tmp：同程序返回0、准确版号、stderr空。只修 QA 环境，空 stderr/版本断言保留，产品未改。

envfix 重跑后 staging/ZIP 版本配置门禁通过；GUI 在应用启动前因127.0.0.1:19531绑定 EACCES 退出。Root 查到0.0.0.0:19531由系统 svchost PID6096监听（不是凭猜测称系统端口保留）。未停止服务或改排除范围；改为每次 GUI 启动前由 OS `bind(127.0.0.1,0)` 选择空闲端口，再保留原绑定检查和时限。portfix 全部12个运行命令通过，包体前后相同。

原始失败 JSON、日志、验证器备份和准备指纹全部保留。复用仅限同一2210第一轮成功的容器提取/core PE，在重新核验容器身份并全量重算三树后明确标记复用；没有借用229已验收报告。

## 正式 Windows 六项身份

| 文件 | 字节 | SHA256 |
|---|---:|---|
| MultiAICode-2.2.10-x64.exe | 259698868 | 5358aedfc3278f5d0b653dd39ae0405066000fc1334b3c69e817901f6e3d889d |
| MultiAICode-2.2.10-x64.exe.blockmap | 266257 | 310fe7375f762b70c7af22d1683e12b6c855f08ab3a1ce6c7feaf7357e12f31e |
| MultiAICode-2.2.10-x64.zip | 350041901 | 6d39cf184e35343bfae0a706341cfffc1c222ba01a41010c4938b5ecb48401fb |
| latest.yml | 350 | 20838cdb706b2c084dd32ce515852b53220831924ffb9932ae47caefcd7f6b6c |
| MultiAICode-2.2.10-win32-x64-verification.json | 2841925 | 38f5d3e4efdb40b5e935ddca85a61131f2f5a1a5f289b9a7daf83f9f376aafe8 |
| MultiAICode-2.2.10-win32-x64-SHA256SUMS.txt | 478 | e888dcca6a712c388961391f20f0316ed42fe883ac2c1c366881dab9490ae44c |

EXE 与两份应用程序实际文件版本2.2.10、Authenticode 状态均为 **NotSigned**。没有执行安装器以取得这些事实。

## 远端互核与公开回读

Windows 六项只上传指定新草稿，不使用 clobber；每次读取完整分页，保护既有 formal ID/名称/状态/大小/摘要，拒绝隐藏 starter、重复名称或 tag/target 漂移。六项均 uploaded，服务端摘要与原文件一致。Mac 独立实际下载 Windows 全六项，重算 SHA256、sums覆盖5和安装器 SHA512/size；原收据 SHA256 `1254b1e1c0256b7bad870271c0b64ed9d5aeec2071d8f6a6eceb57253a89a613`，各项全部通过。

Windows 独立取得 Mac 四小项和最终 verification 原字节，均与对方原清单及服务端匹配。Python完整DMG首条 GET 在600秒期限后保留27,262,976B前缀，不称为完成。新 Go `gh api` 对固定 asset869466356 做独立完整对象 GET：404.538秒、退出0、293994660字节；不复用本地/IM/分段拼装数据。重新计算完整 SHA256 `a8e585d14861482012cdbb4923c6d111d06d1dafc2ecfd97804a3988cb6c9307` 和 SHA512，均与实际 raw latest-mac.yml 匹配。Go来源证明未伪造 HTTP状态；已保留原Python失败及前缀。

实际 Mac 报告使用新版 Node gRPC 数组/会话/helper哈希/PID及外层进程事实，读取器按原始事实适配，不捏造旧字段。只读证据检查包含19实际exit0步骤、8项无超时/强清理/残留运行、签名/native/Mach-O/tool/GUI/两截图审阅；没有称 Windows 重新执行了 Mac 程序。上传/回读核验器的隐藏starter、全部11身份连续性、缺少SHA512/摘要、ETX证据缺失、IPC来源及实际Mac结构负例已先红后绿；Root实际运行相应离线测试，未把这些当产品修复。

最终严格分页为11项正式对象、全部uploaded、无part/starter；全部身份与通过的草稿基线绑定。两份实际sums覆盖4+5、两份raw updater及载荷 SHA512/size通过。双方通过后协调端于 **2026-12-12T10:17:40Z（北京时间18:17:40）**显式保留tag/target发布并设Latest。

Windows 随后独立无凭据公开 GET：Latest/id、draft=false/prerelease=false、tag peeled commit82bc、gitlink48d、两次完整分页11项与通过草稿的原ID/大小/摘要连续性、两份sums/两个更新配置/载荷证据、页面HTTP200全部通过。未用gh、token、cookie或环境代理。旧472437777/465897828/458049005/442021899的所有正式资产身份独立复读保持。

[正式 Release](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261212)。公开source82bc、child48d、tag与正式资产在本诊断提交后仍不改变。

## 警告、边界与保留记录

Rust保留core unused variable、app-server unused_mut和两个IM兼容函数dead_code警告；打包的chunk/signing诊断也完整保留，不称零警告。Mac为ad-hoc未公证；Windows NotSigned。未用真实账号、模型、付费任务或真实跨设备IM审批，未声称此前断流现场根因已经确定或被普遍修复。

发布产物、原始失败、报告和摘要留在 `.cache/release-2210-*` 及独立输出目录；未删除历史缓存或原有四项未跟踪数据。只用main完成限定的版本冻结和后续docs-only记录，没有运行安装器或替换用户现用程序。
