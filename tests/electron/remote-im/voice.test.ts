import { expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RemoteImConfig, RemoteImMessage } from '../../../electron/remote-im/types.js'
import { createRemoteImRouter } from '../../../electron/remote-im/router.js'
import { cacheRemoteImAudio } from '../../../electron/remote-im/audioCache.js'

const config: RemoteImConfig = {
  provider: 'tencent-im',
  sdkAppId: 1400000000,
  desktopUserId: 'desktop_bot',
  userSigMode: 'endpoint',
  userSigEndpoint: 'https://example.test/sig',
  userSigSecretKey: '',
  friendUserIds: ['phone_admin'],
  outputFlushIntervalMs: 2000,
  outputMaxChunkChars: 1200,
  remoteDesktopMode: 'disabled' as const,
  remoteDesktopControl: false
}

function createMessageStore() {
  const messages: RemoteImMessage[] = []
  let nextId = 1
  return {
    messages,
    create(input: Omit<RemoteImMessage, 'id'>): RemoteImMessage {
      if (input.remoteMessageId !== null) {
        const existing = messages.find(
          (message) =>
            message.provider === input.provider && message.remoteMessageId === input.remoteMessageId
        )
        if (existing) return existing
      }
      const message = { ...input, id: nextId++ }
      messages.push(message)
      return message
    },
    updateStatus(id: number, patch: Partial<RemoteImMessage>) {
      const message = messages.find((item) => item.id === id)
      if (message) Object.assign(message, patch)
      return message ?? null
    },
    findByRemoteMessageId(provider: RemoteImMessage['provider'], remoteMessageId: string) {
      return (
        messages.find(
          (message) => message.provider === provider && message.remoteMessageId === remoteMessageId
        ) ?? null
      )
    }
  }
}

const message = {
  projectId: 'project-1',
  remoteMessageId: 'voice-1',
  fromUserId: 'phone_admin',
  toUserId: 'desktop_bot',
  audioUrl: 'https://example.myqcloud.com/voice?signature=never-forward',
  durationSeconds: 2,
  origin: 'human' as const,
  createdAt: 100
}
const attachment = { type: 'audio' as const, localPath: '/private/recording.m4a', mimeType: 'audio/mp4' }

function setup() {
  const store = createMessageStore()
  const sendUser = vi.fn(async (_session: string, _text: string, _options?: unknown) => ({ ok: true }))
  const sendImText = vi.fn(async () => ({ ok: true }))
  const prepareAudio = vi.fn(async () => attachment)
  const resolveSession = vi.fn(() => ({
    sessionId: 'voice-session',
    targetRepo: 'repo',
    sourceKind: 'codex' as const
  }))
  const router = createRemoteImRouter({
    getConfig: () => config,
    resolveSession,
    sendUser,
    sendImText,
    prepareAudio,
    store
  })
  return { store, sendUser, sendImText, prepareAudio, router }
}

it('delivers native voice to a Codex session without a transcription backend', async () => {
  const { store, sendUser, prepareAudio, router } = setup()
  const [first, duplicate] = await Promise.all([
    router.handleIncomingAudio(message),
    router.handleIncomingAudio(message)
  ])
  expect(first.ok && duplicate.ok).toBe(true)
  expect(prepareAudio).toHaveBeenCalledOnce()
  expect(sendUser).toHaveBeenCalledOnce()
  expect(sendUser).toHaveBeenCalledWith(
    'voice-session',
    expect.stringContaining('语音消息'),
    expect.objectContaining({
      inputOrigin: 'remote-im',
      replyId: expect.any(String),
      taskId: expect.any(String),
      attachments: [attachment]
    })
  )
  expect(store.messages[0]).toMatchObject({
    status: 'sent-to-aicli',
    sessionId: 'voice-session',
    content: '[语音消息 2s]'
  })
  expect(JSON.stringify([store.messages, sendUser.mock.calls])).not.toContain('never-forward')
})

