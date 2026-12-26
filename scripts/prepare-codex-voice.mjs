// Keep the vendored checkout read-only. The desktop bridge adapter is owned
// by this repository and applies only to a private build tree of the pinned CLI.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { capture, ensureDir, gitCommit, repoRoot, run } from './aicli-build-utils.mjs'

export function buildWithVoiceBridge(source, build) {
  const revision = gitCommit(source)
  const pinned = capture('git', ['rev-parse', 'HEAD:third_party/aicli/codex'])
  if (revision !== pinned) throw Error('Codex checkout does not match the pinned submodule')
  const patch = join(repoRoot, 'scripts/patches/codex-im-voice.patch')
  const bridgeSha256 = createHash('sha256').update(readFileSync(patch)).digest('hex')
  const cache = join(repoRoot, '.cache/codex-voice')
  ensureDir(cache)
  const cwd = mkdtempSync(join(cache, 'source-'))
  const git = (...args) => run('git', ['-c', 'core.autocrlf=false', ...args], { cwd })
  try {
    git('init', '-q')
    git('fetch', '-q', '--depth=1', '--no-tags', source, revision)
    git('checkout', '-q', '--detach', revision)
    git('apply', '--index', patch)
    const sourceTree = capture('git', ['write-tree'], { cwd })
    build(join(cwd, 'codex-rs'), join(cache, 'target'))
    return { sourceCommit: revision, sourceTree, bridgeSha256 }
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}
