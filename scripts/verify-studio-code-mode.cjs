// Exercise the signed helper through the real bundled Codex process. An
// isolated loopback provider requests one read-only action and checks the
// actual result: a turn can complete with exit code 0 even if V8 crashed.
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const marker = 'STUDIO_EXEC_42'
const tool = {
  type: 'custom_tool_call',
  id: 'ctc_probe',
  call_id: 'local_probe',
  name: 'exec',
  input:
    'const r=await tools.exec_command({cmd:"/usr/bin/printf STUDIO_EXEC_%s 42",login:false});text(r.output)'
}

function hasMarker(input) {
  const output = input.find((x) => x.type === 'custom_tool_call_output' && x.call_id === tool.call_id)?.output
  return Array.isArray(output)
    ? output.some((part) => part.type === 'input_text' && part.text?.trim() === marker)
    : typeof output === 'string' && output.trim().endsWith(marker)
}

async function verify(executable) {
  const home = mkdtempSync(join(tmpdir(), 'maistudio-code-mode-'))
  let requests = 0
  let passed = false
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const data of req) body += data
      if (++requests === 2) passed = hasMarker(JSON.parse(body).input)
      const id = 'resp_' + requests
      const item =
        requests === 1
          ? tool
          : {
              type: 'message',
              role: 'assistant',
              id: 'msg_probe',
              content: [{ type: 'output_text', text: passed ? 'passed' : 'failed' }]
            }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const emit = (type, fields) =>
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
      emit('response.created', { response: { id, status: 'in_progress' } })
      emit('response.output_item.added', { output_index: 0, item })
      emit('response.output_item.done', { output_index: 0, item })
      emit('response.completed', {
        response: { id, status: 'completed', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
      })
      res.end()
    } catch {
      res.destroy()
    }
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    writeFileSync(
      join(home, 'config.toml'),
      [
        'model="gpt-6.3-astra"',
        'model_provider="localqa"',
        '[features]',
        'plugins=false',
        'code_mode=true',
        'code_mode_host=true',
        '[model_providers.localqa]',
        'name="loop"',
        'wire_api="responses"',
        'base_url="http://127.0.0.1:' + server.address().port + '/v1"'
      ].join('\n')
    )
    const child = spawn(
      executable,
      [
        'exec',
        '--skip-git-repo-check',
        '--ephemeral',
        '--sandbox',
        'read-only',
        '--json',
        'Check a local marker using the exec tool.'
      ],
      {
        cwd: home,
        timeout: 90000,
        stdio: ['ignore', 'ignore', 'ignore'],
        env: {
          HOME: home,
          CFFIXED_USER_HOME: home,
          CODEX_HOME: home,
          TMPDIR: home,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          USER: process.env.USER,
          LANG: 'en_US.UTF-8',
          NO_PROXY: 'localhost,127.0.0.1',
          HTTP_PROXY: 'http://127.0.0.1:1',
          HTTPS_PROXY: 'http://127.0.0.1:1'
        }
      }
    )
    const [code] = await once(child, 'close')
    if (code !== 0 || requests !== 2 || !passed)
      throw Error('Code Mode command failed: exit=' + code + ', requests=' + requests + ', marker=' + passed)
  } finally {
    server.closeAllConnections()
    server.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
module.exports = { hasMarker }
if (require.main === module) {
  verify(resolve(process.argv[2]))
    .then(() => console.log('Signed Code Mode command returned', marker))
    .catch((e) => {
      console.error(e.message)
      process.exitCode = 1
    })
}
