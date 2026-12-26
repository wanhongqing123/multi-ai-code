import { existsSync, statSync } from 'fs'
import { join, resolve } from 'path'
import { buildWithVoiceBridge } from './prepare-codex-voice.mjs'
import {
  binaryName,
  capture,
  copyExecutable,
  platformArch,
  repoRoot,
  requireCommand,
  assertExecutableRuns,
  requireDir,
  resolvePythonCommand,
  run,
  rustTargetForPlatform,
  stripReleaseExecutable,
  requireVersion,
  writeManifestEntry
} from './aicli-build-utils.mjs'

// A linked worktree may share an existing read-only submodule of the same revision.
const codexRoot = resolve(process.env.MULTI_AI_CODE_CODEX_SOURCE || join(repoRoot, 'third_party/aicli/codex'))
const codexRsRoot = join(codexRoot, 'codex-rs')
const platform = platformArch()
const outputDir = join(repoRoot, 'bin', 'aicli', 'codex', platform)

// Codex 二进制登记表：**全集**在这里列全，再用 bundled 决定这次打不打包。
//
// 以前这里是手写的两个名字，漏掉的东西无从发现——d31546e「FIX: 打包 Codex Code Mode host」
// 修的就是同一类问题（一个 helper 没被打包），但只补了当时注意到的那一个，没有回头把
// [[bin]] 目标数一遍，于是一个月后又暴露出别的遗漏。
//
// 所以现在是：登记全集 + 显式标注打不打包 + 构建后按表核对输出目录（缺失或零字节即失败）。
// 「不打包」是一个写下来的决定并附理由，而不是一个没人注意到的空缺。
const CODEX_BINARIES = [
  { name: 'codex', platforms: null, bundled: true },
  { name: 'codex-code-mode-host', platforms: null, bundled: true },
  // 以下两个只服务于 Windows 沙箱的 elevated 档位。**那一档已经在子仓里整体关掉了**，
  // 所以它们现在连构建都不会发生（bundled: false 只是顺带成立）。
  //
  // 三个档位里只有 elevated 会碰它们：
  //   disabled    不隔离
  //   unelevated  以当前用户身份跑、受限令牌 —— 直接拉起子进程，不经过 command-runner
  //   elevated    以一个专门创建的 Windows 用户跑 —— setup 负责建这个用户，
  //               command-runner 以该用户身份接 IPC 并拉起子进程。
  //               需要独立 exe 的原因是进程启动后无法改变自己的用户身份，
  //               换用户只能靠 CreateProcessAsUser 拉一个新进程。
  //
  // 关闭的方式（子仓 multi-ai/im-bridge，提交 88fa7cd7b）：
  //   codex-rs/config/src/types.rs        手写 Deserialize，遇到 elevated 直接报错
  //   codex-rs/windows-sandbox-rs/Cargo.toml  注释掉这两个 [[bin]]
  //   codex-rs/windows-sandbox-rs/build.rs    跟着短路（否则 rustc-link-arg-bin 会让构建失败）
  //
  // 要恢复：撤销上面三处，并把这里的 bundled 改回 true。
  // 留在表里而不是从清单删掉，是为了保住这段结论，省得下次有人重新查一遍，
  // 或者反过来又漏掉它们（这个坑已经踩过两次）。
  //
  // 回归检查：node scripts/verify-codex-no-elevated.mjs
  { name: 'codex-windows-sandbox-setup', platforms: ['win32'], bundled: false },
  { name: 'codex-command-runner', platforms: ['win32'], bundled: false },
  // 上游 Windows ACL 集成测试使用的独立探针，没有产品运行时调用，不随安装包分发。
  { name: 'codex-windows-managed-deny-probe', platforms: ['win32'], bundled: false }
]

const requiredBinaries = CODEX_BINARIES.filter(
  (entry) =>
    entry.bundled && (entry.platforms === null || entry.platforms.includes(process.platform))
).map((entry) => ({
  name: entry.name,
  fileName: binaryName(entry.name),
  outputPath: join(outputDir, binaryName(entry.name))
}))

const outputBinary = requiredBinaries.find((entry) => entry.name === 'codex').outputPath

