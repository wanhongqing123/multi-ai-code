// postinstall builds the legacy native fixtures for Electron's ABI. Use the
// matching Node runtime and treat the .asar fixture paths like ordinary files.
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { error, status } = spawnSync(
  require('electron'),
  [join(__dirname, '../node_modules/vitest/vitest.mjs'), 'run', ...process.argv.slice(2)],
  { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ASAR: '1' } }
)
if (error) throw error
process.exitCode = status ?? 1
