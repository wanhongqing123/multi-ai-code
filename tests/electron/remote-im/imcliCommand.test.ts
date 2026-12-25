import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteImConfig,
  RemoteImMessage,
  RemoteImStatus
} from '../../../electron/remote-im/types.js'
import { startRemoteImCliServer } from '../../../electron/remote-im/imcliServer.js'
import { loadRemoteImLocalFileForSend } from '../../../electron/remote-im/localFile.js'
import { buildRemoteImMessageSummaryMarkdown } from '../../../src/remote-im/messageSummary.js'

const execFileAsync = promisify(execFile)
const imcliWrapperPath = join(process.cwd(), 'bin', 'imcli')
const imcliPath = join(process.cwd(), 'bin', 'imcli.mjs')
const { suspiciousOutgoingTextReason, withImcliOriginSuffix } = await import(
  pathToFileURL(imcliPath).href
)

const config: RemoteImConfig = {
  provider: 'tencent-im',
  sdkAppId: 1600148979,
  desktopUserId: 'agent-a',
  userSigMode: 'secret-key',
  userSigEndpoint: '',
  userSigSecretKey: 'secret',
  friendUserIds: ['agent-b'],
  outputFlushIntervalMs: 2000,
  outputMaxChunkChars: 1200
,
  remoteDesktopMode: 'disabled' as const,
  remoteDesktopControl: false
}

const status: RemoteImStatus = {
  projectId: 'project-1',
  state: 'connected',
  detail: null,
  updatedAt: 1
}

let tempDir: string | null = null

async function createTempDir(): Promise<string> {
  tempDir = await mkdtemp(join(tmpdir(), 'remote-im-command-'))
  return tempDir
}

function storedMessage(overrides: Partial<RemoteImMessage>): RemoteImMessage {
  return {
    id: 1,
    projectId: 'project-1',
    sessionId: null,
    provider: 'tencent-im',
    remoteMessageId: null,
    fromUserId: 'phone-user',
    toUserId: 'agent-a',
    role: 'remote-user',
    direction: 'incoming',
    kind: 'text',
    attachment: null,
    content: 'hello',
    status: 'received',
    error: null,
    createdAt: 100,
    sentToAicliAt: null,
    sentToImAt: null,
    ...overrides
  }
}

