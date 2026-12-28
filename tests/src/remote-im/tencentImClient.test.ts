import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteImApprovalRequestInteraction,
  RemoteImGitDiffArtifact
} from '../../../electron/remote-im/types.js'
import {
  connectTencentImClient,
  createRemoteImActivityData,
  createRemoteImCloudCustomData,
  extractTencentImAudioMessages,
  extractTencentImFileMessages,
  extractTencentImImageMessages,
  extractTencentImMessageParts,
  extractTencentImTextMessages,
  extractUserSig,
  generateTencentUserSig,
  inspectTencentUserSigLifetime,
  extractTencentImRoamedTextMessages,
  getSentRemoteMessageId,
  parseRemoteImCloudMetadata,
  parseRemoteImActivityData,
  parseRemoteImMessageOrigin
} from '../../../src/remote-im/tencentImClient.js'

const sdkMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  let loginUser = ''
  const chat = {
    setLogLevel: vi.fn(),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler)
    }),
    off: vi.fn(),
    isReady: vi.fn(() => false),
    getLoginUser: vi.fn(() => loginUser),
    login: vi.fn(async ({ userID }: { userID: string }) => {
      loginUser = userID
      return { code: 0, message: 'OK' }
    }),
    logout: vi.fn(async () => {
      loginUser = ''
    }),
    destroy: vi.fn(async () => undefined),
    getFriendList: vi.fn(async () => ({
      data: [
        { userID: 'friend-a' },
        { userID: 'friend-b' }
      ]
    })),
    createFileMessage: vi.fn((message: unknown) => message),
    createImageMessage: vi.fn((message: unknown) => message),
    createVideoMessage: vi.fn((message: unknown) => message),
    createTextMessage: vi.fn((message: unknown) => message),
    createCustomMessage: vi.fn((message: unknown) => message),
    sendMessage: vi.fn(async (_message: unknown, _options?: unknown) => ({ code: 0, message: 'OK' }))
  }
  const sdk = {
    create: vi.fn(() => chat),
    EVENT: {
      MESSAGE_RECEIVED: 'messageReceived',
      SDK_READY: 'sdkReady',
      SDK_NOT_READY: 'sdkNotReady',
      FRIEND_LIST_UPDATED: 'friendListUpdated'
    },
    TYPES: {
      CONV_C2C: 'C2C',
      KICKED_OUT_MULT_ACCOUNT: 'multipleAccount',
      KICKED_OUT_MULT_DEVICE: 'multipleDevice',
      KICKED_OUT_USERSIG_EXPIRED: 'userSigExpired',
      KICKED_OUT_REST_API: 'REST_API_Kick'
    }
  }
  return {
    chat,
    handlers,
    sdk,
    setLoginUser: (userID: string) => {
      loginUser = userID
    }
  }
})

vi.mock('@tencentcloud/lite-chat', () => ({
  default: sdkMock.sdk
}))

// 连接用的最小可用配置。仓库里既有用例是整段内联的，新增用例复用这个工厂即可。
function baseConfig() {
  return {
    provider: 'tencent-im' as const,
    sdkAppId: 1600148979,
    desktopUserId: 'desktop-a',
    userSigMode: 'endpoint' as const,
    userSigEndpoint: 'https://example.test/sig',
    userSigSecretKey: '',
    friendUserIds: ['phone-user'],
    outputFlushIntervalMs: 1000,
    outputMaxChunkChars: 1200,
    remoteDesktopMode: 'disabled' as const,
    remoteDesktopControl: false
  }
}

