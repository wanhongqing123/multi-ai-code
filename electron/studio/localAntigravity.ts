import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

// Finder launches do not necessarily inherit the shell's Homebrew PATH.
// Never search the open project or run a shell wrapper with the profile.
const locations = [
  '/opt/homebrew/bin/agy', '/usr/local/bin/agy', join(homedir(), '.local/bin/agy'),
  join(homedir(), '.antigravity/antigravity/bin/agy')
]
const requirement = 'anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV" and identifier "cli"'

export async function localAntigravity(signal: AbortSignal, candidates = locations) {
  for (const path of candidates) {
    signal.throwIfAborted()
    try {
      // Homebrew links agy to a wrapper next to the actual signed binary.
      const target = await realpath(path)
      const dir = dirname(target)
      const exe = basename(dir) === '.homebrew-command-wrappers'
        ? await realpath(join(dirname(dir), 'antigravity')) : target
      await promisify(execFile)('/usr/bin/codesign', ['--verify', '--strict', '-R=' + requirement, exe],
        { signal, timeout: 10000 })
      return exe
    } catch {
      signal.throwIfAborted()
    }
  }
}