describe('imcli command', () => {
  afterEach(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
    tempDir = null
  })

  it('prints help that AICLI can inspect before using IM operations', async () => {
    const { stdout } = await execFileAsync(process.execPath, [imcliPath, 'help'])

    expect(stdout).toContain('imcli help')
    expect(stdout).toContain('Command details:')
    expect(stdout).toContain('imcli send <user> --text-b64 <base64>')
    expect(stdout).toContain('--allow-suspicious-text')
    expect(stdout).toContain('lines dominated by repeated')
    expect(stdout).toContain('imcli send-image <user> <imagePath>')
    expect(stdout).toContain('imcli send-file <user> <filePath>')
    expect(stdout).toContain('imcli send-capsule <user>')
    expect(stdout).toContain('ALL conversations')
    expect(stdout).toContain('entire local IM history')
    expect(stdout).toContain('imcli send-diff <user>')
    expect(stdout).toContain('imcli send-video <user> <videoPath>')
    expect(stdout).toContain('imcli add-contact <user>')
    expect(stdout).toContain('Add an IM account to the contact list')
    expect(stdout).toContain('imcli history')
    expect(stdout).toContain('Output format: #<id> <role>/<direction> <from> -> <to>: <content>')
    expect(stdout).toContain('Use one of these user IDs as the <user> argument')
    expect(stdout).toContain('Send a local file of any type to one user (up to 20GB).')
    expect(stdout).toContain('in iOS, Android, or Desktop IM to preview it.')
    expect(stdout).toContain('the receiver taps to save locally')
    expect(stdout).toContain('This is text-only. Use send-image, send-file or send-video separately for attachments.')
    expect(stdout).toContain('Requirements:')
    expect(stdout).toContain('MULTI_AI_CODE_PROJECT_ID')
    expect(stdout).toContain('Markdown and HTML files')
    expect(stdout).toContain('Use send-image for png/jpg/jpeg/gif/webp image files')
    expect(stdout).toContain('Examples:')
    expect(stdout).toContain('imcli send-image phone-user C:\\temp\\screenshot.png --project project-1')
    expect(stdout).toContain('imcli send-file phone-user ./report.md --project project-1')
    expect(stdout).toContain('Supported extensions: mp4, mov.')
    expect(stdout).toContain(
      'imcli send-video phone-user C:\\temp\\screen-record.mp4 --project project-1'
    )
  })

  // bin/imcli 是 sh 包装，只在 mac/Linux 上可执行；Windows 上 spawn 它必然 ENOENT。
  // Windows 的对应覆盖见下面两条（imcli.cmd / imcli.ps1）。
  it.runIf(process.platform !== 'win32')(
    'prefers the packaged Electron runtime before falling back to host node',
    async () => {
    const rootDir = await createTempDir()
    const binDir = join(
      rootDir,
      'Multi-AI Code.app',
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'bin'
    )
    const macosDir = join(rootDir, 'Multi-AI Code.app', 'Contents', 'MacOS')
    const wrapperPath = join(binDir, 'imcli')
    const fakeElectronPath = join(macosDir, 'Multi-AI Code')

    await mkdir(binDir, { recursive: true })
    await mkdir(macosDir, { recursive: true })
    await copyFile(imcliWrapperPath, wrapperPath)
    await chmod(wrapperPath, 0o755)
    await writeFile(join(binDir, 'imcli.mjs'), 'throw new Error("fake electron should receive this path")\n')
    await writeFile(
      fakeElectronPath,
      [
        '#!/usr/bin/env sh',
        'echo "run_as_node=$ELECTRON_RUN_AS_NODE"',
        'echo "script=$1"',
        'shift',
        'echo "args=$*"'
      ].join('\n')
    )
    await chmod(fakeElectronPath, 0o755)

    const { stdout } = await execFileAsync(wrapperPath, ['help'])
    const wrapper = await readFile(imcliWrapperPath, 'utf8')
    const packagedRuntimeIndex = wrapper.indexOf('ELECTRON_RUN_AS_NODE=1')
    const hostNodeFallbackIndex = wrapper.lastIndexOf('exec node')

    expect(wrapper).toContain('../../../MacOS/Multi-AI Code')
    expect(packagedRuntimeIndex).toBeGreaterThan(-1)
    expect(hostNodeFallbackIndex).toBeGreaterThan(-1)
    expect(packagedRuntimeIndex).toBeLessThan(hostNodeFallbackIndex)
    expect(stdout).toContain('run_as_node=1')
    expect(stdout).toContain(`script=${join(binDir, 'imcli.mjs')}`)
    expect(stdout).toContain('args=help')
  })

  it('windows wrappers prefer the packaged Electron runtime before host node', async () => {
    const cmdWrapper = await readFile(join(process.cwd(), 'bin', 'imcli.cmd'), 'utf8')
    const ps1Wrapper = await readFile(join(process.cwd(), 'bin', 'imcli.ps1'), 'utf8')

    // 安装到没有装 Node 的机器上时，随包 Electron 是唯一的运行时来源。
    // macOS 的 bin/imcli 早就这么做了，Windows 这两个包装器长期只会调裸 node。
    for (const [name, wrapper] of [
      ['imcli.cmd', cmdWrapper],
      ['imcli.ps1', ps1Wrapper]
    ] as const) {
      expect(wrapper, name).toContain('..\\..\\..\\Multi-AI Code.exe')
      const packagedIndex = wrapper.indexOf('ELECTRON_RUN_AS_NODE')
      const hostNodeIndex = wrapper.lastIndexOf('node ')
      expect(packagedIndex, name).toBeGreaterThan(-1)
      expect(hostNodeIndex, name).toBeGreaterThan(-1)
      expect(packagedIndex, name).toBeLessThan(hostNodeIndex)

      // cmd.exe 与 PowerShell 5.1 都按系统 ANSI 代码页读取无 BOM 文件：
      // 中文注释会被错解码，字节落到反引号上还会吞掉后续行（实测踩过）。
      // eslint-disable-next-line no-control-regex
      expect(/^[\x00-\x7F]*$/.test(wrapper), `${name} must stay ASCII-only`).toBe(true)
    }

    // PowerShell 把管道输入绑定到脚本自己的 $input，不会转发给子进程；
    // 少了这一步，`imcli send <user> -` 的 stdin 模式永远读到空。
    expect(ps1Wrapper).toContain('$input |')
    // 随包 Electron 是 GUI 子系统程序，PowerShell 不等它结束：直接调用会出现
    // 输出捕获为空、$LASTEXITCODE 不可信。接一段管道才能强制同步。
    expect(ps1Wrapper).toContain('| Write-Output')

    // Windows PowerShell 5.1 的 $OutputEncoding 默认是 ASCII，往原生命令灌管道时
    // 每个非 ASCII 字符会被替换成 '?'——静默且不可逆（不像 GBK 乱码还能修回来）。
    // 必须写全局作用域：脚本作用域的赋值管道根本不认（实测 script 域仍出 '?'）。
    expect(ps1Wrapper).toContain('$global:OutputEncoding')
    expect(ps1Wrapper).toContain('UTF8Encoding')
  })

  it.runIf(process.platform === 'win32')(
    'keeps non-ascii intact through the powershell stdin pipe',
    async () => {
      const rootDir = await createTempDir()
      const binDir = join(rootDir, 'resources', 'app.asar.unpacked', 'bin')
      await mkdir(binDir, { recursive: true })
      await copyFile(join(process.cwd(), 'bin', 'imcli.ps1'), join(binDir, 'imcli.ps1'))
      await writeFile(
        join(binDir, 'imcli.mjs'),
        [
          'let body = ""',
          'process.stdin.setEncoding("utf8")',
          'process.stdin.on("data", (chunk) => { body += chunk })',
          'process.stdin.on("end", () => {',
          '  const points = Array.from(body.trim()).map((c) => c.codePointAt(0).toString(16))',
          '  console.log("CP=" + points.join(" "))',
          '})'
        ].join('\n')
      )

      // -NoProfile 让 $OutputEncoding 保持出厂默认（ASCII），正是回归发生的条件。
      const wrapper = join(binDir, 'imcli.ps1')
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `& { '中文' | & '${wrapper}' send agent-b - }`
      ])

      // 中 = U+4E2D, 文 = U+6587。退化成 ASCII 时两者都会变成 3f（'?'）。
      expect(stdout).toContain('CP=4e2d 6587')
    }
  )

  it.runIf(process.platform === 'win32')(
    'runs imcli through the packaged runtime and forwards stdin on windows',
    async () => {
      const rootDir = await createTempDir()
      const binDir = join(rootDir, 'resources', 'app.asar.unpacked', 'bin')
      await mkdir(binDir, { recursive: true })
      // 用真实的 node.exe 冒充随包 Electron：它同样会执行传入的脚本，
      // 而脚本回报 process.execPath，能直接证明包装器选的是哪个运行时。
      await copyFile(process.execPath, join(rootDir, 'Multi-AI Code.exe'))
      await copyFile(join(process.cwd(), 'bin', 'imcli.cmd'), join(binDir, 'imcli.cmd'))
      await writeFile(
        join(binDir, 'imcli.mjs'),
        [
          'let body = ""',
          'process.stdin.on("data", (chunk) => { body += chunk })',
          'process.stdin.on("end", () => {',
          '  console.log("RUNTIME=" + process.execPath)',
          '  console.log("ARGV=" + JSON.stringify(process.argv.slice(2)))',
          '  console.log("STDIN=" + body.trim())',
          '})'
        ].join('\n')
      )

      const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
        // Node 在 Windows 上不允许直接 spawn .cmd/.bat（CVE-2024-27980 之后的限制），
        // 经 cmd.exe /c 调用，同时避开 shell:true 的引号陷阱（路径含空格）。
        const child = spawn(
          process.env.ComSpec ?? 'cmd.exe',
          ['/c', join(binDir, 'imcli.cmd'), 'send', 'agent-b', '-'],
          { shell: false }
        )
        let output = ''
        child.stdout.on('data', (data) => {
          output += String(data)
        })
        child.on('error', reject)
        child.on('close', () => resolve({ stdout: output }))
        child.stdin.end('多行\n正文', 'utf8')
      })

      expect(stdout).toContain(`RUNTIME=${join(rootDir, 'Multi-AI Code.exe')}`)
      expect(stdout).toContain('ARGV=["send","agent-b","-"]')
      expect(stdout).toContain('STDIN=多行\n正文')
    }
  )

  it('sends a base64 message through the local app bridge using project environment', async () => {
    const rootDir = await createTempDir()
    const sendPeerMessage = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const authorizeCaller = vi.fn(() => ({ ok: true as const }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage,
      authorizeCaller
    })

    try {
      const text = 'hello from cli'
      const { stdout } = await execFileAsync(
        process.execPath,
        [imcliPath, 'send', 'agent-b', '--text-b64', Buffer.from(text, 'utf8').toString('base64')],
        {
          env: {
            ...process.env,
            MULTI_AI_CODE_IMCLI_URL: bridge.url,
            MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
            MULTI_AI_CODE_PROJECT_ID: 'project-1',
            MULTI_AI_CODE_SESSION_ID: 'session-a'
          }
        }
      )

      expect(stdout).toContain('sent to agent-b')
      // 走 imcli 发出的正文一律带来源标注，所以这里不是原样的 text。
      expect(sendPeerMessage).toHaveBeenCalledWith(
        'project-1',
        `${text}

此消息来自 imcli`,
        'agent-b'
      )
      expect(authorizeCaller).toHaveBeenCalledWith('project-1', 'session-a')
    } finally {
      await bridge.close()
    }
  })

  it('delivers newlines, CJK, quotes and backslash paths byte for byte', async () => {
    const rootDir = await createTempDir()
    const sendPeerMessage = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage
    })

    // 这一条集齐了此前三条通道各自的杀手输入：
    //   真实换行      —— cmd.exe 会在这里截断参数
    //   中文          —— PowerShell 5.1 的 ASCII 管道会压成 '?'
    //   C:\new/\notes —— 旧的 \n 字面量展开会把它们拆成换行
    //   引号 / % / `  —— shell 元字符
    const text = [
      '报告在 C:\\new\\report.md',
      '第二行：引号 "double" 与 \'single\'',
      '',
      '百分号 100% 反引号 `tick` 路径 C:\\temp\\notes.txt'
    ].join('\n')

    try {
      await execFileAsync(
        process.execPath,
        [imcliPath, 'send', 'agent-b', '--text-b64', Buffer.from(text, 'utf8').toString('base64')],
        {
          env: {
            ...process.env,
            MULTI_AI_CODE_IMCLI_URL: bridge.url,
            MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
            MULTI_AI_CODE_PROJECT_ID: 'project-1'
          }
        }
      )

      // 正文必须逐字节原样送达；来源标注只追加在末尾，不改动正文本身。
      // withImcliOriginSuffix(text) 展开就是 text + 分隔空行 + 标注，所以这一条
      // 同时覆盖了"正文没被改动"和"标注加对了位置"两件事。
      expect(sendPeerMessage).toHaveBeenCalledWith(
        'project-1',
        withImcliOriginSuffix(text),
        'agent-b'
      )
    } finally {
      await bridge.close()
    }
  })

  it('fails loudly instead of sending a damaged message when base64 is invalid', async () => {
    const rootDir = await createTempDir()
    const sendPeerMessage = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage
    })

    const env = {
      ...process.env,
      MULTI_AI_CODE_IMCLI_URL: bridge.url,
      MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
      MULTI_AI_CODE_PROJECT_ID: 'project-1'
    }

    try {
      // 一个被 shell 截断过的 payload 必须报错，而不是解出半截正文照样发出去——
      // 静默发出残缺内容正是过去几次事故的共同形态。
      await expect(
        execFileAsync(process.execPath, [imcliPath, 'send', 'agent-b', '--text-b64', '不是base64'], {
          env
        })
      ).rejects.toThrow(/standard Base64/)

      // 完全没给正文时也不能当成空消息发出去。
      await expect(
        execFileAsync(process.execPath, [imcliPath, 'send', 'agent-b'], { env })
      ).rejects.toThrow(/--text-b64/)

      // 合法 Base64 也可能包着非法 UTF-8；Buffer.toString 会静默替换成 U+FFFD，
      // 所以必须用 fatal decoder 在发送前拒绝。
      await expect(
        execFileAsync(
          process.execPath,
          [imcliPath, 'send', 'agent-b', '--text-b64', Buffer.from([0xc3, 0x28]).toString('base64')],
          { env }
        )
      ).rejects.toThrow(/not valid UTF-8/)

      expect(sendPeerMessage).not.toHaveBeenCalled()
    } finally {
      await bridge.close()
    }
  })

  it('rejects question-mark mojibake before the bridge and allows an explicit override', async () => {
    const rootDir = await createTempDir()
    const sendPeerMessage = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage
    })
    const env = {
      ...process.env,
      MULTI_AI_CODE_IMCLI_URL: bridge.url,
      MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
      MULTI_AI_CODE_PROJECT_ID: 'project-1'
    }
    const corrupted = '?????? ?? 9/9??? 1/1\n{"uid":"uid"}'
    const payload = Buffer.from(corrupted, 'utf8').toString('base64')

    try {
      await expect(
        execFileAsync(process.execPath, [imcliPath, 'send', 'agent-b', '--text-b64', payload], {
          env
        })
      ).rejects.toThrow(/refusing to send suspicious text/)
      await expect(
        execFileAsync(
          process.execPath,
          [imcliPath, 'broadcast', 'agent-b', '--text-b64', payload],
          { env }
        )
      ).rejects.toThrow(/refusing to send suspicious text/)
      expect(sendPeerMessage).not.toHaveBeenCalled()

      const { stdout } = await execFileAsync(
        process.execPath,
        [
          imcliPath,
          'send',
          'agent-b',
          '--text-b64',
          payload,
          '--allow-suspicious-text'
        ],
        { env }
      )
      expect(stdout).toContain('sent to agent-b')
      expect(sendPeerMessage).toHaveBeenCalledWith(
        'project-1',
        withImcliOriginSuffix(corrupted),
        'agent-b'
      )
    } finally {
      await bridge.close()
    }
  })

  it('refuses to forward an already-corrupted history message', async () => {
    const rootDir = await createTempDir()
    const corrupted = '?????? ?? 9/9??? 1/1'
    const sendPeerMessage = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [storedMessage({ id: 196, content: corrupted })],
      sendPeerMessage
    })
    const env = {
      ...process.env,
      MULTI_AI_CODE_IMCLI_URL: bridge.url,
      MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
      MULTI_AI_CODE_PROJECT_ID: 'project-1'
    }

    try {
      await expect(
        execFileAsync(
          process.execPath,
          [imcliPath, 'forward', 'agent-b', '--message-id', '196'],
          { env }
        )
      ).rejects.toThrow(/refusing to send suspicious text/)
      expect(sendPeerMessage).not.toHaveBeenCalled()

      const { stdout } = await execFileAsync(
        process.execPath,
        [
          imcliPath,
          'forward',
          'agent-b',
          '--message-id',
          '196',
          '--allow-suspicious-text'
        ],
        { env }
      )
      expect(stdout).toContain('forwarded #196 to agent-b')
      expect(sendPeerMessage).toHaveBeenCalledWith('project-1', corrupted, 'agent-b')
    } finally {
      await bridge.close()
    }
  })

  it('documents base64 as the only message channel and why the old ones were removed', async () => {
    const { stdout } = await execFileAsync(process.execPath, [imcliPath, 'help'])
    // help 是折行排版的，断言前把连续空白压成单空格，免得调整折行就误伤测试。
    const flat = stdout.replace(/\s+/g, ' ')

    expect(stdout).toContain('imcli send <user> --text-b64 <base64>')
    expect(stdout).toContain('imcli broadcast <user1,user2> --text-b64 <base64>')
    // 三条被删掉的通道各自的失败原因都要留在文档里：不写清楚，下一个人会把它们加回来。
    expect(flat).toContain('cmd.exe truncates at the first newline')
    expect(flat).toContain("turns non-ASCII into '?'")
    expect(flat).toContain('expansion mangled Windows paths')
    // 旧通道不得再出现在 Usage 里。
    expect(stdout).not.toContain('imcli send <user> <text | ->')
    expect(stdout).not.toContain('--file <path>')
  })

  it('sends an image path through the local app bridge using project environment', async () => {
    const rootDir = await createTempDir()
    const imagePath = join(rootDir, 'photo.png')
    await writeFile(imagePath, new Uint8Array([1, 2, 3]))
    const sendPeerImage = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage: async () => ({ ok: true as const, toUserId: 'agent-b' }),
      sendPeerImage
    })

    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [imcliPath, 'send-image', 'agent-b', imagePath],
        {
          env: {
            ...process.env,
            MULTI_AI_CODE_IMCLI_URL: bridge.url,
            MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
            MULTI_AI_CODE_PROJECT_ID: 'project-1'
          }
        }
      )

      expect(stdout).toContain('sent image to agent-b')
      expect(sendPeerImage).toHaveBeenCalledWith('project-1', imagePath, 'agent-b')
    } finally {
      await bridge.close()
    }
  })

  it('sends a generic file path through the local app bridge using project environment', async () => {
    const rootDir = await createTempDir()
    const filePath = join(rootDir, 'bundle.zip')
    await writeFile(filePath, new Uint8Array([0x50, 0x4b, 3, 4]))
    const sendPeerFile = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage: async () => ({ ok: true as const, toUserId: 'agent-b' }),
      sendPeerFile
    })

    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [imcliPath, 'send-file', 'agent-b', filePath],
        {
          env: {
            ...process.env,
            MULTI_AI_CODE_IMCLI_URL: bridge.url,
            MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
            MULTI_AI_CODE_PROJECT_ID: 'project-1'
          }
        }
      )

      expect(stdout).toContain('sent file to agent-b')
      expect(sendPeerFile).toHaveBeenCalledWith('project-1', filePath, 'agent-b')
    } finally {
      await bridge.close()
    }
  })

  it('sends a markdown/html file path through the local app bridge using project environment', async () => {
    const rootDir = await createTempDir()
    const filePath = join(rootDir, 'report.md')
    await writeFile(filePath, '# Report\n')
    const sendPeerFile = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage: async () => ({ ok: true as const, toUserId: 'agent-b' }),
      sendPeerFile
    })

    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [imcliPath, 'send-file', 'agent-b', filePath],
        {
          env: {
            ...process.env,
            MULTI_AI_CODE_IMCLI_URL: bridge.url,
            MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
            MULTI_AI_CODE_PROJECT_ID: 'project-1'
          }
        }
      )

      expect(stdout).toContain('sent file to agent-b')
      expect(sendPeerFile).toHaveBeenCalledWith('project-1', filePath, 'agent-b')
    } finally {
      await bridge.close()
    }
  })

  it('queues the same account-wide Markdown as the dialog for one authorized friend', async () => {
    const rootDir = await createTempDir()
    const messages = [
      storedMessage({ content: '第一条 🕰️', fromUserId: 'agent-b' }),
      storedMessage({ id: 2, projectId: 'other', fromUserId: 'agent-c', content: '另一个会话' }),
      storedMessage({ id: 3, direction: 'outgoing', fromUserId: null, toUserId: 'agent-b', content: '回复' }),
      storedMessage({ id: 4, role: 'system', content: 'internal receipt' })
    ]
    // The CLI bridge supplies the owner, never a peer filter or a renderer snapshot.
    const exportCapsule = vi.fn(async (_projectId: string, ownerUserId: string) => {
      const path = join(rootDir, 'test-capsule.md')
      await writeFile(path, buildRemoteImMessageSummaryMarkdown(messages, { ownerUserId }))
      return path
    })
    const sendPeerFile = vi.fn(async (_project: string, _path: string, peer?: string | null) =>
      ({ ok: true, toUserId: peer ?? undefined }))
    const authorizeCaller = vi.fn(() => ({ ok: true as const }))
    const bridge = await startRemoteImCliServer({
      rootDir, getConfig: async () => config, getStatus: async () => status,
      listMessages: () => { throw new Error('ordinary history must not be used') },
      exportCapsule, sendPeerFile, authorizeCaller,
      sendPeerMessage: async () => { throw new Error('must send a file') }
    })
    try {
      const { stdout } = await execFileAsync(
        process.execPath, [imcliPath, 'send-capsule', 'agent-b', '--project', 'project-1'],
        { env: { ...process.env, MULTI_AI_CODE_IMCLI_URL: bridge.url, MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
          MULTI_AI_CODE_SESSION_ID: 'capsule-session' } }
      )
      expect(stdout).toContain('queued time capsule for agent-b')
      expect(authorizeCaller).toHaveBeenCalledWith('project-1', 'capsule-session')
      expect(exportCapsule).toHaveBeenCalledWith('project-1', config.desktopUserId)
      expect(sendPeerFile).toHaveBeenCalledTimes(1)
      const [project, path, recipient] = sendPeerFile.mock.calls[0]
      expect([project, recipient]).toEqual(['project-1', 'agent-b'])
      const file = await loadRemoteImLocalFileForSend(path, { maxBytes: 1024 * 1024 })
      expect(file.mimeType).toBe('text/markdown')
      expect(file.fileName).toMatch(/\.md$/)
      const text = Buffer.from(file.fileBytes).toString('utf8')
      expect(text).toBe(buildRemoteImMessageSummaryMarkdown(messages, { ownerUserId: 'agent-a' }))
      expect(text).toContain('另一个会话')
      expect(text).not.toContain('internal receipt')
    } finally {
      await bridge.close()
    }
  })

  it('rejects ambiguous recipients, unauthorized access and empty capsules without sending', async () => {
    const rootDir = await createTempDir()
    const exportCapsule = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('暂无可发送的时光胶囊消息记录'))
    const sendPeerFile = vi.fn(async () => ({ ok: false, error: 'file rejected' }))
    const bridge = await startRemoteImCliServer({
      rootDir, getConfig: async () => config, getStatus: async () => status,
      listMessages: () => [], exportCapsule, sendPeerFile,
      authorizeCaller: (_, id) => id === 'allowed' ? { ok: true } : { ok: false, error: 'revoked' },
      sendPeerMessage: async () => ({ ok: false })
    })
    const run = (id: string, ...args: string[]) =>
      execFileAsync(process.execPath, [imcliPath, 'send-capsule', ...args], {
        env: {
          ...process.env,
          MULTI_AI_CODE_IMCLI_URL: bridge.url,
          MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
          MULTI_AI_CODE_PROJECT_ID: 'project-1',
          MULTI_AI_CODE_SESSION_ID: id
        }
      })
    try {
      await expect(run('allowed')).rejects.toThrow('usage:')
      await expect(run('allowed', 'agent-b', '--peer', 'agent-b')).rejects.toThrow('usage:')
      await expect(run('revoked', 'agent-b')).rejects.toThrow('revoked')
      await expect(run('allowed', 'unknown')).rejects.toThrow('已添加的 IM 好友')
      expect(exportCapsule).not.toHaveBeenCalled()
      await expect(run('allowed', 'agent-b')).rejects.toThrow('暂无可发送')
      expect(sendPeerFile).not.toHaveBeenCalled()
      exportCapsule.mockResolvedValue(join(rootDir, 'capsule.md'))
      await expect(run('allowed', 'agent-b')).rejects.toThrow('file rejected')
    } finally {
      await bridge.close()
    }
  })

  it('sends a commit Diff through the session-bound local app bridge', async () => {
    const rootDir = await createTempDir()
    const sendPeerDiff = vi.fn(async () => ({ ok: true as const, toUserId: 'agent-b' }))
    const authorizeCaller = vi.fn(() => ({ ok: true as const }))
    const bridge = await startRemoteImCliServer({
      rootDir,
      getConfig: async () => config,
      getStatus: async () => status,
      listMessages: () => [],
      sendPeerMessage: async () => ({ ok: true as const, toUserId: 'agent-b' }),
      sendPeerDiff,
      authorizeCaller
    })

    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [imcliPath, 'send-diff', 'agent-b', '--commit', 'HEAD', 'src'],
        {
          env: {
            ...process.env,
            MULTI_AI_CODE_IMCLI_URL: bridge.url,
            MULTI_AI_CODE_IMCLI_TOKEN: bridge.token,
            MULTI_AI_CODE_PROJECT_ID: 'project-1',
            MULTI_AI_CODE_SESSION_ID: 'session-diff'
          }
        }
      )

      expect(stdout).toContain('sent diff to agent-b')
      expect(sendPeerDiff).toHaveBeenCalledWith(
        'project-1',
        '--commit HEAD src',
        'agent-b',
        'session-diff'
      )
    } finally {
      await bridge.close()
    }
  })
})

