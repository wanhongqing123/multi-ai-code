import net from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import {
  addAicliStructuredOutputListener,
  createAicliStructuredOutputBridge,
  type AicliStructuredOutputEvent
} from '../../../electron/aicli/structuredOutputBridge.js'

function parseTcpEndpoint(endpoint: string): { port: number; token: string } {
  const url = new URL(endpoint)
  return {
    port: Number(url.port),
    token: url.searchParams.get('token') ?? ''
  }
}

function sendLine(port: number, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.end(`${JSON.stringify(payload)}\n`)
    })
    socket.once('error', reject)
    socket.once('close', () => resolve())
  })
}

describe('AICLI structured output bridge', () => {
  it('reports only control command names and isolates a diagnostic observer failure', async () => {
    const observe = vi.fn(() => { throw new Error('diagnostic write failed') })
    const bridge = await createAicliStructuredOutputBridge('diagnostic-session', 'codex', observe)
    try {
      await expect(bridge.requestControlCommand({ command: 'submit_user_message', text: 'private prompt',
        displayText: 'private display', inputOrigin: 'local' }))
        .resolves.toEqual({ ok: false, error: 'AICLI control bridge is not connected' })
      expect(observe).toHaveBeenCalledWith('submit_user_message')
      expect(observe.mock.calls[0]).toHaveLength(1)
    } finally { await bridge.close() }
  })
  it('accepts token-matched JSONL output and acks it on the same socket', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const events: AicliStructuredOutputEvent[] = []
    const removeListener = addAicliStructuredOutputListener((event) => {
      events.push(event)
    })

    // 生产环境的数据 socket 是持久、双向的：AICLI 发 assistant_text，宿主在同一条
    // socket 上回 ack。用持久 socket 测试并断言拿到 ack。
    let acked = ''
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => resolve(client))
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        acked += String(chunk)
      })
      client.once('error', reject)
    })

    socket.write(
      `${JSON.stringify({
        token,
        kind: 'assistant_text',
        text: '<remote-im-reply id="rim-1">\nhello\n</remote-im-reply id="rim-1">',
        messageId: 'm1',
        partId: 'p1',
        replyId: 'rim-1',
        taskId: 'task-1'
      })}\n`
    )
    await new Promise((resolve) => setTimeout(resolve, 30))

    socket.destroy()
    removeListener()
    await bridge.close()

    expect(bridge.args).toEqual(['--multi-ai-code-im-ipc', bridge.endpoint])
    expect(events).toEqual([
      {
        sessionId: 'session-1',
        provider: 'codex',
        kind: 'assistant_text',
        text: '<remote-im-reply id="rim-1">\nhello\n</remote-im-reply id="rim-1">',
        messageId: 'm1',
        partId: 'p1',
        replyId: 'rim-1',
        taskId: 'task-1'
      }
    ])
    expect(acked).toContain('"kind":"ack"')
    expect(acked).toContain('"messageId":"m1"')
  })

  it('ignores invalid tokens and malformed payloads', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port } = parseTcpEndpoint(bridge.endpoint)
    const events: AicliStructuredOutputEvent[] = []
    const removeListener = addAicliStructuredOutputListener((event) => {
      events.push(event)
    })

    await sendLine(port, { token: 'wrong', text: 'should not pass' })
    await sendLine(port, { text: 'missing token' })
    await sendLine(port, { token: 'wrong', text: 123 })
    await new Promise((resolve) => setTimeout(resolve, 20))

    removeListener()
    await bridge.close()

    expect(events).toEqual([])
  })

  it('preserves the remote reply id on terminal assistant output', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const events: AicliStructuredOutputEvent[] = []
    const removeListener = addAicliStructuredOutputListener((event) => events.push(event))

    await sendLine(port, {
      token,
      kind: 'assistant_final',
      text: 'final answer',
      replyId: 'rim-current'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    removeListener()
    await bridge.close()

    expect(events).toEqual([
      {
        sessionId: 'session-1',
        provider: 'codex',
        kind: 'assistant_final',
        text: 'final answer',
        messageId: undefined,
        partId: undefined,
        replyId: 'rim-current'
      }
    ])
  })

  it('preserves the approval id on structured approval requests', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-approval', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const events: AicliStructuredOutputEvent[] = []
    const removeListener = addAicliStructuredOutputListener((event) => events.push(event))

    await sendLine(port, {
      token,
      kind: 'approval_request',
      text: 'PowerShell wants to run: Remove-Item test -Force',
      approvalId: 'approval-remove-1',
      threadId: 'thread-remove-1',
      turnId: 'turn-remove-1',
      replyId: 'reply-remove-1',
      taskId: 'task-remove-1',
      cwd: 'C:\\repo',
      reason: '清理构建缓存',
      persistentApprovalCommand: 'Remove-Item test -Force'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    removeListener()
    await bridge.close()

    expect(events).toEqual([
      {
        sessionId: 'session-approval',
        provider: 'codex',
        kind: 'approval_request',
        text: 'PowerShell wants to run: Remove-Item test -Force',
        messageId: undefined,
        partId: undefined,
        replyId: 'reply-remove-1',
        taskId: 'task-remove-1',
        approvalId: 'approval-remove-1',
        threadId: 'thread-remove-1',
        turnId: 'turn-remove-1',
        cwd: 'C:\\repo',
        reason: '清理构建缓存',
        persistentApprovalCommand: 'Remove-Item test -Force'
      }
    ])
  })

  it('preserves the winning approval decision and source on resolution events', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-resolution', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const events: AicliStructuredOutputEvent[] = []
    const removeListener = addAicliStructuredOutputListener((event) => events.push(event))

    await sendLine(port, {
      token,
      kind: 'approval_resolved',
      text: 'resolved',
      approvalId: 'approval-internal-1',
      threadId: 'thread-1',
      turnId: 'turn-1',
      replyId: 'reply-1',
      taskId: 'task-1',
      approvalDecision: 'decline',
      resolutionSource: 'remote-im-input'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    removeListener()
    await bridge.close()
    expect(events).toEqual([
      {
        sessionId: 'session-resolution',
        provider: 'codex',
        kind: 'approval_resolved',
        text: 'resolved',
        messageId: undefined,
        partId: undefined,
        replyId: 'reply-1',
        taskId: 'task-1',
        approvalId: 'approval-internal-1',
        threadId: 'thread-1',
        turnId: 'turn-1',
        approvalDecision: 'decline',
        resolutionSource: 'remote-im-input'
      }
    ])
  })

  it('forwards and acknowledges terminal turn errors', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const events: AicliStructuredOutputEvent[] = []
    const removeListener = addAicliStructuredOutputListener((event) => events.push(event))
    let acked = ''
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => resolve(client))
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        acked += String(chunk)
      })
      client.once('error', reject)
    })

    socket.write(
      `${JSON.stringify({
        token,
        kind: 'turn_error',
        text: 'stream disconnected before completion',
        messageId: 'turn-1:error'
      })}\n`
    )
    await new Promise((resolve) => setTimeout(resolve, 30))

    socket.destroy()
    removeListener()
    await bridge.close()

    expect(events).toEqual([
      {
        sessionId: 'session-1',
        provider: 'codex',
        kind: 'turn_error',
        text: 'stream disconnected before completion',
        messageId: 'turn-1:error',
        partId: undefined
      }
    ])
    expect(acked).toContain('"messageId":"turn-1:error"')
  })

  it('switches mode via request/response and reports the AICLI verdict', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: false,
              error: 'Collaboration modes are disabled.'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      { command: 'switch_mode', mode: 'plan' },
      500
    )

    socket.destroy()
    await bridge.close()

    // TUI 拒绝切换时，主仓要拿到真实失败而不是“写入即成功”。
    expect(result).toEqual({ ok: false, error: 'Collaboration modes are disabled.' })
    expect(receivedLines.join('')).toContain('"kind":"control"')
    expect(receivedLines.join('')).toContain('"command":"switch_mode"')
    expect(receivedLines.join('')).toContain('"mode":"plan"')
    expect(receivedLines.join('')).toContain('"requestId"')
  })

  it('uses only the newest control connection and accepts its result on the data connection', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-control-generation', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)

    const connectControl = () =>
      new Promise<net.Socket>((resolve, reject) => {
        const client = net.createConnection({ host: '127.0.0.1', port }, () => {
          client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
          resolve(client)
        })
        client.setEncoding('utf8')
        client.once('error', reject)
      })

    const oldSocket = await connectControl()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const currentSocket = await connectControl()
    await new Promise((resolve) => setTimeout(resolve, 20))

    const dataSocket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => resolve(client))
      client.setEncoding('utf8')
      client.once('error', reject)
    })

    currentSocket.on('data', (chunk) => {
      const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
      if (!requestId) return
      dataSocket.write(
        `${JSON.stringify({ token, kind: 'control_result', requestId, ok: true, text: 'ok' })}\n`
      )
    })

    const result = await bridge.requestControlCommand(
      {
        command: 'resolve_approval',
        approvalId: 'approval-1',
        threadId: 'thread-1',
        taskId: 'task-1',
        turnId: 'turn-1',
        decision: 'accept-persistent'
      },
      1_000
    )

    expect(result).toEqual({ ok: true, text: 'ok' })
    expect(oldSocket.destroyed).toBe(true)

    currentSocket.destroy()
    dataSocket.destroy()
    await bridge.close()
  })

  it('reports source-level readiness after the AICLI control bridge connects', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)

    expect(bridge.isReady()).toBe(false)
    await expect(bridge.waitUntilReady(20)).resolves.toBe(false)

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.once('error', reject)
    })

    await expect(bridge.waitUntilReady(500)).resolves.toBe(true)
    expect(bridge.isReady()).toBe(true)

    socket.destroy()
    await bridge.close()
  })

  it('resolves request/response control commands from token-verified sockets', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: 'OpenAI Codex\nModel gpt-5.6-sol'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand({ command: 'status' }, 500)

    socket.destroy()
    await bridge.close()

    expect(result).toEqual({ ok: true, text: 'OpenAI Codex\nModel gpt-5.6-sol' })
    expect(receivedLines.join('')).toContain('"kind":"control"')
    expect(receivedLines.join('')).toContain('"command":"status"')
    expect(receivedLines.join('')).toContain('"requestId"')
  })

  it('preserves structured approval auto-decline audit metadata', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-auto-decline', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (!requestId) return
        client.write(
          `${JSON.stringify({
            token,
            kind: 'control_result',
            requestId,
            ok: true,
            text: 'queued',
            autoDeclinedApprovals: [
              { approvalId: 'approval-1', commandSummary: 'Remove-Item …' },
              { approvalId: '', commandSummary: 'ignored' }
            ],
            approvalResolution: {
              applied: false,
              winnerDecision: 'decline',
              winnerSource: 'remote-im-input'
            }
          })}\n`
        )
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      {
        command: 'submit_user_message',
        text: 'new message',
        displayText: 'new message',
        inputOrigin: 'remote-im'
      },
      500
    )

    socket.destroy()
    await bridge.close()
    expect(result).toEqual({
      ok: true,
      text: 'queued',
      autoDeclinedApprovals: [
        { approvalId: 'approval-1', commandSummary: 'Remove-Item …' }
      ],
      approvalResolution: {
        applied: false,
        winnerDecision: 'decline',
        winnerSource: 'remote-im-input'
      }
    })
  })

  it('sends an explicit decision for a pending approval request', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-approval', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: '已批准本次命令。'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      {
        command: 'resolve_approval',
        approvalId: 'approval-remove-1',
        threadId: 'thread-remove-1',
        taskId: 'task-remove-1',
        turnId: 'turn-remove-1',
        decision: 'accept-persistent'
      },
      500
    )

    socket.destroy()
    await bridge.close()

    expect(result).toEqual({ ok: true, text: '已批准本次命令。' })
    expect(receivedLines.join('')).toContain('"command":"resolve_approval"')
    expect(receivedLines.join('')).toContain('"approvalId":"approval-remove-1"')
    expect(receivedLines.join('')).toContain('"threadId":"thread-remove-1"')
    expect(receivedLines.join('')).toContain('"taskId":"task-remove-1"')
    expect(receivedLines.join('')).toContain('"turnId":"turn-remove-1"')
    expect(receivedLines.join('')).toContain('"decision":"accept-persistent"')
    expect(receivedLines.join('')).toContain('"requestId"')
  })

  it('sends model control commands with the selected model payload', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: '已切换模型：gpt-next'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      { command: 'model', model: 'gpt-next' },
      500
    )

    socket.destroy()
    await bridge.close()

    expect(result).toEqual({ ok: true, text: '已切换模型：gpt-next' })
    expect(receivedLines.join('')).toContain('"command":"model"')
    expect(receivedLines.join('')).toContain('"model":"gpt-next"')
    expect(receivedLines.join('')).toContain('"requestId"')
  })

  it('sends model reasoning control commands with the selected reasoning payload', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: '已切换推理档位：High'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      { command: 'model', reasoning: 'high' },
      500
    )

    socket.destroy()
    await bridge.close()

    expect(result).toEqual({ ok: true, text: '已切换推理档位：High' })
    expect(receivedLines.join('')).toContain('"command":"model"')
    expect(receivedLines.join('')).toContain('"reasoning":"high"')
    expect(receivedLines.join('')).toContain('"requestId"')
  })

  it('sends /btw control commands with the task payload', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: '已提交 /btw 子任务，完成后会通过 IM 回传。'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      {
        command: 'btw',
        task: '检查构建日志',
        replyId: 'reply-btw-fixed',
        taskId: 'task-btw-fixed'
      },
      500
    )

    socket.destroy()
    await bridge.close()

    expect(result).toEqual({ ok: true, text: '已提交 /btw 子任务，完成后会通过 IM 回传。' })
    expect(receivedLines.join('')).toContain('"command":"btw"')
    expect(receivedLines.join('')).toContain('"task":"检查构建日志"')
    expect(receivedLines.join('')).toContain('"replyId":"reply-btw-fixed"')
    expect(receivedLines.join('')).toContain('"taskId":"task-btw-fixed"')
    expect(receivedLines.join('')).toContain('"requestId"')
  })

  it('submits ordinary messages with separate model and TUI display text', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: 'queued'
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const result = await bridge.requestControlCommand(
      {
        command: 'submit_user_message',
        text: 'wrapped model prompt',
        displayText: '[来自远程 IM：phone]\n你好',
        inputOrigin: 'remote-im',
        replyId: 'rim-submit',
        taskId: 'task-submit',
        attachments: [
          {
            type: 'image',
            localPath: '/tmp/remote-im/photo.png',
            mimeType: 'image/png',
            fileName: 'photo.png'
          }
        ]
      },
      500
    )

    socket.destroy()
    await bridge.close()

    expect(result).toEqual({ ok: true, text: 'queued' })
    expect(receivedLines.join('')).toContain('"command":"submit_user_message"')
    expect(receivedLines.join('')).toContain('"text":"wrapped model prompt"')
    expect(receivedLines.join('')).toContain('"displayText":"[来自远程 IM：phone]\\n你好"')
    expect(receivedLines.join('')).toContain('"inputOrigin":"remote-im"')
    expect(receivedLines.join('')).toContain('"replyId":"rim-submit"')
    expect(receivedLines.join('')).toContain('"taskId":"task-submit"')
    expect(receivedLines.join('')).toContain('"localPath":"/tmp/remote-im/photo.png"')
    expect(receivedLines.join('')).toContain('"mimeType":"image/png"')
  })

  it('sends lifecycle control commands without leaking them into normal text input', async () => {
    const bridge = await createAicliStructuredOutputBridge('session-1', 'codex')
    const { port, token } = parseTcpEndpoint(bridge.endpoint)
    const receivedLines: string[] = []

    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(`${JSON.stringify({ token, kind: 'control_ready' })}\n`)
        resolve(client)
      })
      client.setEncoding('utf8')
      client.on('data', (chunk) => {
        receivedLines.push(String(chunk))
        const requestId = String(chunk).match(/"requestId":"([^"]+)"/)?.[1]
        const command = String(chunk).match(/"command":"([^"]+)"/)?.[1]
        if (requestId) {
          client.write(
            `${JSON.stringify({
              token,
              kind: 'control_result',
              requestId,
              ok: true,
              text: `ok:${command}`
            })}\n`
          )
        }
      })
      client.once('error', reject)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    const interrupt = await bridge.requestControlCommand({ command: 'interrupt' }, 500)
    const compact = await bridge.requestControlCommand({ command: 'compact' }, 500)
    const clear = await bridge.requestControlCommand({ command: 'clear' }, 500)

    socket.destroy()
    await bridge.close()

    expect(interrupt).toEqual({ ok: true, text: 'ok:interrupt' })
    expect(compact).toEqual({ ok: true, text: 'ok:compact' })
    expect(clear).toEqual({ ok: true, text: 'ok:clear' })
    expect(receivedLines.join('')).toContain('"command":"interrupt"')
    expect(receivedLines.join('')).toContain('"command":"compact"')
    expect(receivedLines.join('')).toContain('"command":"clear"')
    expect(receivedLines.join('')).not.toContain('"text":"/interrupt"')
  })
})

// Older kernels silently ignore attachments they do not recognize. An IM
// recording must not be submitted as a text-only task on such a connection.
it('requires native audio support on the current Codex socket', async () => {
  const bridge = await createAicliStructuredOutputBridge('voice', 'codex')
  const {port,token} = parseTcpEndpoint(bridge.endpoint)
  const socket = net.createConnection({host:'127.0.0.1',port})
  let wire=''
  socket.on('data', chunk => {wire+=chunk})
  try {
    socket.write(JSON.stringify({token,kind:'control_ready'})+'\n')
    expect(await bridge.waitUntilReady(2000)).toBe(true)
    await expect(bridge.requestControlCommand({
      command:'submit_user_message',text:'voice',displayText:'voice',inputOrigin:'remote-im',
      attachments:[{type:'audio',localPath:'/tmp/recording.m4a',mimeType:'audio/mp4'}]
    })).resolves.toMatchObject({ok:false,error:expect.stringContaining('原声')})
    expect(wire).toBe('')
  } finally {socket.destroy(); await bridge.close()}
})