describe('tencent IM client helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    sdkMock.handlers.clear()
    sdkMock.setLoginUser('')
    sdkMock.chat.isReady.mockReturnValue(false)
    sdkMock.chat.login.mockImplementation(async ({ userID }: { userID: string }) => {
      sdkMock.setLoginUser(userID)
      return { code: 0, message: 'OK' }
    })
    sdkMock.chat.getFriendList.mockResolvedValue({
      data: [
        { userID: 'friend-a' },
        { userID: 'friend-b' }
      ]
    })
    sdkMock.chat.sendMessage.mockResolvedValue({ code: 0, message: 'OK' })
  })

  it('extracts UserSig from supported endpoint response shapes', () => {
    expect(extractUserSig({ userSig: 'sig-1' })).toBe('sig-1')
    expect(extractUserSig({ ok: true, userSig: 'sig-2' })).toBe('sig-2')
    expect(() => extractUserSig({ ok: false })).toThrow('凭证接口响应缺少有效凭证')
  })

  it('round-trips versioned Remote IM origin metadata and rejects invalid values', () => {
    expect(parseRemoteImMessageOrigin(createRemoteImCloudCustomData('human'))).toBe('human')
    expect(parseRemoteImMessageOrigin(createRemoteImCloudCustomData('machine'))).toBe('machine')
    expect(parseRemoteImMessageOrigin('{"namespace":"other","version":1,"origin":"human"}')).toBeUndefined()
    expect(parseRemoteImMessageOrigin('{"namespace":"multi-ai-code","version":1,"origin":"robot"}')).toBeUndefined()
    expect(parseRemoteImMessageOrigin('not-json')).toBeUndefined()
    expect(parseRemoteImMessageOrigin(undefined)).toBeUndefined()
  })

  it('carries the same conversation identity for native text and transient activity', () => {
    const event = {ns:'mai.conversation',v:1,kind:'message',sessionId:'work',turnId:'task',id:'reply'} as const
    const metadata = JSON.parse(createRemoteImCloudCustomData('machine', undefined, undefined, undefined, event))
    expect(metadata.conversation).toEqual(event)
    expect(metadata.text).toBeUndefined()
    const activity = {...event,kind:'activity',state:'running',seq:1} as const
    const bytes = createRemoteImActivityData({
      activityId:'step1', sequence:1,kind:'machine-working',active:true,
      startedAtMs:1000,taskStartedAtMs:1000,ttlMs:12000,conversation:activity
    })
    expect(JSON.parse(bytes).conversation).toEqual(activity)
  })

  it('round-trips bounded ephemeral activity signals', () => {
    const encoded = createRemoteImActivityData({
      activityId: 'turn:task-1',
      sequence: 1,
      kind: 'machine-tool',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })
    expect(parseRemoteImActivityData(encoded)).toEqual({
      activityId: 'turn:task-1',
      sequence: 1,
      kind: 'machine-tool',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })
    expect(parseRemoteImActivityData(new TextEncoder().encode(encoded))).toEqual({
      activityId: 'turn:task-1',
      sequence: 1,
      kind: 'machine-tool',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })
    expect(parseRemoteImActivityData({
      namespace: 'multi-ai-code-activity',
      version: 1,
      activityId: 'legacy:1',
      sequence: 1,
      kind: 'machine-thinking',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })).toBeUndefined()
    expect(parseRemoteImActivityData({
      namespace: 'multi-ai-code-activity',
      version: 2,
      activityId: 'incomplete:1',
      sequence: 1,
      kind: 'machine-thinking',
      active: true,
      ttlMs: 12_000
    })).toBeUndefined()
    expect(parseRemoteImActivityData('{"namespace":"other"}')).toBeUndefined()
    expect(parseRemoteImActivityData({
      namespace: 'multi-ai-code-activity',
      version: 2,
      activityId: '../bad',
      sequence: 1,
      kind: 'human-typing',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })).toBeUndefined()
  })

  it('round-trips v2 approval interactions and rejects old or wrong-direction metadata', () => {
    const request: RemoteImApprovalRequestInteraction = {
      kind: 'approval-request',
      token: 'approval-wire-1',
      actions: ['approve-once', 'approve-prefix', 'reject']
    }
    const decision = {
      kind: 'approval-decision' as const,
      token: 'approval-wire-1',
      action: 'approve-once' as const
    }
    const resolution = {
      kind: 'approval-resolved' as const,
      token: 'approval-wire-1',
      outcome: 'auto-declined' as const
    }

    expect(parseRemoteImCloudMetadata(createRemoteImCloudCustomData('machine', request))).toEqual({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'machine',
      interaction: request
    })
    expect(parseRemoteImCloudMetadata(createRemoteImCloudCustomData('human', decision))).toEqual({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'human',
      interaction: decision
    })
    expect(parseRemoteImCloudMetadata(createRemoteImCloudCustomData('machine', resolution))).toEqual({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'machine',
      interaction: resolution
    })
    expect(
      parseRemoteImCloudMetadata(createRemoteImCloudCustomData('human', request))
    ).toBeUndefined()
    expect(
      parseRemoteImCloudMetadata(createRemoteImCloudCustomData('machine', decision))
    ).toBeUndefined()
    expect(
      parseRemoteImCloudMetadata(createRemoteImCloudCustomData('human', resolution))
    ).toBeUndefined()
    expect(
      parseRemoteImCloudMetadata('{"namespace":"multi-ai-code","version":1,"origin":"human"}')
    ).toBeUndefined()
  })

  it('accepts metadata from a newer protocol version and rejects only older ones', () => {
    // 闸门只挡「比我们旧」的：新增可选字段时各端不必同一天发版。
    expect(
      parseRemoteImCloudMetadata(
        '{"namespace":"multi-ai-code","version":3,"origin":"human","somethingNew":1}'
      )
    ).toMatchObject({ origin: 'human', version: 3 })
    expect(
      parseRemoteImCloudMetadata('{"namespace":"multi-ai-code","version":1,"origin":"human"}')
    ).toBeUndefined()
  })

  it('drops only the quote when it is malformed, never the origin', () => {
    // 引用解析失败如果连带废掉整个元数据，origin 会一起丢，
    // 一条人发的消息会被降级成保守策略——比少个引用块严重得多。
    expect(
      parseRemoteImCloudMetadata(
        '{"namespace":"multi-ai-code","version":2,"origin":"human","quote":{"sender":"bot"}}'
      )
    ).toEqual({ namespace: 'multi-ai-code', version: 2, origin: 'human' })
    expect(
      parseRemoteImCloudMetadata(
        '{"namespace":"multi-ai-code","version":2,"origin":"human","quote":"not-an-object"}'
      )
    ).toEqual({ namespace: 'multi-ai-code', version: 2, origin: 'human' })
  })

  it('reads caption placement as an additive optional v2 metadata key', () => {
    expect(
      parseRemoteImCloudMetadata(
        JSON.stringify({
          namespace: 'multi-ai-code',
          version: 2,
          origin: 'human',
          captionAbove: true
        })
      )
    ).toEqual({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'human',
      captionAbove: true
    })
    expect(parseRemoteImCloudMetadata(createRemoteImCloudCustomData('human'))).toEqual({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'human'
    })
    // 只有严格的 true 才启用；false/其它类型都等同于键缺失。
    expect(
      parseRemoteImCloudMetadata(
        '{"namespace":"multi-ai-code","version":2,"origin":"human","captionAbove":false}'
      )
    ).toEqual({ namespace: 'multi-ai-code', version: 2, origin: 'human' })
  })

  it('round-trips a validated git-diff artifact and rejects corrupted integrity metadata', () => {
    const artifact: RemoteImGitDiffArtifact = {
      schema: 'git-diff/v1',
      id: 'diff-artifact-1234',
      repositoryName: 'multi-ai-code',
      source: {
        kind: 'commit',
        label: '提交 HEAD',
        requestedRef: 'HEAD',
        baseOid: '1'.repeat(40),
        headOid: '2'.repeat(40)
      },
      files: 2,
      additions: 12,
      deletions: 3,
      sha256: 'a'.repeat(64),
      sizeBytes: 4096,
      complete: true
    }

    expect(
      parseRemoteImCloudMetadata(
        createRemoteImCloudCustomData('machine', undefined, artifact)
      )
    ).toEqual({
      namespace: 'multi-ai-code',
      version: 2,
      origin: 'machine',
      artifact
    })
    expect(
      parseRemoteImCloudMetadata(
        JSON.stringify({
          namespace: 'multi-ai-code',
          version: 2,
          origin: 'machine',
          artifact: { ...artifact, sha256: 'not-a-digest' }
        })
      )
    ).toBeUndefined()
  })

  it('extracts C2C text messages from Tencent message events', () => {
    const messages = extractTencentImTextMessages({
      data: [
        {
          ID: 'msg-1',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMTextElem',
          payload: { text: 'hello' },
          cloudCustomData: createRemoteImCloudCustomData('human'),
          time: 1782238800
        },
        {
          ID: 'msg-2',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMImageElem',
          payload: {}
        }
      ]
    })

    expect(messages).toEqual([
      {
        remoteMessageId: 'msg-1',
        fromUserId: 'phone_admin',
        toUserId: 'desktop_bot',
        text: 'hello',
        origin: 'human',
        createdAt: 1782238800000
      }
    ])
  })

  it('extracts a validated approval request from text message cloud metadata', () => {
    const interaction: RemoteImApprovalRequestInteraction = {
      kind: 'approval-request',
      token: 'approval-wire-2',
      actions: ['approve-once', 'reject']
    }
    expect(
      extractTencentImTextMessages({
        data: [
          {
            ID: 'approval-message-1',
            from: 'desktop_bot',
            to: 'phone_admin',
            payload: { text: 'Codex 请求执行一条高风险命令' },
            cloudCustomData: createRemoteImCloudCustomData('machine', interaction)
          }
        ]
      })[0]
    ).toMatchObject({ origin: 'machine', interaction })
  })

  it('extracts C2C audio messages from Tencent message events', () => {
    const messages = extractTencentImAudioMessages({
      data: [
        {
          ID: 'voice-1',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMSoundElem',
          cloudCustomData: createRemoteImCloudCustomData('machine'),
          payload: {
            url: 'https://cos.example.test/voice.amr',
            uuid: 'sound-uuid-1',
            duration: 4,
            size: 2048
          },
          time: 1782238800
        },
        {
          ID: 'msg-2',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMTextElem',
          payload: { text: 'hello' }
        }
      ]
    })

    expect(messages).toEqual([
      {
        remoteMessageId: 'voice-1',
        fromUserId: 'phone_admin',
        toUserId: 'desktop_bot',
        audioUrl: 'https://cos.example.test/voice.amr',
        durationSeconds: 4,
        sizeBytes: 2048,
        uuid: 'sound-uuid-1',
        origin: 'machine',
        createdAt: 1782238800000
      }
    ])
  })

  it('extracts C2C image messages from Tencent message events', () => {
    const messages = extractTencentImImageMessages({
      data: [
        {
          ID: 'image-1',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMImageElem',
          cloudCustomData: createRemoteImCloudCustomData('machine'),
          payload: {
            uuid: 'image-uuid-1',
            imageInfoArray: [
              {
                type: 1,
                url: 'https://cos.example.test/thumb.png',
                width: 160,
                height: 120,
                size: 512
              },
              {
                type: 3,
                url: 'https://cos.example.test/original.png',
                width: 640,
                height: 480,
                size: 4096
              }
            ]
          },
          time: 1782238800
        },
        {
          ID: 'msg-2',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMTextElem',
          payload: { text: 'hello' }
        }
      ]
    })

    expect(messages).toEqual([
      {
        remoteMessageId: 'image-1',
        fromUserId: 'phone_admin',
        toUserId: 'desktop_bot',
        imageUrl: 'https://cos.example.test/original.png',
        thumbnailUrl: 'https://cos.example.test/thumb.png',
        width: 640,
        height: 480,
        sizeBytes: 4096,
        uuid: 'image-uuid-1',
        fileName: null,
        mimeType: null,
        origin: 'machine',
        createdAt: 1782238800000
      }
    ])
  })

  it('merges an image and its caption from a single multi-element message', () => {
    // 腾讯 Web SDK 把多元素消息压成一条 Message：公开 type/payload 取首个元素（图片），
    // 配文藏在 _elements[1]。extractTencentImMessageParts 应把图片与配文一并读出。
    const imageElement = {
      type: 'TIMImageElem',
      content: {
        uuid: 'image-uuid-1',
        imageInfoArray: [{ type: 3, url: 'https://cos.example.test/original.png', width: 640, height: 480, size: 4096 }]
      }
    }
    const textElement = { type: 'TIMTextElem', content: { text: '看这张图' } }

    const parts = extractTencentImMessageParts({
      ID: 'combo-1',
      from: 'phone_admin',
      to: 'desktop_bot',
      type: 'TIMImageElem',
      payload: imageElement.content,
      _elements: [imageElement, textElement],
      time: 1782238800
    })

    expect(parts.image?.imageUrl).toBe('https://cos.example.test/original.png')
    expect(parts.caption).toBe('看这张图')
    expect(parts.captionAbove).toBe(false)
    expect(parts.file).toBeNull()
    expect(parts.audio).toBeNull()
  })

  it('merges caption and image regardless of element order', () => {
    const textElement = { type: 'TIMTextElem', content: { text: '先文字后图片' } }
    const imageElement = {
      type: 'TIMImageElem',
      content: { imageInfoArray: [{ type: 3, url: 'https://cos.example.test/pic.png', width: 100, height: 80,
        size: 900 }] }
    }

    // 文本元素在前：公开 type/payload 会是文本，仅靠公开字段会漏掉图片；靠 _elements 才完整。
    const parts = extractTencentImMessageParts({
      ID: 'combo-2',
      from: 'phone_admin',
      type: 'TIMTextElem',
      payload: textElement.content,
      _elements: [textElement, imageElement],
      cloudCustomData: JSON.stringify({
        namespace: 'multi-ai-code',
        version: 2,
        origin: 'human',
        captionAbove: true
      })
    })

    expect(parts.image?.imageUrl).toBe('https://cos.example.test/pic.png')
    expect(parts.caption).toBe('先文字后图片')
    // 排版只看 metadata，元素顺序只负责保证附件不丢。
    expect(parts.captionAbove).toBe(true)
  })

  it('falls back to the single public element when _elements is absent', () => {
    const textOnly = extractTencentImMessageParts({
      ID: 'text-1',
      from: 'phone_admin',
      type: 'TIMTextElem',
      payload: { text: 'just text' }
    })
    expect(textOnly.caption).toBe('just text')
    expect(textOnly.image).toBeNull()

    const imageOnly = extractTencentImMessageParts({
      ID: 'image-only',
      from: 'phone_admin',
      type: 'TIMImageElem',
      payload: { imageInfoArray: [{ type: 3, url: 'https://cos.example.test/solo.png', size: 10 }] }
    })
    expect(imageOnly.image?.imageUrl).toBe('https://cos.example.test/solo.png')
    expect(imageOnly.caption).toBeNull()
  })

  it('extracts C2C file messages of any type from Tencent message events', () => {
    const messages = extractTencentImFileMessages({
      data: [
        {
          ID: 'file-1',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMFileElem',
          cloudCustomData: createRemoteImCloudCustomData('human'),
          payload: {
            // 腾讯 Web SDK 文件元素的真实形状：fileUrl / fileSize / downloadFlag。
            // 以前这里写成 url / size，与 SDK 不符，于是测试一直绿、真实链路一直坏。
            downloadFlag: 2,
            fileUrl: 'https://cos.example.test/report.md',
            uuid: 'file-uuid-1',
            fileName: 'report.md',
            fileSize: 4096
          },
          time: 1782238800
        },
        {
          ID: 'file-2',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMFileElem',
          payload: {
            url: 'https://cos.example.test/report.pdf',
            fileName: 'report.pdf'
          }
        },
        {
          ID: 'msg-2',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMTextElem',
          payload: { text: 'hello' }
        }
      ]
    })

    // 关键：pdf 必须也能收到。以前这里按 MIME 白名单只放行 md/html，用户发来的
    // pdf/zip/docx 在解析阶段就被丢掉，连一条"收到但不支持"都没有——看起来就是
    // 消息凭空消失。发送侧（send-file）早就不限类型，接收侧必须对称。
    expect(messages).toEqual([
      {
        remoteMessageId: 'file-1',
        fromUserId: 'phone_admin',
        toUserId: 'desktop_bot',
        fileUrl: 'https://cos.example.test/report.md',
        sizeBytes: 4096,
        uuid: 'file-uuid-1',
        fileName: 'report.md',
        mimeType: 'text/markdown',
        origin: 'human',
        createdAt: 1782238800000
      },
      {
        remoteMessageId: 'file-2',
        fromUserId: 'phone_admin',
        toUserId: 'desktop_bot',
        fileUrl: 'https://cos.example.test/report.pdf',
        sizeBytes: null,
        uuid: null,
        fileName: 'report.pdf',
        mimeType: null,
        createdAt: undefined
      }
    ])
  })

  // 这条钉死 SDK 的真实字段名。之前解析只认 url，而 SDK 发的是 fileUrl，
  // 于是收到的每个文件都在渲染层被丢掉：不进主进程、不落库、连失败回执都没有，
  // 发送方看到「发送成功」，接收方毫无反应。fixture 与 SDK 不一致时测试照样绿，
  // 所以这里必须用 SDK 真正产出的形状，不能自己编字段名。
  it('reads the file URL from the SDK fileUrl field, not just url', () => {
    const messages = extractTencentImFileMessages({
      data: [
        {
          ID: 'file-sdk-shape',
          from: 'phone_admin',
          to: 'desktop_bot',
          type: 'TIMFileElem',
          // 与 node_modules/@tencentcloud/lite-chat 里 content 的构造完全一致。
          payload: {
            downloadFlag: 2,
            fileUrl: 'https://cos.example.test/202310140450162316.pdf',
            uuid: 'file-uuid-sdk',
            fileName: '202310140450162316.pdf',
            fileSize: 316928
          },
          time: 1785601000
        }
      ]
    })

    expect(messages).toHaveLength(1)
    expect(messages[0].fileUrl).toBe('https://cos.example.test/202310140450162316.pdf')
    expect(messages[0].fileName).toBe('202310140450162316.pdf')
    expect(messages[0].sizeBytes).toBe(316928)
  })

  it('merges a caption sent together with a file into one delivery', () => {
    const parts = extractTencentImMessageParts({
      ID: 'file-3',
      from: 'phone_admin',
      type: 'TIMFileElem',
      payload: { url: 'https://cos.example.test/spec.docx', fileName: 'spec.docx', size: 2048 },
      _elements: [
        {
          type: 'TIMFileElem',
          content: { url: 'https://cos.example.test/spec.docx', fileName: 'spec.docx', size: 2048 }
        },
        { type: 'TIMTextElem', content: { text: '按这个文档改' } }
      ]
    })

    // 配文必须跟文件走同一次投递。以前配文被单独当成一条文本发出去，
    // AICLI 会把用户的一条消息当成两个独立任务。
    expect(parts.file?.fileName).toBe('spec.docx')
    expect(parts.caption).toBe('按这个文档改')
  })

  it('generates a Tencent UserSig locally from SDKAppID, UserID, and SecretKey', async () => {
    const userSig = await generateTencentUserSig({
      sdkAppId: 1600148979,
      userId: 'desktop-a',
      secretKey: 'local-test-secret',
      nowSeconds: 1782238800
    })
    const base64 = userSig.replace(/\*/g, '+').replace(/-/g, '/').replace(/_/g, '=')
    const payload = JSON.parse(inflateSync(Buffer.from(base64, 'base64')).toString('utf8'))

    expect(payload).toMatchObject({
      'TLS.ver': '2.0',
      'TLS.identifier': 'desktop-a',
      'TLS.sdkappid': 1600148979,
      'TLS.expire': 604800,
      'TLS.time': 1782238800
    })
    expect(typeof payload['TLS.sig']).toBe('string')
    expect(payload['TLS.sig'].length).toBeGreaterThan(10)
  })

  it('reads issued time, expiry time, and TTL from a generated Tencent UserSig', async () => {
    const userSig = await generateTencentUserSig({
      sdkAppId: 1600148979,
      userId: 'desktop-a',
      secretKey: 'local-test-secret',
      expireSeconds: 7_200,
      nowSeconds: 1_788_420_000
    })

    await expect(inspectTencentUserSigLifetime(userSig)).resolves.toEqual({
      issuedAtSeconds: 1_788_420_000,
      expiresAtSeconds: 1_788_427_200,
      ttlSeconds: 7_200
    })
    await expect(inspectTencentUserSigLifetime('not-a-usersig')).resolves.toBeNull()
  })

  it('uses a Vite-statically analyzable Tencent IM SDK import', () => {
    const source = readFileSync(new URL('../../../src/remote-im/tencentImClient.ts', import.meta.url), 'utf8')

    expect(source).toContain("import('@tencentcloud/lite-chat')")
    expect(source).not.toContain('@vite-ignore')
  })

  it('waits for SDK_READY before reporting the Tencent IM runtime as connected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    let resolved = false
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    }).then((runtime) => {
      resolved = true
      return runtime
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())

    expect(sdkMock.chat.login).toHaveBeenCalledWith({
      userID: 'desktop-a',
      userSig: 'sig-1'
    })
    expect(resolved).toBe(false)

    sdkMock.handlers.get('sdkReady')?.()
    await runtimePromise

    expect(resolved).toBe(true)
  })

  it('rejects sendText when Tencent IM SDK returns a non-zero send code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    sdkMock.chat.sendMessage.mockResolvedValueOnce({ code: 10017, message: 'not friends' })

    await expect(runtime.sendText('desktop-b', 'hello')).rejects.toThrow(
      'IM 发送失败 (10017): not friends'
    )
  })

  it('lists friend user ids from Tencent IM SDK after login', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )
    sdkMock.chat.getFriendList.mockResolvedValueOnce({
      data: {
        friendList: [
          { userID: ' whq-iphone ' },
          { profile: { userID: 'whq-android' } },
          { userID: 'whq-iphone' }
        ]
      }
    } as any)

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: [],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise

    expect(runtime.listFriendUserIds).toBeTypeOf('function')
    await expect(runtime.listFriendUserIds!()).resolves.toEqual(['whq-iphone', 'whq-android'])
    sdkMock.chat.getFriendList.mockResolvedValueOnce({ data: { friendList: [] } } as any)
    await expect(runtime.listFriendUserIds!()).resolves.toEqual([])
    sdkMock.chat.getFriendList.mockResolvedValueOnce({
      data: { friendList: [{ displayName: 'missing user id' }] }
    } as any)
    await expect(runtime.listFriendUserIds!()).rejects.toThrow('malformed friend-list snapshot')
  })

  it('notifies when Tencent IM SDK pushes a friend list update', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )
    const onFriendListUpdated = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: [],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn(),
      onFriendListUpdated
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    await runtimePromise
    sdkMock.handlers.get('friendListUpdated')?.({
      data: [{ userID: 'whq-iphone' }, { profile: { userID: 'whq-android' } }]
    })

    expect(onFriendListUpdated).toHaveBeenCalledWith(['whq-iphone', 'whq-android'])

    sdkMock.handlers.get('friendListUpdated')?.({ data: [] })
    expect(onFriendListUpdated).toHaveBeenLastCalledWith([])
  })

  it('sends image files through Tencent image messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    const file = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })

    expect(runtime.sendImage).toBeTypeOf('function')
    await runtime.sendImage!('desktop-b', file, { messageId: 77, origin: 'human' })

    expect(sdkMock.chat.createImageMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: { file },
      cloudCustomData: createRemoteImCloudCustomData('human', undefined, undefined, {
        kind: 'image', name: file.name, size: file.size
      })
    })
    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('sends markdown/html files through Tencent file messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    const file = new File([new TextEncoder().encode('# Report')], 'report.md', {
      type: 'text/markdown'
    })
    const artifact: RemoteImGitDiffArtifact = {
      schema: 'git-diff/v1',
      id: 'diff-send-1234',
      repositoryName: 'repo',
      source: { kind: 'working', label: '当前未提交改动', headOid: '1'.repeat(40) },
      files: 1,
      additions: 1,
      deletions: 0,
      sha256: 'b'.repeat(64),
      sizeBytes: file.size,
      complete: true
    }

    expect(runtime.sendFile).toBeTypeOf('function')
    await runtime.sendFile!('desktop-b', file, {
      messageId: 78,
      origin: 'machine',
      artifact
    })

    expect(sdkMock.chat.createFileMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: { file },
      cloudCustomData: createRemoteImCloudCustomData('machine', undefined, artifact, {
        kind: 'file', name: file.name, size: file.size
      })
    })
    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('delivers an incoming video down the file path so AICLI gets a local file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ userSig: 'sig-1' }) }))
    )
    const onIncomingFile = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText: vi.fn(),
      onIncomingFile
    })
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    await runtimePromise

    sdkMock.handlers.get('messageReceived')?.({
      data: [
        {
          ID: 'msg-video-1',
          from: 'phone-user',
          to: 'desktop-a',
          time: 1700000000,
          type: 'TIMVideoFileElem',
          _elements: [
            {
              type: 'TIMVideoFileElem',
              content: {
                remoteVideoUrl: 'https://example.com/clip.mp4',
                videoUrl: 'https://example.com/clip.mp4',
                videoUUID: 'video-uuid-1',
                videoFormat: 'mp4',
                videoSecond: 12,
                videoSize: 8388608,
                thumbUrl: 'https://example.com/clip.jpg'
              }
            }
          ]
        }
      ]
    })

    expect(onIncomingFile).toHaveBeenCalledTimes(1)
    expect(onIncomingFile).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-1',
        fromUserId: 'phone-user',
        remoteMessageId: 'msg-video-1',
        fileUrl: 'https://example.com/clip.mp4',
        sizeBytes: 8388608,
        uuid: 'video-uuid-1',
        fileName: 'video-uuid-1.mp4',
        mimeType: 'video/mp4'
      })
    )
  })

  it('delivers the quote from a MaiChat reply to the AICLI text handler', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ userSig: 'sig-1' }) }))
    )
    const onIncomingText = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText
    })
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    await runtimePromise

    sdkMock.handlers.get('messageReceived')?.({
      data: [
        {
          ID: 'msg-quote-1',
          from: 'phone-user',
          to: 'desktop-a',
          time: 1700000000,
          type: 'TIMTextElem',
          payload: { text: '按照这个方向继续吧' },
          // 原样照抄 MaiChat 桌面端写出的元数据：手写线格式，不用本模块的编码器，
          // 否则测试只证明了「自己写的自己读得回来」。
          cloudCustomData: JSON.stringify({
            namespace: 'multi-ai-code',
            version: 2,
            origin: 'human',
            quote: {
              msgId: '144115...-1700000000',
              sender: 'house-ai-picture',
              digest: '确实是 Wan 动画阶段把脸重绘走样了',
              kind: 'text'
            }
          })
        }
      ]
    })

    expect(onIncomingText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '按照这个方向继续吧',
        origin: 'human',
        quote: {
          msgId: '144115...-1700000000',
          sender: 'house-ai-picture',
          digest: '确实是 Wan 动画阶段把脸重绘走样了',
          kind: 'text'
        }
      })
    )
  })

  it('delivers an activity custom message without treating it as chat text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ userSig: 'sig-1' }) }))
    )
    const onIncomingText = vi.fn()
    const onIncomingActivity = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText,
      onIncomingActivity
    })
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    await runtimePromise

    sdkMock.handlers.get('messageReceived')?.({
      data: [{
        ID: 'activity-1',
        from: 'phone-user',
        to: 'desktop-a',
        type: 'TIMCustomElem',
        payload: {
          data: createRemoteImActivityData({
            activityId: 'typing:1',
            sequence: 1,
            kind: 'human-typing',
            active: true,
            startedAtMs: 1_700_000_000_000,
            taskStartedAtMs: 1_699_999_995_000,
            ttlMs: 12_000
          })
        }
      }]
    })

    expect(onIncomingActivity).toHaveBeenCalledWith({
      projectId: 'project-1',
      fromUserId: 'phone-user',
      toUserId: 'desktop-a',
      activityId: 'typing:1',
      sequence: 1,
      kind: 'human-typing',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })
    expect(onIncomingText).not.toHaveBeenCalled()
  })

  it('keeps the caption together with the video instead of delivering text alone', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ userSig: 'sig-1' }) }))
    )
    const onIncomingText = vi.fn()
    const onIncomingFile = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText,
      onIncomingFile
    })
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    await runtimePromise

    sdkMock.handlers.get('messageReceived')?.({
      data: [
        {
          ID: 'msg-video-2',
          from: 'phone-user',
          to: 'desktop-a',
          time: 1700000000,
          type: 'TIMVideoFileElem',
          _elements: [
            {
              type: 'TIMVideoFileElem',
              content: {
                remoteVideoUrl: 'https://example.com/clip.mov',
                videoUUID: 'video-uuid-2',
                videoFormat: 'mov',
                videoSize: 1024
              }
            },
            { type: 'TIMTextElem', content: { text: '看下这段录屏' } }
          ]
        }
      ]
    })

    // 回归：以前视频匹配不上任何附件分支，只有配文走 onIncomingText 进了 AICLI，
    // 视频凭空消失——用户看到 AICLI 回应了他的话，以为视频收到了。
    expect(onIncomingText).not.toHaveBeenCalled()
    expect(onIncomingFile).toHaveBeenCalledTimes(1)
    expect(onIncomingFile).toHaveBeenCalledWith(
      expect.objectContaining({
        fileUrl: 'https://example.com/clip.mov',
        mimeType: 'video/quicktime',
        fileName: 'video-uuid-2.mov',
        caption: '看下这段录屏'
      })
    )
  })

  it('sends mp4 videos through Tencent video messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.chat.isReady.mockReturnValue(true)
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    const file = new File([new Uint8Array([0, 0, 0, 24])], 'screen-record.mp4', {
      type: 'video/mp4'
    })

    expect(runtime.sendVideo).toBeTypeOf('function')
    await runtime.sendVideo!('desktop-b', file, { messageId: 79, origin: 'machine' })

    expect(sdkMock.chat.createVideoMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: { file },
      cloudCustomData: createRemoteImCloudCustomData('machine')
    })
    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('does not relogin before sending after SDK_READY only because isReady later reports false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(1))
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    sdkMock.chat.isReady.mockReturnValue(false)
    sdkMock.chat.login.mockRejectedValueOnce(new Error('login failed. error: {"code":2025}'))

    await runtime.sendText('desktop-b', 'hello')

    expect(sdkMock.chat.login).toHaveBeenCalledTimes(1)
    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('relogs in before sending after the Tencent IM SDK emits SDK_NOT_READY', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'endpoint',
        userSigEndpoint: 'https://example.test/sig',
        userSigSecretKey: '',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(1))
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    sdkMock.handlers.get('sdkNotReady')?.()

    const sendPromise = runtime.sendText('desktop-b', 'hello')
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(2))
    sdkMock.handlers.get('sdkReady')?.()
    await sendPromise

    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('refreshes UserSig and relogs in when KICKED_OUT reports userSigExpired', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ userSig: 'sig-1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ userSig: 'sig-2' }) })
    vi.stubGlobal('fetch', fetch)
    const onRuntimeLog = vi.fn()
    const onConnectionStateChanged = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText: vi.fn(),
      onRuntimeLog,
      onConnectionStateChanged
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(1))
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise

    sdkMock.handlers.get('kickedOut')?.({ data: { type: 'userSigExpired' } })
    // 同一 SDK 事件短时间重复投递时，不得重复生成凭证和发起登录。
    sdkMock.handlers.get('kickedOut')?.({ data: { type: 'userSigExpired' } })
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(2))
    expect(sdkMock.chat.login.mock.calls[1]?.[0]).toEqual({
      userID: 'desktop-a',
      userSig: 'sig-2'
    })
    sdkMock.handlers.get('sdkReady')?.()
    await vi.waitFor(() =>
      expect(onRuntimeLog).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'user-sig:refresh:success' })
      )
    )

    await runtime.sendText('desktop-b', 'after refresh')

    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(1)
    expect(
      onRuntimeLog.mock.calls.filter(([entry]) => entry.event === 'user-sig:expired')
    ).toHaveLength(1)
    expect(
      onRuntimeLog.mock.calls.some(([entry]) => entry.event === 'login:skip-kicked-out')
    ).toBe(false)
    expect(onRuntimeLog.mock.calls.some(([entry]) => entry.event === 'kicked-out')).toBe(false)
    expect(onConnectionStateChanged).toHaveBeenNthCalledWith(
      1,
      'connecting',
      '登录凭证已过期，正在重新登录'
    )
    expect(onConnectionStateChanged).toHaveBeenNthCalledWith(2, 'connected', null)
  })

  it('stops automatic relogin after three rapid userSigExpired cycles', async () => {
    let now = 1_788_420_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ userSig: 'fresh-sig' }) }))
    )
    sdkMock.chat.isReady.mockReturnValue(true)
    const onRuntimeLog = vi.fn()
    const onConnectionStateChanged = vi.fn()
    const runtime = await connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText: vi.fn(),
      onRuntimeLog,
      onConnectionStateChanged
    })

    for (let recovery = 1; recovery <= 2; recovery++) {
      now += 3_000
      sdkMock.handlers.get('kickedOut')?.({ data: { type: 'userSigExpired' } })
      await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(recovery + 1))
      await vi.waitFor(() =>
        expect(
          onRuntimeLog.mock.calls.filter(
            ([entry]) => entry.event === 'user-sig:refresh:success'
          )
        ).toHaveLength(recovery)
      )
    }

    now += 3_000
    sdkMock.handlers.get('kickedOut')?.({ data: { type: 'userSigExpired' } })

    expect(sdkMock.chat.login).toHaveBeenCalledTimes(3)
    expect(onRuntimeLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'user-sig:refresh:aborted',
        detail: expect.objectContaining({
          source: 'sdk-event',
          type: 'userSigExpired',
          consecutiveFailures: 3,
          windowMs: 10_000
        })
      })
    )
    expect(onConnectionStateChanged).toHaveBeenLastCalledWith(
      'error',
      '登录凭证反复失效，请检查系统时间与账号配置'
    )
    await expect(runtime.sendText('desktop-b', 'must stay stopped')).rejects.toThrow(
      '登录凭证反复失效，请检查系统时间与账号配置'
    )
    await runtime.disconnect()
  })

  it('keeps multiple-account kick as a terminal state and does not relogin', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ userSig: 'sig-1' }) }))
    )
    const onRuntimeLog = vi.fn()
    const onConnectionStateChanged = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText: vi.fn(),
      onRuntimeLog,
      onConnectionStateChanged
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(1))
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    sdkMock.handlers.get('kickedOut')?.({ data: { type: 'multipleAccount' } })

    await expect(runtime.sendText('desktop-b', 'must not send')).rejects.toThrow(
      'IM 账号已在其他客户端登录，本端已被踢下线，已停止自动重登'
    )

    expect(sdkMock.chat.login).toHaveBeenCalledTimes(1)
    expect(sdkMock.chat.sendMessage).not.toHaveBeenCalled()
    expect(onRuntimeLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'kicked-out',
        detail: expect.objectContaining({ type: 'multipleAccount', multipleAccount: true })
      })
    )
    expect(onConnectionStateChanged).toHaveBeenCalledWith(
      'error',
      'IM 账号已在其他客户端登录，本端已被踢下线，已停止自动重登'
    )
  })

  it('relogs in once and retries a send once when the SDK reports expired UserSig', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ userSig: 'sig-1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ userSig: 'sig-2' }) })
    vi.stubGlobal('fetch', fetch)
    const onRuntimeLog = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText: vi.fn(),
      onRuntimeLog
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(1))
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    sdkMock.chat.sendMessage
      .mockRejectedValueOnce({ code: 6206, message: 'UserSig expired' })
      .mockResolvedValueOnce({ code: 0, message: 'OK' })

    const sendPromise = runtime.sendText('desktop-b', 'retry me')
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(2))
    sdkMock.handlers.get('sdkReady')?.()
    await sendPromise

    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(2)
    expect(sdkMock.chat.createTextMessage).toHaveBeenCalledTimes(2)
    expect(
      onRuntimeLog.mock.calls.filter(
        ([entry]) => entry.event === 'user-sig:expired-during-send'
      )
    ).toHaveLength(1)
  })

  it('never retries an expired-UserSig send more than once', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ userSig: 'sig-1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ userSig: 'sig-2' }) })
    vi.stubGlobal('fetch', fetch)
    const onRuntimeLog = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: baseConfig(),
      onIncomingText: vi.fn(),
      onRuntimeLog
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(1))
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    sdkMock.chat.sendMessage.mockRejectedValue({ code: 6206, message: 'UserSig expired' })

    const sendPromise = runtime.sendText('desktop-b', 'retry only once')
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(2))
    sdkMock.handlers.get('sdkReady')?.()
    await expect(sendPromise).rejects.toMatchObject({ code: 6206 })

    expect(sdkMock.chat.login).toHaveBeenCalledTimes(2)
    expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(2)
    expect(sdkMock.chat.createTextMessage).toHaveBeenCalledTimes(2)
    expect(
      onRuntimeLog.mock.calls.filter(
        ([entry]) => entry.event === 'user-sig:expired-during-send'
      )
    ).toHaveLength(1)
  })

  it('rejects connect when Tencent IM login returns a non-zero code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ userSig: 'sig-1' })
      }))
    )
    sdkMock.chat.login.mockResolvedValueOnce({ code: 2024, message: '用户未登录' })

    await expect(
      connectTencentImClient({
        projectId: 'project-1',
        config: {
          provider: 'tencent-im',
          sdkAppId: 1600148979,
          desktopUserId: 'desktop-a',
          userSigMode: 'endpoint',
          userSigEndpoint: 'https://example.test/sig',
          userSigSecretKey: '',
          friendUserIds: ['desktop-b'],
          outputFlushIntervalMs: 1000,
          outputMaxChunkChars: 1200
,
          remoteDesktopMode: 'disabled' as const,
          remoteDesktopControl: false
        },
        onIncomingText: vi.fn()
      })
    ).rejects.toThrow('IM 登录失败 (2024): 用户未登录')
  })

  it('logs in with a locally generated UserSig when SecretKey mode is selected', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'secret-key',
        userSigEndpoint: '',
        userSigSecretKey: 'local-test-secret',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn()
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise

    expect(fetch).not.toHaveBeenCalled()
    const loginInput = (sdkMock.chat.login.mock.calls.at(-1) as
      | Array<{ userID: string; userSig: string }>
      | undefined)?.[0]
    expect(loginInput).toMatchObject({
      userID: 'desktop-a'
    })
    expect(loginInput?.userSig).toEqual(expect.any(String))
    await runtime.disconnect()
  })

  it('proactively refreshes a local UserSig before its seven-day expiry', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(1_788_420_000 * 1000))
      sdkMock.chat.isReady.mockReturnValue(true)
      const onRuntimeLog = vi.fn()
      const runtime = await connectTencentImClient({
        projectId: 'project-1',
        config: {
          ...baseConfig(),
          userSigMode: 'secret-key',
          userSigEndpoint: '',
          userSigSecretKey: 'local-test-secret'
        },
        onIncomingText: vi.fn(),
        onRuntimeLog
      })

      expect(sdkMock.chat.login).toHaveBeenCalledTimes(1)
      expect(onRuntimeLog).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user-sig:refresh:scheduled',
          detail: expect.objectContaining({
            issuedAtSeconds: 1_788_420_000,
            expiresAtSeconds: 1_789_024_800,
            remainingTtlSeconds: 604_800,
            leadSeconds: 1_200,
            refreshAtSeconds: 1_789_023_600
          })
        })
      )

      expect(vi.getTimerCount()).toBe(1)
      await vi.runOnlyPendingTimersAsync()
      expect(onRuntimeLog).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user-sig:refresh:start',
          detail: expect.objectContaining({ reason: 'ttl-threshold' })
        })
      )
      // UserSig 的 WebCrypto 生成不受 fake timers 驱动；定时器触发后切回
      // 真实时钟等待签名完成，避免把“定时器已触发”和“登录已完成”混为一谈。
      vi.useRealTimers()
      await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalledTimes(2))

      expect(onRuntimeLog).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'user-sig:refresh:success',
          detail: expect.objectContaining({ reason: 'ttl-threshold' })
        })
      )
      await runtime.disconnect()
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists tool custom frames with machine metadata and rechecks authority after credential refresh', async () => {
    const onIncomingText = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: { ...baseConfig(), userSigMode: 'secret-key', userSigEndpoint: '',
        userSigSecretKey: 'local-tool-test-secret' },
      onIncomingText
    })
    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise
    const frame = JSON.stringify({ namespace: 'multi-ai-code-tool', version: 1,
      transferId: 'tool-1:nonce', sourceSessionId: 'session-1', partIndex: 0, partCount: 2, data: 'e30=' })
    sdkMock.chat.createCustomMessage.mockClear(); sdkMock.chat.sendMessage.mockClear()
    try {
      await runtime.sendToolFrame?.('phone-1', frame, { isCurrent: () => true })
      await runtime.sendToolFrame?.('phone-1', JSON.stringify({ ...JSON.parse(frame), partIndex: 1 }),
        { isCurrent: () => true })
      expect(sdkMock.chat.createCustomMessage).toHaveBeenCalledWith({
        to: 'phone-1', conversationType: 'C2C', payload: { data: frame, description: '', extension: '' },
        cloudCustomData: createRemoteImCloudCustomData('machine')
      })
      // Durable custom parts neither multiply the server badge nor replace the
      // normal last-message preview. No onlineUserOnly/offlinePushInfo is added.
      expect(sdkMock.chat.sendMessage).toHaveBeenCalledTimes(2)
      for (const call of sdkMock.chat.sendMessage.mock.calls) {
        expect(call).toHaveLength(2)
        expect(call[1]).toEqual({ messageControlInfo: {
          excludedFromUnreadCount: true, excludedFromLastMessage: true
        } })
      }
      sdkMock.chat.sendMessage.mockClear()
      await runtime.sendText('phone-1', 'ordinary reply')
      await runtime.sendText('phone-1', 'approval', { origin: 'machine', interaction: {
        kind: 'approval-request', token: 'approval-tool-test', actions: ['approve-once', 'reject']
      } })
      expect(sdkMock.chat.sendMessage.mock.calls).toHaveLength(2)
      expect(sdkMock.chat.sendMessage.mock.calls.every(call => call.length === 1)).toBe(true)
      sdkMock.handlers.get('messageReceived')?.({ data: [{ from: 'old-peer', type: 'TIMCustomElem',
        payload: { data: frame }, cloudCustomData: createRemoteImCloudCustomData('machine') }] })
      expect(onIncomingText).not.toHaveBeenCalled()
      sdkMock.chat.createCustomMessage.mockClear(); sdkMock.chat.sendMessage.mockClear()
      await expect(runtime.sendToolFrame?.('phone-1', '{}', { isCurrent: () => true })).rejects.toThrow()
      await expect(runtime.sendToolFrame?.('phone-1', frame, { isCurrent: () => false })).rejects.toThrow()
      expect(sdkMock.chat.createCustomMessage).not.toHaveBeenCalled()
      expect(sdkMock.chat.sendMessage).not.toHaveBeenCalled()

      let allowed = true
      const loginCount = sdkMock.chat.login.mock.calls.length
      sdkMock.handlers.get('sdkNotReady')?.()
      const pending = runtime.sendToolFrame!('phone-1', frame, { isCurrent: () => allowed })
      await vi.waitFor(() => expect(sdkMock.chat.login.mock.calls.length).toBeGreaterThan(loginCount))
      allowed = false
      sdkMock.handlers.get('sdkReady')?.()
      await expect(pending).rejects.toThrow('authority changed')
      expect(sdkMock.chat.sendMessage).not.toHaveBeenCalled()
    } finally { await runtime.disconnect() }
  })

  it('emits runtime diagnostics around Tencent IM send attempts', async () => {
    const onRuntimeLog = vi.fn()
    const runtimePromise = connectTencentImClient({
      projectId: 'project-1',
      config: {
        provider: 'tencent-im',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        userSigMode: 'secret-key',
        userSigEndpoint: '',
        userSigSecretKey: 'local-test-secret',
        friendUserIds: ['desktop-b'],
        outputFlushIntervalMs: 1000,
        outputMaxChunkChars: 1200
,
        remoteDesktopMode: 'disabled' as const,
        remoteDesktopControl: false
      },
      onIncomingText: vi.fn(),
      onRuntimeLog
    })

    await vi.waitFor(() => expect(sdkMock.chat.login).toHaveBeenCalled())
    sdkMock.handlers.get('sdkReady')?.()
    const runtime = await runtimePromise

    await runtime.sendText('desktop-b', 'hello', { messageId: 42, origin: 'human' })

    expect(sdkMock.chat.createTextMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: { text: 'hello' },
      cloudCustomData: createRemoteImCloudCustomData('human')
    })

    sdkMock.chat.createTextMessage.mockClear()
    await runtime.sendText('desktop-b', 'unclassified programmatic output', { messageId: 43 })
    expect(sdkMock.chat.createTextMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: { text: 'unclassified programmatic output' },
      cloudCustomData: createRemoteImCloudCustomData('machine')
    })

    sdkMock.chat.createTextMessage.mockClear()
    const approvalRequest: RemoteImApprovalRequestInteraction = {
      kind: 'approval-request',
      token: 'approval-runtime-1',
      actions: ['approve-once', 'reject']
    }
    await runtime.sendText('desktop-b', 'approval', {
      messageId: 44,
      origin: 'machine',
      interaction: approvalRequest
    })
    expect(sdkMock.chat.createTextMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: { text: 'approval' },
      cloudCustomData: createRemoteImCloudCustomData('machine', approvalRequest)
    })

    sdkMock.chat.createCustomMessage.mockClear()
    sdkMock.chat.sendMessage.mockClear()
    await runtime.sendActivity?.('desktop-b', {
      activityId: 'turn:task-1',
      sequence: 1,
      kind: 'machine-thinking',
      active: true,
      startedAtMs: 1_700_000_000_000,
      taskStartedAtMs: 1_699_999_995_000,
      ttlMs: 12_000
    })
    expect(sdkMock.chat.createCustomMessage).toHaveBeenCalledWith({
      to: 'desktop-b',
      conversationType: 'C2C',
      payload: {
        data: createRemoteImActivityData({
          activityId: 'turn:task-1',
          sequence: 1,
          kind: 'machine-thinking',
          active: true,
          startedAtMs: 1_700_000_000_000,
          taskStartedAtMs: 1_699_999_995_000,
          ttlMs: 12_000
        }),
        description: '',
        extension: ''
      }
    })
    expect(sdkMock.chat.sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      { onlineUserOnly: true }
    )

    expect(onRuntimeLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'send:start',
        projectId: 'project-1',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        peerUserId: 'desktop-b',
        messageId: 42
      })
    )
    expect(onRuntimeLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'send:resolved',
        projectId: 'project-1',
        sdkAppId: 1600148979,
        desktopUserId: 'desktop-a',
        peerUserId: 'desktop-b',
        messageId: 42,
        detail: {
          code: 0,
          message: 'OK'
        }
      })
    )
    expect(JSON.stringify(onRuntimeLog.mock.calls)).not.toContain('local-test-secret')
    await runtime.disconnect()
  })
})

