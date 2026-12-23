// Build the pinned upstream tree outside the 2.x checkout. The existing submodule
// can supply Git objects but its working files never enter the Studio runtime.
import { existsSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  binaryName,
  capture,
  copyExecutable,
  ensureDir,
  gitCommit,
  platformArch,
  repoRoot,
  resolvePythonCommand,
  run,
  rustTargetForPlatform,
  stripReleaseExecutable
} from './aicli-build-utils.mjs'

const revision = 'def35dcf1e9d26e96d542cbe87d9db15d088cb6b'
const version = '0.179.0'
const tree = join(repoRoot, '.cache', 'maistudio', revision)
const local = join(repoRoot, 'third_party/aicli/codex')
const git = (...args) => run('git', args, { cwd: tree })
ensureDir(tree)
if (!existsSync(join(tree, '.git'))) git('init')
if (!existsSync(join(tree, 'codex-rs/Cargo.toml'))) {
  let src = 'https://github.com/openai/codex.git'
  try {
    if (capture('git', ['rev-parse', '--verify', revision + '^{commit}'], { cwd: local }) === revision)
      src = local
  } catch {
    /* Fresh checkout without the optional 2.x submodule. */
  }
  git('fetch', '--depth=1', '--no-tags', src, revision)
  git('-c', 'core.autocrlf=false', 'checkout', '--detach', revision)
}
// The published 0.179.0 workspace still has 181 local version placeholders in
// Cargo.lock. Accept only the known byte-for-byte substitution, never re-resolve.
const lock = join(tree, 'codex-rs/Cargo.lock')
const digest = (data) => createHash('sha256').update(data).digest('hex')
if (digest(readFileSync(lock)) === 'af88d7ec5244c6ccd3f183a347b168540f8d902291fb26b58e24ca347079a18d') {
  const updated = readFileSync(lock, 'utf8').replaceAll('version = "0.0.0"', 'version = "0.179.0"')
  writeFileSync(lock, updated)
}
if (digest(readFileSync(lock)) !== '97eee1480e5c568a8fab252c2bbb39e0903d975addc416e37880ef7408f21048') {
  throw new Error('Unexpected upstream lock metadata')
}
if (
  gitCommit(tree) !== revision ||
  capture('git', ['status', '--porcelain', '--', '.', ':(exclude)codex-rs/Cargo.lock'], { cwd: tree })
) {
  throw new Error('Unexpected or modified upstream checkout: ' + tree)
}
const python = resolvePythonCommand()
const v8 = JSON.parse(
  capture(
    python.command,
    [...python.prefixArgs, '-B', 'scripts/resolve-codex-v8-env.py', rustTargetForPlatform()],
    { env: { MAISTUDIO_CODEX_SOURCE: tree, CODEX_REPO_ROOT: tree } }
  )
)
const binaries = ['codex', 'codex-code-mode-host']
if (process.platform === 'win32') binaries.push('codex-windows-sandbox-setup', 'codex-command-runner')
const profile = process.argv.includes('--dev') ? 'debug' : 'release'
const cwd = join(tree, 'codex-rs')
const target = join(repoRoot, '.cache/maistudio/target')
run(
  'cargo',
  [
    'build',
    '--locked',
    ...(profile === 'release' ? ['--release'] : []),
    ...binaries.flatMap((b) => ['--bin', b])
  ],
  { cwd, env: { ...v8, CARGO_TARGET_DIR: target } }
)
const dir = join(repoRoot, 'bin/aicli/studio', platformArch())
ensureDir(dir)
const sha256 = {}
for (const file of binaries.map((b) => binaryName(b))) {
  const dest = join(dir, file)
  copyExecutable(join(target, profile, file), dest)
  if (profile === 'release') stripReleaseExecutable(dest)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(dest)) hash.update(chunk)
  sha256[file] = hash.digest('hex')
}
const actual = capture(join(dir, binaryName('codex')), ['--version'])
if (actual !== 'codex-cli ' + version) throw new Error('Unexpected CLI: ' + actual)
copyFileSync(join(tree, 'LICENSE'), join(dir, 'LICENSE'))
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ revision, version, profile, sha256 }, null, 2))
console.log(actual, profile, revision, dir)
