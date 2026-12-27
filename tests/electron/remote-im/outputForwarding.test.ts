import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { CreateRemoteImMessageInput } from '../../../electron/remote-im/messageStore.js'
import type { RemoteImConfig } from '../../../electron/remote-im/types.js'
import {
  completeRemoteImOutputSession,
  createRemoteImAicliOutputText,
  createRemoteImOperationFailedText,
  createRemoteImOperationFinishedText,
  failRemoteImOutputSession,
  forwardRemoteImStructuredAssistantOutput,
  forwardRemoteImStructuredFinalOutput,
  flushRemoteImOutputSession,
  isRemoteImClaudeRouteConsumed,
  parseRemoteImAicliOutputText,
  reserveRemoteImClaudeReplyId,
  revokeRemoteImOutputSessions,
  rollbackRemoteImClaudeReplyId,
  resolveRemoteImStructuredFinalContent,
  isRemoteImOperationFinishedText,
  type RemoteImOutputForwardingDeps,
  type RemoteImOutputFlushTimer,
  type RemoteImOutputSessionState
} from '../../../electron/remote-im/outputForwarding.js'
import {
  REMOTE_IM_REPLY_CLOSE_TAG,
  REMOTE_IM_REPLY_OPEN_TAG
} from '../../../electron/remote-im/replyProtocol.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

function readReplyFixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'reply-protocol', name), 'utf8')
}

const config: RemoteImConfig = {
  provider: 'tencent-im',
  sdkAppId: 1400000000,
  desktopUserId: 'controlled_desktop',
  userSigMode: 'endpoint',
  userSigEndpoint: 'https://example.test/sig',
  userSigSecretKey: '',
  friendUserIds: ['master_desktop'],
  outputFlushIntervalMs: 2000,
  outputMaxChunkChars: 4
,
  remoteDesktopMode: 'disabled' as const,
  remoteDesktopControl: false
}

function createState(
  buffer: string,
  configOverrides: Partial<RemoteImConfig> = {}
): RemoteImOutputSessionState {
  return {
    projectId: 'project-1',
    toUserId: 'master_desktop',
    config: { ...config, ...configOverrides },
    buffer,
    timer: null
  }
}