describe('tencent IM roamed history helpers', () => {
  it('extracts roamed text messages with flow and drops entries without ID', () => {
    const messages = extractTencentImRoamedTextMessages([
      {
        ID: 'roam-1',
        from: 'phone_admin',
        to: 'desktop_bot',
        time: 1700000000,
        flow: 'in',
        cloudCustomData: createRemoteImCloudCustomData('machine'),
        payload: { text: '离线消息' }
      },
      {
        ID: 'roam-2',
        from: 'desktop_bot',
        to: 'phone_admin',
        time: 1700000100,
        flow: 'out',
        payload: { text: '我发的' }
      },
      // 无 ID：无法与库中消息去重，必须丢弃
      { from: 'phone_admin', flow: 'in', payload: { text: 'no id' } },
      // 非文本 payload：忽略
      { ID: 'roam-3', from: 'phone_admin', flow: 'in', payload: {} }
    ])

    expect(messages).toEqual([
      {
        remoteMessageId: 'roam-1',
        fromUserId: 'phone_admin',
        toUserId: 'desktop_bot',
        text: '离线消息',
        origin: 'machine',
        createdAt: 1700000000000,
        flow: 'in'
      },
      {
        remoteMessageId: 'roam-2',
        fromUserId: 'desktop_bot',
        toUserId: 'phone_admin',
        text: '我发的',
        createdAt: 1700000100000,
        flow: 'out'
      }
    ])
  })

  it('returns empty for non-array roamed input', () => {
    expect(extractTencentImRoamedTextMessages(null)).toEqual([])
    expect(extractTencentImRoamedTextMessages({})).toEqual([])
  })

  it('reads the sent remote message id from sendMessage result', () => {
    expect(getSentRemoteMessageId({ data: { message: { ID: 'tim-msg-9' } } })).toBe('tim-msg-9')
    expect(getSentRemoteMessageId({ data: { message: {} } })).toBeNull()
    expect(getSentRemoteMessageId({})).toBeNull()
    expect(getSentRemoteMessageId(null)).toBeNull()
  })
})

