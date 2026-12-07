# Multi-AI Code 2.2.9 Windows 正式产物验收（2026-12-07）

**已发布：[Multi-AI Code 2.2.9](https://github.com/wanhongqing123/multi-ai-code/releases/tag/electron-20261207)。**
Windows 实包 14 项门禁、六资产上传、完整远端 Mac DMG 字节及独立公开回读均通过。
发布时间为 `2026-12-07T16:47:43Z`（北京时间 12 月 8 日 00:47:43），Latest 指向本轮 Release。
本文是发布后的 docs-only 记录；发布产品仍精确为下述 561/b268，不改变标签、产物或现运行 App。

## 来源、平台与复现

Windows x64 / MSVC 2022，宿主 2.2.9，Electron 33.4.11 / ABI 130。
父仓 main 为 `561b67d755f39cacb7b36780ae5f4a3ff6af460b`，
子仓/gitlink 为 `b2683c6df9387ec24230a28f0e9e3b1f886b8a3a`，
包内版本为 `codex-cli 0.174.0+multi-ai.2d42293d1d`。最终汇总前后均复核 HEAD、gitlink、tracked tree/index 清洁。

内核预编译启动时父仓仍是 `78303570d8038ee501154074b42de026f81f41ae`，子仓已固定 b268；
宿主版本/发布校准形成 561 后，官方入口复制与宿主打包使用 561/b268。**不把内核预编译父身份重标为 561。**
源码/raw-dev 验收也不替代本次实际优化包验收。

在 `third_party/aicli/codex/codex-rs` 的实际命令：

```text
cargo build --locked --release --bin codex --bin codex-code-mode-host
```

固定 Rust 1.99.1；V8 archive/binding 经 `scripts/resolve-codex-v8-env.py` 的 pin 校验。
`CARGO_BUILD_JOBS=2`、`CARGO_INCREMENTAL=0`、`RUST_MIN_STACK=8388608`。
清除继承的 `CARGO_PROFILE_*`、RUSTFLAGS、替代 target 和账号/宿主变量，使用源码 release profile：
thin LTO、4 codegen units、debug=`line-tables-only`、split-debuginfo=`off`、strip=false；
没有用 debug=0 覆盖 Windows 正式内核设置。Cargo 实际报告 **58m 58s**；receipt 起止为
北京时间 2026-12-07 22:37:00–23:36:01（含启动/记账开销），退出 0。

官方注册/复制使用 `node scripts/build-aicli-codex.mjs`，独立打包实际命令：

```text
node node_modules/electron-builder/out/cli/cli.js --win nsis zip --x64 --publish never --config.directories.output=E:/OpenSource/multi-ai-code/.cache/electron-20261207-win32-x64-561b67d7
```

本轮入口/证据在 `.cache/release-229-kernel.py`、`release-229-copy-kernel.py`、
`release-229-package.cmd`、`release-229-kernel-receipt.json`、`release-229-producer-state.json`，
以及对应 `kernel/copy-kernel/package.log`。四项源警告（unused variable、无须 mut、两项未用函数）及打包/签名消息保留并审阅，
未改源码掩盖日志。复现须使用新输出/证据路径，不能覆盖本轮成功、失败记录或已有 Release。

验收步骤：stage 与静态解包 EXE、最终 ZIP 全量比较；先验证两套实际包的 PE/DLL 与原生模块，
再在 stage 和 ZIP 各跑实际 GUI、官方 Core gRPC、独立 Node gRPC、工具成功 0/失败 7。
所有启动仅针对本轮 cache 副本、新 home/profile；安装器只作为 7za 输入，**从未执行安装器**。

## 产物及运行结果

输出根目录 `.cache/electron-20261207-win32-x64-561b67d7/`。
若 ZIP 缺少 NSIS 后加的 `resources/elevate.exe`，只追加 stage 的同一字节再解包。
`win-unpacked`、`zip-actual-extracted`、`installer-static-extracted` 当前全量一致：
**657 个文件、1,005,634,837 字节**，路径/size/SHA256 清单摘要
`3200ffe7e8087b3edbcfec9e9c563fee88528488af951b2ce05612b7a6639eda`；容器解包期间身份不变。

两套包各有 205 项检查、9 个运行探针通过：普通/delay import 无 missing DLL，无仅靠开发 PATH 的 VC runtime；
实际包内 Electron 加载 better-sqlite3 3.49.2、node-pty、koffi 3.1.5、TRTC SDK。
这不等于真实远程桌面/控制会话已经跑通。

最新 GUI 证据仅使用 `release-229-stage-ui-final.json`、`release-229-zip-ui-final.json`。
根执行者亲自查看两份 `*-ui-final.png`，renderer 正常显示登录页、账号输入与禁用的登录按钮；
两图 SHA256 同为 `96567f384c103451b02381715e75bbd8dc8e806cc016e48130de299cfea97914`。未渲染已登录主终端。
每套三条真实 ConPTY 会话验证 marker、准确 `--version`、默认裸 `codex` 选中实际包及隔离 home、
三项准确登录菜单；单次 Ctrl+C 保持复制保护，随后明确请求 `cc:kill`。
明确关闭接受 0 或 Windows STATUS_CONTROL_C_EXIT，**不宣称默认宿主 CLI 自然响应 Ctrl+C 退出**。
两 App 均退出 0，零强制终止、零自有剩余；观察文件与源码前后身份不变。

Core 使用新 0.174 测试 EXE，明确将 `CARGO_BIN_EXE_codex-code-mode-host` 指向本次包内 helper，
先核对精确测试列表再运行两个精确用例；Windows 未另行断言共享进程启动次数。
独立 Node 的 HTTP/2 gRPC over stdio、实际 V8 返回 **42 / undefined / 42**，
验证双会话隔离、关闭首会话后第二会话可继续。运行前分配私有 job，均无强制清理、零自有剩余。
连接关闭与 stdin EOF 共同先于 helper 正常退出，未证明 EOF 是唯一因果机制。

工具 0/7 四例均通过：每例 6 个事件（started、4 个 live delta、completed）、连续序号 0–5、
item/thread/turn/reply/task 与 status/exitCode 完整一致，全部最终输出逐字回到本地假 Responses 服务；
内核自然退出 0、PID 回收、私有 job 空且无强制清理。fixture 用自有 loopback 拒绝代理阻断公共
plugin/metadata egress，未停用产品插件功能；PowerShell 5.1 仅为此 fixture 的 shell 条件。
该证明不覆盖默认公共插件网络或真实账号模型路径。

TUI 登录菜单预算仍为 **45 秒**；Core 每例 45 秒、Node 外层 45 秒/内部 30 秒、
工具外层 120 秒/内部 100 秒未增加。GUI 后代仅把既有 **12×250ms sleep 预算**前移至 rescue 前，
无第二个 drain 窗口；CIM 查询另计。最终 stage 的 5 个 Git/conhost 后代自然退出，
7 次 poll 的实际观察区间为 23:52:55.306–23:53:01.032；ZIP 初查时已无剩余。
不把该 5.726 秒区间冒称为严格 3 秒墙钟预算。

安装器、stage/ZIP 宿主 PE 的 FileVersion 为 2.2.9，Authenticode 全部为 **NotSigned**。
本轮未安装、替换或停止现运行旧 App；根执行者记录的旧 App **PID 49188** 保持不动。
没有真实账号登录、真实 IM 端到端、公共/付费模型请求，没有干净 Windows VM/更多 OS 矩阵；
本记录不宣称 macOS 验收通过或用户现运行的旧程序已更新。

| 实际二进制（包内三项 stage/ZIP 一致） | 字节 | SHA256 |
| --- | ---: | --- |
| Multi-AI Code.exe | 188806144 | `105736b4bb6f35644050dc1311f117361155d3d1db79d4992f85f4d79b1e557c` |
| codex.exe | 380874752 | `06c084e3d6928f6326547596b6497b9f136bf094c263472846ca6f66c773d7f8` |
| codex-code-mode-host.exe | 68913664 | `c48e3d4c1c68ef9a5fdac4fd357bd1220134c77856cfed7cf64f442a74e788b6` |
| codex_core-5418f92e5bf2b3ac.exe（测试） | 338473984 | `bd7e346600d09f1889f55619485bae5c74290b01195961d471155647f8a0317e` |

## QA 失败证据与窄修正

以下均未通过改产品、放宽语义断言、提高超时或改写原失败为成功来处理。
安装包产出后的 QA 修正均用同一正式包字节及新证据重跑通过；构建调度/编码预检保留其未进入运行阶段的失败。

| 保留证据（均在 .cache） | 已证实原因与修正 |
| --- | --- |
| `release-229-producer-dispatch-failed.json`、`release-229-copy-kernel-dispatch-failed.log` | cmd 将相对正斜杠执行路径解析为 `.cache` 命令，复制未启动；改为明确批处理/绝对入口，仅续跑 copy/package，不重跑已成功 Rust/PE。 |
| `release-229-actual-qa-resume-encoding-preflight-failed.log` | 默认 GBK 读 UTF-8 JSON 出现 UnicodeDecodeError；只明确 QA JSON 编码，失败发生在运行 gate 前。 |
| `release-229-stage-ui.json/png`、`release-229-ui-terminal-normalization-test.mjs` | 实际准确版本/三菜单已在原始输出；ConPTY CSI 1 C 是词间空格，stripVT 却连接单词。仅把实际 CUF 映射为空格后剥离控制码，准确标签/版本、45 秒与关闭断言不变。原失败 PTY fallback 不算验收通过。 |
| `release-229-stage-grpc-core-bom-preflight-failed.log` | context JSON 原始 UTF-8 BOM 被普通 utf-8 解析拒绝，未启动 Core/runtime；只支持 utf-8-sig/带 BOM UTF-16 读取，不改 context 字节。 |
| `release-229-stage-tool-success.json` | 授权快照引用 mutable history，后续 poll 将 259/active 改为 0/exited，破坏与 fixture 所读文件的严格相等。只 deepcopy 观察时快照；严格 equality、真实 TUI handle、Git 全退出证明及 fixture 字节不变。通过记录为 `release-229-stage-tool-success-rerun.json`。 |
| `release-229-zip-ui.json/png` | 菜单、复制保护、明确关闭和 App 退出 0 已通过；QA 先立即杀 5 后代、后 drain。只把原等待前移、补 full before/after rows；任何强制清理仍失败。最终两 GUI 均重跑，未沿用旧 harness hash 的 stage 成功记录。 |

汇总器另按实际 receipt 校准五字段 `expectedVersions`（含 lockedElectron），未改 PE/native gate 或其 JSON。
新索引 `.cache/release-229-finalize-input.json` 绑定以下 **14 项 gate 与 2 份 Node envelope**；
Node client 的 ok 不单独替代其 envelope 的 source/identity/job/cleanup 证明。

| 角色 | .cache 下证据 | 字节 | SHA256 |
| --- | --- | ---: | --- |
| stagePackage | `release-229-stage-verify.json` | 370606 | `b77a6b125ce9e42438654e8a7613084c7275921a2752cfb20dbabf9663d3e621` |
| stageGui | `release-229-stage-ui-final.json` | 42750 | `337aa14460a8fdcde4c76ef35f1e483f59f9c9e3922cd3cdce12f335c88fdcf2` |
| stageGrpcCore | `release-229-stage-grpc-core.json` | 18278 | `e699b9c52c99339554815f60f5e9d8be02828c65f1ef505f3162128bb3d8101b` |
| stageGrpcNode | `release-229-stage-grpc-node.json` | 1045 | `46d3e0d19cf0ce8a9284dd2550f1f234414f9b0d31fb785e82f0aa0c3fc8945d` |
| stageGrpcNodeEnvelope | `release-229-stage-grpc-node.json.envelope.json` | 13084 | `a500f00dd64839013008629284608386a05fae7f959ad5cdca222684e0030cd9` |
| stageToolSuccess | `release-229-stage-tool-success-rerun.json` | 441468 | `43a1ffcbde72783cd10687f960ca45d40de5df3b49e1001ee2472c821f7b4ede` |
| stageToolFailure | `release-229-stage-tool-failure.json` | 441284 | `3e41a7c2ea67761502590be8d13a9b920486879a73ef60f37ea099e4cc507d9f` |
| zipPackage | `release-229-zip-verify.json` | 373106 | `64a45e52adfc4380f5258a1e97036945c8363a10685027fbe0ec1b651f0ee2ca` |
| zipGui | `release-229-zip-ui-final.json` | 42033 | `9eedf7f521101e78de14943615924d5040c15b78cf02439166f9f59c84a65d5b` |
| zipGrpcCore | `release-229-zip-grpc-core.json` | 18311 | `3e958e365040058f9b00e4bca5bbf25df1155c3a0176f2484949d37ed1b42bb1` |
| zipGrpcNode | `release-229-zip-grpc-node.json` | 1052 | `dc6ca3ddd7eb7a250142c687d63b6b8e3e39c21050efa16af0d030cf54928532` |
| zipGrpcNodeEnvelope | `release-229-zip-grpc-node.json.envelope.json` | 13131 | `b0694ad79bb70adf2edefef7fdf2ba2c035208576a2059f574ee8b3c98c64f54` |
| zipToolSuccess | `release-229-zip-tool-success.json` | 450768 | `17e1e247bfad3acfb40111e1daa5dee639cb39607d2226a03d9590b619d16b0a` |
| zipToolFailure | `release-229-zip-tool-failure.json` | 450830 | `3cc3b3f90dfa68f1bdfc70d6717471aadd472e7fbcdd08ad359701de5093d5c4` |
| installerPayload | `release-229-installer-payload.json` | 903 | `f5a3a60c3dee5d724da3fe2390f2b6549294a2e0efcd502473b5ec883818cb7f` |
| zipPayload | `release-229-zip-payload.json` | 801 | `8a4d15426b9f39daffea227d776f401bf2fbdd9510d1c0ba536d541914823b81` |

## 六项 Windows 资产

确切值来自 `.cache/release-229-upload-manifest.json`，全部位于上述 output 根目录。
最终 verification 状态 passed，生成于北京时间 2026-12-07 23:54:59；
汇总器重新核对 14 项、人工截图审阅、当前三份全量 payload、源码及各二进制身份。
`latest.yml` 的版本、basename、size、实际安装器 SHA512 已重算匹配。
SUMS 精确覆盖四项原始资产与 verification 五项，不引用自身；manifest 再绑定含 SUMS 的六项。
这些本机文件身份本身不构成上传/发布证明。

| 资产名 | 字节 | SHA256 |
| --- | ---: | --- |
| MultiAICode-2.2.9-x64.exe | 256622552 | `a59a20503754ed73c5df0240ad5eb85a494d137a78e1fa8baaee3447f5a0b01e` |
| MultiAICode-2.2.9-x64.exe.blockmap | 264572 | `da3490b643d151fcad113416e516dea17d36999d8201f6ef95b985291ea48ddc` |
| MultiAICode-2.2.9-x64.zip | 346150085 | `db80968d63e39ef3df5a1adcf76775b3899dc3dd237323bae48059203e4e2d80` |
| latest.yml | 347 | `42c022877b13a1d08902226e64b0619ea651715aa73a7ef27a81dc8a1ff76784` |
| MultiAICode-2.2.9-win32-x64-verification.json | 2882108 | `dda23c0838bf3cb21b86f38f777bea337e41c4bdc5de3c52da3008a5a1516da6` |
| MultiAICode-2.2.9-win32-x64-SHA256SUMS.txt | 474 | `e1d98f25aabba163ef7b48fa68e2c913ff18b03466d00407132af0ac5bb725be` |

## 上传、传输恢复与公开回读

仅向新 Release `472437777` / `electron-20261207` 上传。Windows 六项逐项在上传前后
重算本地 SHA，并独立 API 回读 `draft=true`、target 561、uploaded/size/digest；
没有 clobber、删除或发布旧资产。成功回执为 `.cache/release-229-upload-receipt.json`。
Windows 资产 ID 依上表顺序为 `846290654`、`846302423`、`846304588`、
`846318585`、`846320406`、`846323921`。Mac 端另对 Windows 六项全原字节下载复核通过，
包含安装器实际 SHA512、SUMS 五项覆盖和更新配置。

Mac 完整包的跨端传输保留了以下可检索事实，均未改已验产品字节：

- 原完整 IM 文件被 SDK code 2402 拒绝（超过 100M）。普通文件外层 15 秒超时未取消底层上传，
  七个小分段在发送侧超时后仍全部实际送达；接收侧逐段按 size/SHA 确认，未按“受理”冒充交付。
  草稿原有 11 个 GitHub 分段与七个 IM 分段按 18 项 manifest 校验拼合，完整
  `290924440 B / SHA256 2409b43df8bafaeb27931d7972d6aedc19918a81dbf6acf6a85c56632f28a2ec`，
  SHA512 同时匹配原包与 `latest-mac.yml`。
- 正文/name-only PATCH 后 tag 从约定值变为临时 untagged 值；独立身份门禁拦住上传，
  协调端仅按 ID 恢复 tag，target 与资产身份不变。发布 PATCH 显式保留 tag/target。
- 分页资产接口发现旧失败占位 `846114708`：starter、digest=null、创建于 15:17:12Z。
  Release 内嵌 assets 没列它，不能用内嵌列表证明完整性。协调端只删除该失败占位，
  Windows 随后补传完整 DMG 为 `846411066`，uploaded/size/digest 完全匹配；
  最后仅按原已知 ID 删除本轮 11 个临时分段，所有 11 正式资产不变。

完整 DMG 上传回执为 `.cache/release-229-mac-dmg-upload-receipt.json`；拼合输入证明为
`release-229-mac-im/assembly-receipt-final.json`。本地拼合文件没有被用来冒充后续远端下载。
实际远端 GET 达到原 600 秒网络上限时保存了 `260767744 B`，只停止本次诊断的盲目整包重试；
未终止产品 App/kernel。再请求精确 HTTP 206
`bytes 260767744-290924439/290924440`，先核 Content-Range 再读取 `30156696 B` 尾段。
仅拼接远端前缀与远端尾段，完整 SHA256/SHA512 通过，前后分页 11 项身份保持。
回读文件在 `.cache/release-229-mac-readback/MultiAICode-2.2.9-arm64.dmg`，
严格范围证明为 `tail-recovery-20261207T164447-c00278ca/receipt.json`；
完整 Mac 五项回读汇总 `readback-report-03.json` 通过，SUMS 精确覆盖四项。

发布后根执行者另完成无 GitHub token/cookie 的公开读取：

- `draft=false`、`prerelease=false`、Latest 为本 Release；实际 tag commit 为完整 561，
  三层 tree 的 gitlink 为 mode 160000 / commit b268。
- 完整分页资产接口精确 11 项 uploaded，无 starter、part、重复 ID/name 或额外对象；
  Windows 六项与本地已上传 manifest 一致，Mac 五项与原包身份一致。
- 两平台 SUMS 实际公开下载字节/SHA 与 API 匹配，精确覆盖 Windows 五项 / Mac 四项；
  两份公开 raw updater YAML 的版本、basename、size、SHA512 与对应已验大包一致。
  Mac SHA512 从此前真实远端下载文件重算；此公开小文件检查未再次下载大包。
- 公开 Release 页面 HTTP 200。

直连公开 CDN 的 URLError 不完整记录分别保留于
`release-229-public-readback-direct-first-incomplete.json`、`release-229-public-readback.json`、
`release-229-public-readback-final.json`，它们不算成功。最终仅在诊断进程中使用已有、无凭据的
loopback HTTP proxy 路由，仍不传 GitHub auth/cookie、不继承 proxy userinfo、不改全局配置；
每个 GET 至多三次 transport 尝试，HTTP/逻辑不一致仍直接失败。
原 updater parser 的文件字节保持不变，没有重写已上传 verification。
成功公开报告为 `.cache/release-229-public-readback-proxy.json`（`ok=true`，
完成 `2026-12-07T16:55:48.376268Z`），原始请求、分页和覆盖证据均在报告内。
该路由事实不证明 Apollo 截图的代理或网络根因。

| 本地完整回执 | SHA256 |
| --- | --- |
| `release-229-upload-receipt.json` | `d04929bbb2c0502ec5dddabad4f6a41f9242274325e92e78ad3c7b0161497a27` |
| `release-229-mac-dmg-upload-receipt.json` | `cefb6a0afdd76c815bcc9033af9d096e71a773fb439835ef655dc43060607316` |
| `release-229-public-readback-proxy.json` | `e2b102f8ff4af35d273651caf3e01b4b7417b123b8cbddfb0eb51ad948f4884a` |

现用 `D:\Program Files\Multi-AI Code\Multi-AI Code.exe` / PID 49188 仍为原 2.2.6 实例，
本轮没有运行安装器、替换或重启它。原有 MaiAgent/、MaiChat/ 和未跟踪旧诊断均保留。

## Apollo 断流边界

Apollo/远程 Mac 现场的 `stream disconnected before completion: error sending request`
**具体根因仍未确认**：未取得该现场真实进程版本与底层错误链，
通用 Stream 包装无法区分代理/TLS、连接阶段或服务拒绝；本次本地实际包通过不等于现场已重现/修复。

[源码诊断](codex-release-0174-integration-20261207.md#断流截图与官方修复) 记录确认
[#62742](https://github.com/openai/codex/pull/62742)（写缓冲压力下 pong）、
[#62749](https://github.com/openai/codex/pull/62749)（保留写失败后的服务端拒绝）、
[#62771](https://github.com/openai/codex/pull/62771)（上传阻塞时继续驱动输入）进入正式 0.174，
并保留 [#64923](https://github.com/openai/codex/pull/64923) 的 WS→HTTP 错误诊断参考。
当前 fork 对应四个官方定向回归通过，仅是机制/回归证明，不能替代现场因果证据。
源码侧 338 项 native 通过（55 条 fixture leaky 警告）、IM 521 通过/1 跳过、启动 195 通过单独记账，
不混作实际包验收，不宣称完整上游测试或真实账号链路通过。