describe('imcli origin suffix', () => {
  // 收件人要能一眼看出这条是机器通过 imcli 发的，而不是人在界面上打的。
  it('appends the origin marker', () => {
    expect(withImcliOriginSuffix('你好')).toBe('你好\n\n此消息来自 imcli')
  })

  it('separates the marker with a blank line so it does not glue onto the last sentence', () => {
    expect(withImcliOriginSuffix('第一行\n第二行')).toBe('第一行\n第二行\n\n此消息来自 imcli')
  })

  it('does not stack the marker when the text already carries it', () => {
    // 会撞上的场景：调用方手工加过，或转发自己先前经 imcli 发出的内容。
    const once = withImcliOriginSuffix('你好')
    expect(withImcliOriginSuffix(once)).toBe(once)
  })

  it('normalises trailing whitespace before appending', () => {
    // 不处理的话正文尾部的换行会和分隔空行叠成好几行空白。
    expect(withImcliOriginSuffix('你好\n\n  ')).toBe('你好\n\n此消息来自 imcli')
  })
})

describe('imcli suspicious text guard', () => {
  it('recognises the PowerShell question-mark degradation signature', () => {
    expect(suspiciousOutgoingTextReason('?????? ?? 9/9??? 1/1')).toMatch(/line 1/)
  })

  it('allows ordinary questions and source-code punctuation', () => {
    expect(suspiciousOutgoingTextReason('这个结果正确吗？需要重试吗？')).toBeNull()
    expect(suspiciousOutgoingTextReason('const value = ready ? first : second')).toBeNull()
    expect(suspiciousOutgoingTextReason('真的吗???')).toBeNull()
  })

  it('rejects replacement and control characters', () => {
    expect(suspiciousOutgoingTextReason('损坏\uFFFD正文')).toMatch(/replacement character/)
    expect(suspiciousOutgoingTextReason('hello\u0000world')).toMatch(/control character/)
  })
})