it('keeps session-addressed Tencent files out of active project execution', () => {
  const attachment = { kind: 'image' as const, name: '图.png', size: 123 }
  const meta = createRemoteImCloudCustomData('human', undefined, undefined, attachment)
  expect(parseRemoteImCloudMetadata(meta)?.attachment).toEqual(attachment)
  const msg = { from: 'phone', type: 'TIMFileElem', payload: { fileUrl: 'https://example.com/p.png' } }
  expect(extractTencentImFileMessages({ data: [msg] })).toHaveLength(1)
  const original = {
    ...msg, cloudCustomData: meta, payload: { ...msg.payload, fileName: '图.png', fileSize: 123 }
  }
  expect(extractTencentImImageMessages({ data: [original] })).toHaveLength(1)
  expect(extractTencentImFileMessages({ data: [original] })).toHaveLength(0)
  expect(extractTencentImMessageParts(original).image?.imageUrl).toBe(msg.payload.fileUrl)
  expect(extractTencentImMessageParts({ ...msg, cloudCustomData: meta }).image).toBeNull()
  // A captionless v1 attachment still belongs exclusively to its Studio session.
  const input = { ns: 'maistudio.session', v: 1, kind: 'input' }
  for (const studio of [null, input, { ...input, text: '' }]) {
    const cloudCustomData = JSON.stringify({ ...JSON.parse(meta), studio })
    for (const message of [msg, original]) {
      const routed = { ...message, cloudCustomData }
      expect(extractTencentImImageMessages({ data: [routed] })).toHaveLength(0)
      expect(extractTencentImMessageParts(routed).image).toBeNull()
      expect(extractTencentImFileMessages({ data: [routed] })).toHaveLength(0)
      expect(extractTencentImMessageParts(routed).file).toBeNull()
    }
  }
})