// 默认 release：dev profile 的 codex.exe 带调试信息约 358MB 且未优化，
// 打进安装包体积和速度都不可接受。日常改代码迭代可用 CODEX_BUILD_PROFILE=dev
// 走增量 debug 构建（秒级），发布打包前再跑一次默认 release。
const profile = process.env.CODEX_BUILD_PROFILE === 'dev' ? 'dev' : 'release'
const targetDir = join(repoRoot, '.cache/codex-voice/target', profile === 'dev' ? 'debug' : 'release')
for (const entry of requiredBinaries) {
  entry.builtPath = join(targetDir, entry.fileName)
}
const builtBinary = requiredBinaries.find((entry) => entry.name === 'codex').builtPath

// codex-code-mode-host -> codeModeHost，保持 manifest 里既有的 camelCase 键名不变。
function helperManifestKey(binName) {
  return binName
    .replace(/^codex-/, '')
    .split('-')
    .map((part, index) => (index === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join('')
}

requireDir(codexRsRoot, 'Codex submodule')
requireCommand('cargo')

// Code Mode 通过同目录下的独立 host 执行工具。Codex 锁定的 rusty_v8 crate、静态库
// 和 binding 必须严格匹配；复用上游校验逻辑，从 OpenAI release 自动准备对应产物。
const python = resolvePythonCommand()
const v8EnvJson = capture(
  python.command,
  [
    ...python.prefixArgs,
    join(repoRoot, 'scripts', 'resolve-codex-v8-env.py'),
    rustTargetForPlatform()
  ],
  { cwd: repoRoot, env: { CODEX_REPO_ROOT: codexRoot } }
)
const v8Env = JSON.parse(v8EnvJson)

// 只构建安装包实际需要的这几个二进制，避免重新构建整个 Codex workspace。
// 发布产物必须使用提交里的锁文件；版本与依赖漂移应在源码验收时解决，不能由打包机悄悄重锁。
const cargoBinaries = requiredBinaries.flatMap((entry) => ['--bin', entry.name])
const cargoArgs =
  profile === 'dev' ? ['build', '--locked', ...cargoBinaries] : ['build', '--release', '--locked', ...cargoBinaries]
const source = buildWithVoiceBridge(codexRoot, (cwd, target) => {
  run('cargo', cargoArgs, { cwd, env: { ...v8Env, CARGO_TARGET_DIR: target } })
})
// 先在构建目录验证原始产物并读取版本，再复制/strip。企业终端安全软件可能对
// 新复制的可执行文件做延迟扫描，不能让这种本机策略把 manifest 静默写成 null。
const builtVersion = requireVersion(builtBinary)
for (const entry of requiredBinaries) {
  copyExecutable(entry.builtPath, entry.outputPath)
}
if (profile === 'release') {
  for (const entry of requiredBinaries) {
    if (stripReleaseExecutable(entry.outputPath)) {
      console.log(`Codex release binary stripped：${entry.outputPath}`)
    }
  }
}

// 产物齐全性校验。copyExecutable 在源文件缺失时就会抛，所以这一步不是为了兜住"没复制"，
// 而是兜住"复制完之后又没了"——本文件上面那条注释已经写明这台机器上会发生什么：
// 企业终端安全软件对新复制的可执行文件做延迟扫描，可能把它隔离/删掉。
// 那种情况下每一步都返回成功，只有最终目录是缺的或零字节，而这正是会被打进安装包的东西。
const missing = requiredBinaries.filter(
  (entry) => !existsSync(entry.outputPath) || statSync(entry.outputPath).size === 0
)
if (missing.length > 0) {
  throw new Error(
    `Codex 打包产物缺失或为空：${missing.map((entry) => entry.fileName).join(', ')}`
  )
}

// 存在且非零字节**不够**：macOS 的 strip 产物曾因 CT signature issue 被 AMFI
// 直接 SIGKILL，文件与签名校验却都正常。原先只在 copy/strip 之前验过原始二进制，
// 这里补上「对最终落盘的那一个再执行一次」。
for (const entry of requiredBinaries) {
  assertExecutableRuns(entry.outputPath)
}

writeManifestEntry({
  tool: 'codex',
  platformArch: platform,
  ...source,
  version: builtVersion,
  binaryPath: outputBinary,
  helperPaths: Object.fromEntries(
    requiredBinaries
      .filter((entry) => entry.name !== 'codex')
      .map((entry) => [helperManifestKey(entry.name), entry.outputPath])
  )
})

for (const entry of requiredBinaries) {
  console.log(`Codex 已构建：${entry.outputPath}`)
}