describe('remote IM output forwarding', () => {
  it('discards output but retains an admission tombstone after authority is revoked', () => {
    const clearTimer = vi.fn()
    const removed = createState('secret buffered reply')
    removed.timer = 123 as unknown as RemoteImOutputFlushTimer
    const retained = {
      ...createState('safe reply'),
      toUserId: 'friend-b'
    }
    const sessions = new Map([
      ['session-a', removed],
      ['session-b', retained]
    ])

    expect(
      revokeRemoteImOutputSessions(sessions, ['master_desktop'], clearTimer)
    ).toEqual(['session-a'])
    expect(clearTimer).toHaveBeenCalledWith(removed.timer ?? 123)
    expect(removed.buffer).toBe('')
    expect(removed.timer).toBeNull()
    expect(removed.autoReplyToIm).toBe(false)
    expect(removed.authorityRevoked).toBe(true)
    expect(sessions).toEqual(
      new Map([
        ['session-a', removed],
        ['session-b', retained]
      ])
    )
  })

  it('flushes buffered output before notifying the master that work completed', () => {
    const state = createState(
      ['terminal noise', REMOTE_IM_REPLY_OPEN_TAG, 'abcdef', REMOTE_IM_REPLY_CLOSE_TAG].join('\n')
    )
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const changedProjects: Array<string | null> = []

    completeRemoteImOutputSession('session-1', state, {
      now: () => 1234,
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: (projectId) => {
        changedProjects.push(projectId)
      }
    })

    expect(state.buffer).toBe('')
    expect(sentTexts).toEqual([
      'abcd',
      'ef',
      '操作已完成。'
    ])
    expect(messages.map((message) => message.role)).toEqual(['aicli', 'aicli', 'system'])
    expect(messages.map((message) => message.status)).toEqual([
      'streaming',
      'streaming',
      'streaming'
    ])
    expect(messages[2]).toMatchObject({
      projectId: 'project-1',
      sessionId: 'session-1',
      toUserId: 'master_desktop',
      content: '操作已完成。',
      sentToImAt: null
    })
    expect(changedProjects).toEqual(['project-1', 'project-1'])
  })

  it('uses an ended message for abnormal exits', () => {
    expect(createRemoteImOperationFinishedText({ exitCode: 1 })).toBe('操作已结束（退出码：1）。')
    expect(createRemoteImOperationFinishedText({ exitCode: null, signal: 'kill' })).toBe(
      '操作已结束（信号：kill）。'
    )
    expect(isRemoteImOperationFinishedText('操作已完成。')).toBe(true)
    expect(isRemoteImOperationFinishedText('操作已结束（退出码：1）。')).toBe(true)
    expect(isRemoteImOperationFinishedText('AICLI 执行失败：network disconnected')).toBe(true)
    expect(isRemoteImOperationFinishedText('检查构建')).toBe(false)
  })

  it('flushes a completed reply before forwarding a terminal AICLI error', () => {
    const state = createState(
      [REMOTE_IM_REPLY_OPEN_TAG, 'partial result', REMOTE_IM_REPLY_CLOSE_TAG].join('\n'),
      { outputMaxChunkChars: 500 }
    )
    const timer = 1 as unknown as RemoteImOutputFlushTimer
    state.timer = timer
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const clearedTimers: RemoteImOutputFlushTimer[] = []

    failRemoteImOutputSession(
      'session-1',
      state,
      {
        now: () => 1234,
        createMessage: (input) => messages.push(input),
        sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
        messagesChanged: () => undefined,
        clearTimer: (item) => clearedTimers.push(item)
      },
      ' stream disconnected '
    )

    expect(state.buffer).toBe('')
    expect(state.timer).toBeNull()
    expect(clearedTimers).toEqual([timer])
    expect(sentTexts).toEqual([
      'partial result',
      'AICLI 执行失败：stream disconnected'
    ])
    expect(messages.map((message) => message.role)).toEqual(['aicli', 'system'])
    expect(messages[1]).toMatchObject({
      content: createRemoteImOperationFailedText('stream disconnected'),
      sentToImAt: null
    })
  })

  it('keeps machine assistant output and turn failures on the local AICLI only', () => {
    const state = createState(
      [REMOTE_IM_REPLY_OPEN_TAG, 'machine body', REMOTE_IM_REPLY_CLOSE_TAG].join('\n'),
      { outputMaxChunkChars: 500 }
    )
    state.autoReplyToIm = false
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    failRemoteImOutputSession(
      'session-machine',
      state,
      {
        now: () => 1234,
        createMessage: (input) => messages.push(input),
        sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
        messagesChanged: () => undefined
      },
      'worker disconnected'
    )

    expect(sentTexts).toEqual([])
    expect(messages).toEqual([])
  })

  it('suppresses both successful and abnormal machine session receipts', () => {
    const sentTexts: string[] = []
    const messages: CreateRemoteImMessageInput[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    }
    const successful = createState('')
    successful.autoReplyToIm = false
    completeRemoteImOutputSession('session-machine-success', successful, deps, { exitCode: 0 })

    expect(sentTexts).toEqual([])
    expect(messages).toEqual([])

    const failed = createState('')
    failed.autoReplyToIm = false
    completeRemoteImOutputSession('session-machine-failed', failed, deps, { exitCode: 9 })

    expect(sentTexts).toEqual([])
    expect(messages).toEqual([])
  })

  it('parses output markers produced by legacy desktop clients', () => {
    const text = createRemoteImAicliOutputText('build passed')

    expect(parseRemoteImAicliOutputText(text)).toBe('build passed')
    expect(text).not.toContain('AICLI 输出')
    expect(parseRemoteImAicliOutputText('【AICLI 输出】\nbuild passed')).toBe('build passed')
    expect(parseRemoteImAicliOutputText('检查构建')).toBeNull()
  })

  it('clears a scheduled flush even when the buffered output is blank', () => {
    const state = createState('\r\n  ')
    const timer = 1 as unknown as RemoteImOutputFlushTimer
    const clearedTimers: RemoteImOutputFlushTimer[] = []
    state.timer = timer

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: () => undefined,
      sendText: () => undefined,
      messagesChanged: () => undefined,
      clearTimer: (item) => {
        clearedTimers.push(item)
      }
    })

    expect(chunks).toBe(0)
    expect(state.timer).toBeNull()
    expect(clearedTimers).toEqual([timer])
  })

  it('does not forward thinking/status-only terminal redraws', () => {
    const state = createState(
      [
        'thinking with xhigh effort✢thinking with xhigh effort',
        '354 cache 31.7K total in 32.3K/ out 354|ctx 3%/1.0M|5h 4%|7d 22%',
        'Newspapering…✻Cogitated for 28s❯'
      ].join('\n')
    )
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const changedProjects: Array<string | null> = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: (projectId) => {
        changedProjects.push(projectId)
      }
    })

    expect(chunks).toBe(0)
    expect(messages).toEqual([])
    expect(sentTexts).toEqual([])
    expect(changedProjects).toEqual([])
  })

  it('does not forward untagged terminal output', () => {
    const state = createState(
      'Assistant text.│AddedCLAUDE_CODE_DISABLE_MOUSE_CLICKStodisablemouseclick│Discombobulating…✻Cooked for 8s❯'
    )
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    })

    expect(chunks).toBe(0)
    expect(state.buffer).toBe('')
    expect(messages).toEqual([])
    expect(sentTexts).toEqual([])
  })

  it('forwards only the assistant reply from prompt echo and TUI redraw noise', () => {
    const state = createState(
      [
        '[IM_REPLY] Put final Markdown for IM between full-line ',
        `${REMOTE_IM_REPLY_OPEN_TAG}\r\n`,
        `and ${REMOTE_IM_REPLY_CLOSE_TAG}; text outside tags is ignored.\r\n`,
        '\u001b[20;1HOpus | 5h:19% 7d:28% | ctx:3%/1M | cache:r15.8k+w2.6k | in:8.7k out:2\u001b[K',
        '\u001b[10;1H⏺\r\n',
        `${REMOTE_IM_REPLY_OPEN_TAG}\r\n`,
        '  我是 Claude Code，Anthropic 出品的命令行编程助手。\r\n',
        '  Opus |\r\n',
        '  5h:19%\r\n',
        '  ctx:3%/1M |\r\n',
        '  cache:r15.8k+w2.6k |\r\n',
        '  ● high · /effort\r\n',
        '  ←\r\n',
        '  for\r\n',
        '  agents\r\n',
        '  - 熟悉多语言代码库的查阅、修改与重构\r\n',
        `  ${REMOTE_IM_REPLY_CLOSE_TAG}\r\n`
      ].join(''),
      { outputMaxChunkChars: 500 }
    )
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    })

    const expected = [
      '我是 Claude Code，Anthropic 出品的命令行编程助手。',
      '- 熟悉多语言代码库的查阅、修改与重构'
    ].join('\n')
    expect(chunks).toBe(1)
    expect(messages[0]?.content).toBe(expected)
    expect(sentTexts).toEqual([expected])
  })

  it('forwards only tagged output for the current reply id', () => {
    const state = createState(
      [
        '<remote-im-reply id="old-reply">',
        'old result',
        '</remote-im-reply id="old-reply">',
        REMOTE_IM_REPLY_OPEN_TAG,
        'legacy result',
        REMOTE_IM_REPLY_CLOSE_TAG,
        '<remote-im-reply id="reply-current">',
        'current result',
        '</remote-im-reply id="reply-current">'
      ].join('\n'),
      { outputMaxChunkChars: 500 }
    )
    state.replyId = 'reply-current'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    })

    expect(chunks).toBe(1)
    expect(messages[0]?.content).toBe('current result')
    expect(sentTexts).toEqual(['current result'])
  })

  it('forwards a Codex inline reply without leaking malformed markers', () => {
    const state = createState(
      [
        '<remote-im-reply id="rim-0123456789abcdef你好，有什么需要我帮忙的？',
        '</remote-im-reply id="rim-0123456789abcdef'
      ].join('\n'),
      { outputMaxChunkChars: 500 }
    )
    state.replyId = 'rim-0123456789abcdef'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    })

    expect(chunks).toBe(1)
    expect(messages[0]?.content).toBe('你好，有什么需要我帮忙的？')
    expect(sentTexts).toEqual(['你好，有什么需要我帮忙的？'])
  })

  it('does not forward the same reply id more than once', () => {
    const taggedReply = [
      '<remote-im-reply id="reply-current">',
      'current result',
      '</remote-im-reply id="reply-current">'
    ].join('\n')
    const state = createState(taggedReply, { outputMaxChunkChars: 500 })
    state.replyId = 'reply-current'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    }

    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(1)
    state.buffer += taggedReply
    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(0)

    expect(messages).toHaveLength(1)
    expect(messages[0]?.content).toBe('current result')
    expect(sentTexts).toEqual(['current result'])
  })

  it('forwards compatible Claude marker content without consuming the route', () => {
    const state = createState(readReplyFixture('claude-id-open-legacy-close.txt'), {
      outputMaxChunkChars: 500
,
      remoteDesktopMode: 'disabled' as const,
      remoteDesktopControl: false
    })
    state.replyId = 'rim-current'
    state.sourceKind = 'claude'
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-current'
    }
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const expected =
      'Claude transcript reply with an id-bearing opening marker and a legacy closing marker.'
    let transcriptReply = { content: expected, completed: false }
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined,
      readTranscriptReply: () => transcriptReply
    }

    const chunks = flushRemoteImOutputSession('session-1', state, deps)

    expect(chunks).toBe(1)
    expect(state.consumedReplyId).toBeUndefined()
    expect(messages[0]?.content).toBe(expected)
    expect(sentTexts).toEqual([expected])

    state.buffer = readReplyFixture('claude-id-open-legacy-close.txt')
    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(0)
    expect(messages).toHaveLength(1)
    expect(sentTexts).toEqual([expected])

    state.buffer = [
      '<remote-im-reply id="rim-current">',
      expected,
      '</remote-im-reply id="rim-current">'
    ].join('\n')
    transcriptReply = { content: expected, completed: true }
    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(0)
    expect(state.consumedReplyId).toBe('rim-current')
    expect(messages).toHaveLength(1)
    expect(sentTexts).toEqual([expected])
  })

  it('consumes an exact Claude route once after forwarding its human reply', () => {
    const taggedReply = [
      '<remote-im-reply id="rim-current">',
      'exact Claude reply',
      '</remote-im-reply id="rim-current">'
    ].join('\n')
    const state = createState(taggedReply, { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.sourceKind = 'claude'
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-current'
    }
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined,
      readTranscriptReply: () => ({ content: 'exact Claude reply', completed: true })
    }

    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(1)
    expect(state.consumedReplyId).toBe('rim-current')
    state.buffer = taggedReply
    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(0)
    expect(messages.map((message) => message.content)).toEqual(['exact Claude reply'])
    expect(sentTexts).toEqual(['exact Claude reply'])
  })

  it('keeps a queued Claude continuation alive and forwards its distinct frame', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-first'
    state.pendingReplyIds = ['rim-first']
    state.sourceKind = 'claude'
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-first',
      pendingReplyIds: ['rim-first']
    }
    expect(reserveRemoteImClaudeReplyId(state, 'rim-second')).toBe(true)
    expect(reserveRemoteImClaudeReplyId(state, 'rim-second')).toBe(false)
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const transcriptReplies = [
      {
        content: 'first answer',
        completed: true,
        replyId: 'rim-first',
        completedReplyIds: ['rim-first'],
        frameId: 'assistant-first'
      },
      {
        content: 'second answer',
        completed: true,
        replyId: 'rim-second',
        completedReplyIds: ['rim-second'],
        frameId: 'assistant-second'
      }
    ]
    let transcriptIndex = 0
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined,
      readTranscriptReply: () => transcriptReplies[transcriptIndex] ?? null
    }

    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(1)
    expect(state.pendingReplyIds).toEqual(['rim-second'])
    expect(state.transcript.pendingReplyIds).toEqual(['rim-second'])
    expect(state.awaitingTranscriptCompletion).toBe(true)
    expect(isRemoteImClaudeRouteConsumed(state)).toBe(false)

    transcriptIndex = 1
    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(1)
    expect(state.pendingReplyIds).toEqual([])
    expect(state.awaitingTranscriptCompletion).toBe(false)
    expect(isRemoteImClaudeRouteConsumed(state)).toBe(true)

    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(0)
    expect(messages.map((message) => message.content)).toEqual([
      'first answer',
      'second answer'
    ])
    expect(sentTexts).toEqual(['first answer', 'second answer'])
  })

  it('rolls back a rejected Claude continuation without removing its owner prompt', () => {
    const state = createState('')
    state.replyId = 'rim-first'
    state.pendingReplyIds = ['rim-first']
    state.sourceKind = 'claude'
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-first',
      pendingReplyIds: ['rim-first']
    }

    expect(reserveRemoteImClaudeReplyId(state, 'rim-rejected')).toBe(true)
    expect(rollbackRemoteImClaudeReplyId(state, 'rim-rejected')).toBe(true)
    expect(rollbackRemoteImClaudeReplyId(state, 'rim-rejected')).toBe(false)
    expect(state.pendingReplyIds).toEqual(['rim-first'])
    expect(state.transcript.pendingReplyIds).toEqual(['rim-first'])
    expect(isRemoteImClaudeRouteConsumed(state)).toBe(false)
  })

  it('replays a Codex current reply fixture with TUI noise before forwarding', () => {
    const state = createState(readReplyFixture('codex-current-reply-with-tui-noise.txt'), {
      outputMaxChunkChars: 500
,
      remoteDesktopMode: 'disabled' as const,
      remoteDesktopControl: false
    })
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    })

    const expected = 'Codex reply after terminal UI redraw noise.'
    expect(chunks).toBe(1)
    expect(messages[0]?.content).toBe(expected)
    expect(sentTexts).toEqual([expected])
  })

  it('forwards source-level tagged replies through the normal terminal buffer path', () => {
    const state = createState(
      [
        'codex terminal chrome outside tags',
        '<remote-im-reply id="rim-current">',
        'Source-level reply for IM.',
        '</remote-im-reply id="rim-current">'
      ].join('\n'),
      { outputMaxChunkChars: 500 }
    )
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    state.transcript = {
      kind: 'codex' as 'claude',
      cwd: '/Users/me/work/repo',
      sinceMs: Date.parse('2026-07-09T00:00:00.000Z'),
      replyId: 'rim-current'
    }
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined,
      readTranscriptReply: () => {
        throw new Error('source-level CLIs must not read transcript storage')
      }
    })

    expect(chunks).toBe(1)
    expect(messages[0]?.content).toBe('Source-level reply for IM.')
    expect(sentTexts).toEqual(['Source-level reply for IM.'])
  })

  it('forwards a markerless source-confirmed final reply without intermediate output', () => {
    const state = createState('intermediate text without markers', {
      outputMaxChunkChars: 500
,
      remoteDesktopMode: 'disabled' as const,
      remoteDesktopControl: false
    })
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    }

    expect(flushRemoteImOutputSession('session-1', state, deps)).toBe(0)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        '最终结论：使用源码终态事件转发。'
      )
    ).toBe(1)

    expect(messages.map((message) => message.content)).toEqual(['最终结论：使用源码终态事件转发。'])
    expect(sentTexts).toEqual(['最终结论：使用源码终态事件转发。'])
  })

  it('consumes structured machine assistant and final events without sending IM text', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-machine'
    state.taskId = 'task-machine'
    state.sourceKind = 'codex'
    state.autoReplyToIm = false
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const changedProjects: Array<string | null> = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: (projectId) => changedProjects.push(projectId)
    }

    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-machine',
        state,
        deps,
        '正在处理',
        'assistant-machine-1'
      )
    ).toBe(0)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-machine',
        state,
        deps,
        '处理完成',
        'final-machine-1'
      )
    ).toBe(0)

    expect(messages).toEqual([])
    expect(sentTexts).toEqual([])
    expect(changedProjects).toEqual([])
    expect(state.forwardedStructuredAssistantEventIds).toContain(
      'assistant-machine-1\u0000'
    )
    expect(state.forwardedStructuredTerminalMessageIds).toContain('final-machine-1')
  })

  it('uses an exact terminal marker to consume a matching Claude transcript route', () => {
    const state = createState(
      [
        '<remote-im-reply id="rim-machine">',
        'terminal rendering',
        '</remote-im-reply id="rim-machine">'
      ].join('\n')
    )
    state.autoReplyToIm = false
    state.sourceKind = 'claude'
    state.replyId = 'rim-machine'
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-machine'
    }
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined,
      readTranscriptReply: () => ({ content: 'Claude machine reply', completed: true })
    }

    expect(flushRemoteImOutputSession('session-machine', state, deps)).toBe(0)
    expect(flushRemoteImOutputSession('session-machine', state, deps)).toBe(0)

    expect(state.buffer).toBe('')
    expect(state.consumedReplyId).toBe('rim-machine')
    expect(messages).toEqual([])
    expect(sentTexts).toEqual([])
  })

  it('consumes an empty completed Claude reply envelope without creating an IM message', () => {
    const state = createState(
      [
        '<remote-im-reply id="rim-empty">',
        '</remote-im-reply id="rim-empty">'
      ].join('\n')
    )
    state.replyId = 'rim-empty'
    state.sourceKind = 'claude'
    state.autoReplyToIm = false
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-empty'
    }
    const createMessage = vi.fn()
    const sendText = vi.fn()
    const deps: RemoteImOutputForwardingDeps = {
      createMessage,
      sendText,
      messagesChanged: () => undefined,
      readTranscriptReply: () => ({ content: '', completed: true })
    }

    expect(flushRemoteImOutputSession('session-machine', state, deps)).toBe(0)
    state.buffer = [
      '<remote-im-reply id="rim-empty">',
      '</remote-im-reply id="rim-empty">'
    ].join('\n')
    expect(flushRemoteImOutputSession('session-machine', state, deps)).toBe(0)

    expect(state.buffer).toBe('')
    expect(state.consumedReplyId).toBe('rim-empty')
    expect(createMessage).not.toHaveBeenCalled()
    expect(sendText).not.toHaveBeenCalled()
  })

  it('does not consume exact marker text that exists only in terminal prompt echo', () => {
    const state = createState(
      [
        '[IM_REPLY] Put final Markdown between these markers:',
        'Opening marker:',
        '<remote-im-reply id="rim-echo">',
        'Closing marker:',
        '</remote-im-reply id="rim-echo">',
        'Text outside markers is ignored.'
      ].join('\n')
    )
    state.replyId = 'rim-echo'
    state.sourceKind = 'claude'
    state.autoReplyToIm = false
    state.transcript = {
      kind: 'claude',
      cwd: '/repo',
      sinceMs: 100,
      replyId: 'rim-echo'
    }

    flushRemoteImOutputSession('session-machine', state, {
      createMessage: vi.fn(),
      sendText: vi.fn(),
      messagesChanged: () => undefined,
      readTranscriptReply: () => null
    })

    expect(state.consumedReplyId).toBeUndefined()
  })

  it('forwards every source-authored assistant message immediately', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.taskId = 'task-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '仍在编译，预计还需要一段时间。',
        'message-1',
        'part-1'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '安装包正在上传。',
        'message-2',
        'part-2'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        '编译完成并已发布。',
        'message-final'
      )
    ).toBe(1)

    expect(messages.map((message) => message.content)).toEqual([
      '仍在编译，预计还需要一段时间。',
      '安装包正在上传。',
      '编译完成并已发布。'
    ])
    expect(sentTexts).toEqual([
      '仍在编译，预计还需要一段时间。',
      '安装包正在上传。',
      '编译完成并已发布。'
    ])
  })

  it('stays silent for empty and noise-only assistant events', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.taskId = 'task-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: () => undefined,
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredAssistantOutput('session-1', state, deps, '', 'message-empty')
    ).toBe(0)
    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        'Use /skills to list available skills.',
        'message-noise'
      )
    ).toBe(0)
    expect(messages).toEqual([])
  })

  it('deduplicates reliable retransmission by assistant event identity', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.taskId = 'task-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: () => undefined,
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '正在上传安装包。',
        'message-1',
        'part-1'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '正在上传安装包。',
        'message-1',
        'part-1'
      )
    ).toBe(0)
    expect(messages.map((message) => message.content)).toEqual(['正在上传安装包。'])
  })

  it('allows identical text from distinct assistant events', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.taskId = 'task-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: () => undefined,
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '相同但独立的回复。',
        'message-1',
        'part-1'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '相同但独立的回复。',
        'message-2',
        'part-2'
      )
    ).toBe(1)
    expect(messages.map((message) => message.content)).toEqual([
      '相同但独立的回复。',
      '相同但独立的回复。'
    ])
  })

  it('does not resend a source-level final aggregate already emitted as assistant text', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: () => undefined,
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '第一段',
        'message-1:part-1',
        'part-1'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '第二段',
        'message-1:part-2',
        'part-2'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        '第一段\n第二段',
        'message-1:final'
      )
    ).toBe(0)
    expect(messages.map((message) => message.content)).toEqual(['第一段', '第二段'])
  })

  it('forwards a distinct final after immediate assistant output', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: () => undefined,
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredAssistantOutput(
        'session-1',
        state,
        deps,
        '我先检查构建日志。',
        'message-commentary'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        '构建完成，测试通过。',
        'message-final'
      )
    ).toBe(1)
    expect(messages.map((message) => message.content)).toEqual([
      '我先检查构建日志。',
      '构建完成，测试通过。'
    ])
  })

  it('deduplicates retransmission of the same structured terminal event', () => {
    const tagged = [
      '<remote-im-reply id="rim-current">',
      'marker reply',
      '</remote-im-reply id="rim-current">'
    ].join('\n')
    const state = createState(tagged, { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    const sentTexts: string[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: () => undefined,
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredFinalOutput('session-1', state, deps, tagged, 'event-final-1')
    ).toBe(1)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        'marker reply',
        'event-final-1'
      )
    ).toBe(0)
    expect(sentTexts).toEqual(['marker reply'])
  })

  it('does not use reply id as structured terminal event deduplication key', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    const sentTexts: string[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: () => undefined,
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    }

    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        'first terminal event',
        'event-final-1'
      )
    ).toBe(1)
    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        deps,
        'later terminal event',
        'event-final-2'
      )
    ).toBe(1)
    expect(sentTexts).toEqual([
      'first terminal event',
      'later terminal event'
    ])
  })

  it('forwards a source-confirmed final reply even when its text has a stale reply marker', () => {
    const state = createState('', { outputMaxChunkChars: 500 })
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const tagged = [
      '<remote-im-reply id="rim-other">',
      'reply for another request',
      '</remote-im-reply id="rim-other">'
    ].join('\n')

    expect(
      forwardRemoteImStructuredFinalOutput(
        'session-1',
        state,
        {
          createMessage: (input) => messages.push(input),
          sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
          messagesChanged: () => undefined
        },
        tagged
      )
    ).toBe(1)

    expect(messages.map((message) => message.content)).toEqual(['reply for another request'])
    expect(sentTexts).toEqual(['reply for another request'])
    expect(resolveRemoteImStructuredFinalContent(tagged, 'rim-current')).toEqual({
      content: 'reply for another request',
      source: 'fallback-marker',
      markerReplyIdMismatch: true
    })
  })

  it('forwards only the latest stale marker body from a structured final event', () => {
    const tagged = [
      '<remote-im-reply id="rim-old-1">',
      'older progress',
      '</remote-im-reply id="rim-old-1">',
      '<remote-im-reply id="rim-old-2">',
      'latest final result',
      '</remote-im-reply id="rim-old-2">'
    ].join('\n')

    expect(resolveRemoteImStructuredFinalContent(tagged, 'rim-current')).toEqual({
      content: 'latest final result',
      source: 'fallback-marker',
      markerReplyIdMismatch: true
    })
  })

  it('forwards a completed terminal reply once after an incomplete marker was buffered', () => {
    const state = createState(
      ['terminal noise', '<remote-im-reply id="rim-current">', 'partial'].join('\n'),
      { outputMaxChunkChars: 500 }
    )
    state.replyId = 'rim-current'
    state.sourceKind = 'codex'
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const deps: RemoteImOutputForwardingDeps = {
      createMessage: (input) => messages.push(input),
      sendText: (_projectId, _toUserId, text) => sentTexts.push(text),
      messagesChanged: () => undefined
    }
    const complete = [
      '<remote-im-reply id="rim-current">',
      'complete terminal reply',
      '</remote-im-reply id="rim-current">'
    ].join('\n')

    expect(
      forwardRemoteImStructuredFinalOutput('session-1', state, deps, complete, 'event-final-1')
    ).toBe(1)
    expect(
      forwardRemoteImStructuredFinalOutput('session-1', state, deps, complete, 'event-final-1')
    ).toBe(0)
    expect(messages.map((message) => message.content)).toEqual(['complete terminal reply'])
    expect(sentTexts).toEqual(['complete terminal reply'])
  })

  it('prefers raw Claude transcript Markdown over terminal-rendered table fragments', () => {
    const terminalRenderedTable = [
      `${REMOTE_IM_REPLY_OPEN_TAG}\r\n`,
      '│ 目录 │ 作用 │ │ chrome/ │ 浏览器主体（UI、标签页、 │\r\n',
      '目录 │ 作用 │ │ 浏览器主体（UI 标签页、扩展） │ │ content/ `third │ │\r\n',
      `${REMOTE_IM_REPLY_CLOSE_TAG}\r\n`
    ].join('')
    const state = createState(terminalRenderedTable, {
      outputMaxChunkChars: 500
,
      remoteDesktopMode: 'disabled' as const,
      remoteDesktopControl: false
    })
    state.transcript = {
      kind: 'claude',
      cwd: '/Users/me/work/repo',
      sinceMs: Date.parse('2026-06-29T00:00:05.000Z')
    }
    const transcriptMarkdown = [
      '## 目录结构',
      '| 目录 | 作用 |',
      '|------|------|',
      '| `chrome/` | 浏览器主体（UI、标签页、扩展） |',
      '| `content/` | 核心渲染引擎 |'
    ].join('\n')
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const chunks = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined,
      readTranscriptReply: () => ({ content: transcriptMarkdown, completed: true })
    })

    expect(chunks).toBe(1)
    expect(messages[0]?.content).toBe(transcriptMarkdown)
    expect(sentTexts).toEqual([transcriptMarkdown])
    expect(state.buffer).toBe('')
  })

  it('does not infer image messages from AICLI text output', () => {
    const state = createState(
      [
        `${REMOTE_IM_REPLY_OPEN_TAG}\n`,
        '截图如下：![desktop](/Users/me/MultiAICode/remote-im/images/desktop_shot.png)\n',
        `${REMOTE_IM_REPLY_CLOSE_TAG}`
      ].join(''),
      { outputMaxChunkChars: 500 }
    )
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []
    const sendImage = vi.fn()

    const deps: RemoteImOutputForwardingDeps & { sendImage: typeof sendImage } = {
      now: () => 1234,
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      sendImage,
      messagesChanged: () => undefined
    }

    const chunks = flushRemoteImOutputSession('session-1', state, deps)

    expect(chunks).toBe(1)
    expect(sentTexts).toEqual([
      '截图如下：![desktop](/Users/me/MultiAICode/remote-im/images/desktop_shot.png)'
    ])
    expect(messages).toEqual([
      expect.objectContaining({
        projectId: 'project-1',
        sessionId: 'session-1',
        toUserId: 'master_desktop',
        content: '截图如下：![desktop](/Users/me/MultiAICode/remote-im/images/desktop_shot.png)',
        status: 'streaming',
        sentToImAt: null
      })
    ])
    expect(messages[0]).not.toHaveProperty('kind')
    expect(sendImage).not.toHaveBeenCalled()
  })

  it('keeps image-looking AICLI output as text when chunking', () => {
    const state = createState(
      [
        `${REMOTE_IM_REPLY_OPEN_TAG}\n`,
        '截图如下：![desktop](/Users/me/MultiAICode/remote-im/images/desktop_shot.png)\n',
        `${REMOTE_IM_REPLY_CLOSE_TAG}`
      ].join(''),
      { outputMaxChunkChars: 20 }
    )
    const sendImage = vi.fn()

    const deps: RemoteImOutputForwardingDeps & { sendImage: typeof sendImage } = {
      createMessage: () => undefined,
      sendText: () => undefined,
      sendImage,
      messagesChanged: () => undefined
    }

    const chunks = flushRemoteImOutputSession('session-1', state, deps)

    expect(chunks).toBeGreaterThan(1)
    expect(sendImage).not.toHaveBeenCalled()
  })

  it('keeps an incomplete tagged reply buffered until the close tag arrives', () => {
    const state = createState(`noise\n${REMOTE_IM_REPLY_OPEN_TAG}\nhello`, {
      outputMaxChunkChars: 100
,
      remoteDesktopMode: 'disabled' as const,
      remoteDesktopControl: false
    })
    const messages: CreateRemoteImMessageInput[] = []
    const sentTexts: string[] = []

    const firstFlush = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    })

    expect(firstFlush).toBe(0)
    expect(state.buffer).toBe(`${REMOTE_IM_REPLY_OPEN_TAG}\nhello`)
    expect(messages).toEqual([])
    expect(sentTexts).toEqual([])

    state.buffer += `\n${REMOTE_IM_REPLY_CLOSE_TAG}`
    const secondFlush = flushRemoteImOutputSession('session-1', state, {
      createMessage: (input) => {
        messages.push(input)
      },
      sendText: (_projectId, _toUserId, text) => {
        sentTexts.push(text)
      },
      messagesChanged: () => undefined
    })

    expect(secondFlush).toBe(1)
    expect(state.buffer).toBe('')
    expect(messages[0]?.content).toBe('hello')
    expect(sentTexts).toEqual(['hello'])
  })
})

it('preserves one logical step and its turn across native IM text chunks', () => {
  const state = createState('', { outputMaxChunkChars: 4 })
  const sendText = vi.fn()
  const deps = { sendText, createMessage: vi.fn(), messagesChanged: vi.fn() }
  forwardRemoteImStructuredAssistantOutput('room', state, deps, 'abcdefgh', 'event', 'step', 'turn')
  expect(sendText.mock.calls.map(c => c[2]).join('')).toBe('abcdefgh')
  expect(sendText.mock.calls.map(c => c[4])).toEqual([1,2].map(index => ({
    ns:'mai.conversation', v:1, kind:'message', sessionId:'room', turnId:'turn', id:'step',
    fragment:{index,count:2}
  })))
  forwardRemoteImStructuredFinalOutput('room', state, deps, 'done', 'final', 'turn')
  expect(sendText.mock.calls.at(-1)?.[4]).toMatchObject({kind:'result', id:'final', turnId:'turn',state:'completed'})
})