it('rejects unknown senders before download and contains download failures', async () => {
  const { router, sendUser, prepareAudio, sendImText } = setup()
  await router.handleIncomingAudio({ ...message, fromUserId: 'unknown', remoteMessageId: 'foreign' })
  expect(prepareAudio).not.toHaveBeenCalled()
  prepareAudio.mockRejectedValueOnce(Error('语音下载失败'))
  const result = await router.handleIncomingAudio(message)
  expect(result.ok).toBe(false)
  expect(sendUser).not.toHaveBeenCalled()
  expect(sendImText).toHaveBeenCalledOnce()
})

it('downloads a signed original without cookies, checks bytes and never follows a redirect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'im-voice-'))
  try {
    const raw = Buffer.from('00000020667479704d34412000000200', 'hex')
    const fetcher = vi.fn(async () => new Response(raw))
    const result = await cacheRemoteImAudio(dir, message, fetcher)
    expect(result).toMatchObject({ type: 'audio', mimeType: 'audio/mp4' })
    expect(await readFile(result.localPath)).toEqual(raw)
    expect(fetcher).toHaveBeenCalledWith(
      message.audioUrl,
      expect.objectContaining({ redirect: 'error', credentials: 'omit' })
    )
    // lite-chat lists both of these rich-media hosts. Reject lookalikes
    // before invoking the downloader and never follow a redirect.
    for (const host of ['rich.my-imcloud.com', 'imrich.qcloud.com']) {
      const audioUrl = `https://${host}/voice.m4a?test=1`
      const cached = await cacheRemoteImAudio(dir, { ...message, audioUrl }, fetcher)
      expect(await readFile(cached.localPath)).toEqual(raw)
    }
    const calls = fetcher.mock.calls.length
    for (const audioUrl of [
      'https://example.myqcloud.com.invalid/a', 'file:///file', 'http://127.0.0.1/a',
      'https://rich.my-imcloud.com.invalid/a', 'https://other.my-imcloud.com/a',
      'http://rich.my-imcloud.com/a', 'https://user@rich.my-imcloud.com/a', 'https://rich.my-imcloud.com:8443/a'
    ]) {
      await expect(cacheRemoteImAudio(dir, { ...message, audioUrl }, fetcher)).rejects.toThrow('地址')
    }
    expect(fetcher).toHaveBeenCalledTimes(calls)
    await expect(cacheRemoteImAudio(dir, { ...message, sizeBytes: 19 }, fetcher)).rejects.toThrow('完整')
    await expect(cacheRemoteImAudio(dir, message, async () => new Response('not audio'))).rejects.toThrow(
      '格式'
    )
    await expect(
      cacheRemoteImAudio(dir, message, async () => {
        throw Error(message.audioUrl)
      })
    ).rejects.toThrow(/^语音下载失败或文件不完整，请重新发送$/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// MediaRecorder on Android emits 16 kHz mono AAC-LC with one ADTS header
// per access unit. The MP4 container must leave the encoded payload untouched.
it('wraps Android ADTS without re-encoding and fails closed on a truncated frame', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'im-aac-'))
  try {
    const unit = Buffer.from([0x01, 0x18, 0x20, 0x07])
    const frame = Buffer.concat([Buffer.from([0xff, 0xf1, 0x60, 0x40, 0x01, 0x7f, 0xfc]), unit])
    const raw = Buffer.concat([frame, frame])
    const result = await cacheRemoteImAudio(dir, message, async () => new Response(raw))
    expect(result.mimeType).toBe('audio/mp4')
    const m4a = await readFile(result.localPath)
    const offset = m4a.indexOf('mdat') + 4
    expect(m4a.subarray(offset, offset + unit.length * 2)).toEqual(Buffer.concat([unit, unit]))
    await expect(
      cacheRemoteImAudio(dir, message, async () => new Response(raw.subarray(0, -1)))
    ).rejects.toThrow('AAC')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('does not start an automatic reply chain for a machine-origin voice', async () => {
  const { router, sendUser, sendImText } = setup()
  await router.handleIncomingAudio({ ...message, origin: 'machine' })
  expect(sendUser).toHaveBeenCalledWith('voice-session', expect.any(String), {
    inputOrigin: 'remote-im-machine',
    displayText: expect.any(String),
    attachments: [attachment]
  })
  expect(sendImText).not.toHaveBeenCalled()
})
