import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  exposed: {} as Record<string, any>,
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  send: vi.fn(),
  getPathForFile: vi.fn(),
  exposeInMainWorld: vi.fn((name: string, api: unknown) => {
    electronMock.exposed[name] = api
  })
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: electronMock.exposeInMainWorld
  },
  ipcRenderer: {
    invoke: electronMock.invoke,
    on: electronMock.on,
    removeListener: electronMock.removeListener,
    send: electronMock.send
  },
  webUtils: {
    getPathForFile: electronMock.getPathForFile
  },
  IpcRendererEvent: class {}
}))

async function loadApi(): Promise<any> {
  vi.resetModules()
  electronMock.exposed = {}
  await import('../../electron/preload.js')
  return electronMock.exposed.api
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('preload remote IM api', () => {
  it('exposes isolated outgoing-tool events and current-authority checks', async () => {
    const api = await loadApi(), cb = vi.fn()
    const off = api.remoteIm.onOutgoingTool(cb)
    const handler = electronMock.on.mock.calls.find(call => call[0] === 'remote-im:outgoing-tool')?.[1]
    const identity = { projectId: 'p', toUserId: 'phone', sourceSessionId: 'session', taskId: 'task',
      replyId: 'reply', securityGeneration: 4,
      runtimeIdentity: { connectionId: 'runtime', desktopUserId: 'desktop', sdkAppId: 123 } }
    const payload = { ...identity, kind: 'tool_completed', frames: ['frame'] }
    handler({}, payload); expect(cb).toHaveBeenCalledWith(payload)
    await api.remoteIm.authorizeToolDelivery(identity)
    expect(electronMock.invoke).toHaveBeenCalledWith('remote-im:authorize-tool-delivery', identity)
    off(); expect(electronMock.removeListener).toHaveBeenCalledWith('remote-im:outgoing-tool', handler)
  })
  it('retries a file using only the project and message identifiers', async () => {
    const api = await loadApi()
    await api.remoteIm.retryFile('project-1', 42)
    expect(electronMock.invoke).toHaveBeenCalledWith('remote-im:retry-file', {
      projectId: 'project-1', messageId: 42
    })
  })
  it('retries an image using only its project and message identifiers', async () => {
    const api = await loadApi()
    await api.remoteIm.retryImage('project-1', 42)
    expect(electronMock.invoke).toHaveBeenCalledWith('remote-im:retry-image', {
      projectId: 'project-1', messageId: 42
    })
  })
  it('exports diagnostics through a host-owned save dialog without accepting arbitrary file paths', async () => {
    const api = await loadApi()
    electronMock.invoke.mockResolvedValue({ ok: true, path: '/chosen/diagnostics.json' })
    await expect(api.cc.exportDiagnostics()).resolves.toEqual({ ok: true, path: '/chosen/diagnostics.json' })
    expect(electronMock.invoke).toHaveBeenCalledWith('cc:export-diagnostics')
  })
  it('routes remote IM config and message calls through dedicated IPC channels', async () => {
    const api = await loadApi()
    const imageFile = { name: 'photo.png' } as File
    electronMock.getPathForFile.mockReturnValue('/tmp/photo.png')
    const config = {
      provider: 'tencent-im',
      sdkAppId: 1400000000,
      desktopUserId: 'desktop_bot',
      userSigMode: 'endpoint',
      userSigEndpoint: 'https://example.test/sig',
      userSigSecretKey: '',
      friendUserIds: ['phone_admin'],
      outputFlushIntervalMs: 2000,
      outputMaxChunkChars: 1200
    }

    await api.remoteIm.getConfig('project-1')
    await api.remoteIm.getLoginState()
    await api.remoteIm.getAccountByUserId('desktop_slave')
    await api.remoteIm.setAccount(config)
    await api.remoteIm.setConfig('project-1', config)
    await api.remoteIm.getStatus('project-1')
    await api.remoteIm.listMessages('project-1', 50)
    await api.remoteIm.deleteContact('project-1', 'desktop_slave')
    await api.remoteIm.sendLocalMessage('project-1', 'hello')
    await api.remoteIm.sendPeerMessage('project-1', 'hello peer', 'desktop_slave')
    await api.remoteIm.sendPeerImage('project-1', imageFile, {
      fileToken: 'file-token-1',
      toUserId: 'desktop_slave',
      fileName: 'photo.png',
      mimeType: 'image/png',
      sizeBytes: 123
    })
    const runtimeIdentity = {
      connectionId: 'runtime-1',
      desktopUserId: 'desktop_bot',
      sdkAppId: config.sdkAppId
    }
    await api.remoteIm.markOutgoingMessageSent(
      'project-1',
      42,
      'tim-msg-42',
      runtimeIdentity
    )
    await api.remoteIm.markOutgoingMessageFailed(
      'project-1',
      43,
      'send failed',
      runtimeIdentity
    )
    await api.remoteIm.writeRuntimeLog({
      projectId: 'project-1',
      event: 'send:start',
      desktopUserId: 'desktop_bot'
    })
    await api.remoteIm.registerRuntime('project-1', runtimeIdentity)
    await api.remoteIm.deliverIncomingText({
      projectId: 'project-1',
      fromUserId: 'phone_admin',
      text: 'hello'
    }, runtimeIdentity)
    await api.remoteIm.deliverIncomingAudio({
      projectId: 'project-1',
      fromUserId: 'phone_admin',
      audioUrl: 'https://cos.example.test/voice.amr',
      durationSeconds: 4
    }, runtimeIdentity)
    await api.remoteIm.deliverIncomingImage({
      projectId: 'project-1',
      fromUserId: 'phone_admin',
      imageUrl: 'https://cos.example.test/photo.png',
      fileName: 'photo.png'
    }, runtimeIdentity)
    await api.remoteIm.updateSdkStatus({
      projectId: 'project-1',
      state: 'connected',
      detail: null
    })
    await api.remoteIm.bindAccount(config)
    await api.remoteIm.syncContacts('project-1', ['phone_admin'], runtimeIdentity)

    // 顺序无关：登录门用 bind-account 一次完成“绑定账号 + 初始化账号作用域数据层”。
    expect(electronMock.invoke).toHaveBeenCalledWith('remote-im:bind-account', { account: config })
    expect(electronMock.invoke).toHaveBeenCalledWith('remote-im:sync-contacts', {
      projectId: 'project-1',
      userIds: ['phone_admin'],
      runtimeIdentity
    })

    expect(electronMock.invoke).toHaveBeenNthCalledWith(1, 'remote-im:get-config', {
      projectId: 'project-1'
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(2, 'remote-im:get-login-state')
    expect(electronMock.invoke).toHaveBeenNthCalledWith(3, 'remote-im:get-account-by-user-id', {
      userId: 'desktop_slave'
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(4, 'remote-im:set-account', {
      account: config
    })
    expect(api.remoteIm.switchProfile).toBeUndefined()
    expect(electronMock.invoke).toHaveBeenNthCalledWith(5, 'remote-im:set-config', {
      projectId: 'project-1',
      config
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(6, 'remote-im:get-status', {
      projectId: 'project-1'
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(7, 'remote-im:list-messages', {
      projectId: 'project-1',
      limit: 50
    })
    expect(api.remoteIm.clearMessages).toBeUndefined()
    expect(electronMock.invoke).toHaveBeenNthCalledWith(8, 'remote-im:delete-contact', {
      projectId: 'project-1',
      userId: 'desktop_slave'
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(9, 'remote-im:send-local-message', {
      projectId: 'project-1',
      text: 'hello'
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(10, 'remote-im:send-peer-message', {
      projectId: 'project-1',
      text: 'hello peer',
      toUserId: 'desktop_slave'
    })
    expect(electronMock.getPathForFile).toHaveBeenCalledWith(imageFile)
    expect(electronMock.invoke).toHaveBeenNthCalledWith(11, 'remote-im:send-peer-image', {
      projectId: 'project-1',
      fileToken: 'file-token-1',
      toUserId: 'desktop_slave',
      localPath: '/tmp/photo.png',
      fileName: 'photo.png',
      mimeType: 'image/png',
      sizeBytes: 123
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(12, 'remote-im:mark-outgoing-message-sent', {
      projectId: 'project-1',
      messageId: 42,
      remoteMessageId: 'tim-msg-42',
      runtimeIdentity
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(13, 'remote-im:mark-outgoing-message-failed', {
      projectId: 'project-1',
      messageId: 43,
      error: 'send failed',
      runtimeIdentity
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(14, 'remote-im:write-runtime-log', {
      entry: {
        projectId: 'project-1',
        event: 'send:start',
        desktopUserId: 'desktop_bot'
      }
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(15, 'remote-im:register-runtime', {
      projectId: 'project-1',
      runtimeIdentity
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(16, 'remote-im:deliver-incoming-text', {
      message: {
        projectId: 'project-1',
        fromUserId: 'phone_admin',
        text: 'hello'
      },
      runtimeIdentity
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(17, 'remote-im:deliver-incoming-audio', {
      message: {
        projectId: 'project-1',
        fromUserId: 'phone_admin',
        audioUrl: 'https://cos.example.test/voice.amr',
        durationSeconds: 4
      },
      runtimeIdentity
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(18, 'remote-im:deliver-incoming-image', {
      message: {
        projectId: 'project-1',
        fromUserId: 'phone_admin',
        imageUrl: 'https://cos.example.test/photo.png',
        fileName: 'photo.png'
      },
      runtimeIdentity
    })
    expect(electronMock.invoke).toHaveBeenNthCalledWith(19, 'remote-im:update-sdk-status', {
      status: {
        projectId: 'project-1',
        state: 'connected',
        detail: null
      }
    })
  })

  it('exposes status and message subscriptions', async () => {
    const api = await loadApi()
    const runtimeIdentity = {
      connectionId: 'runtime-1',
      desktopUserId: 'desktop-a',
      sdkAppId: 1600148979
    }
    const statusCb = vi.fn()
    const messageCb = vi.fn()

    const offStatus = api.remoteIm.onStatus(statusCb)
    const statusHandler = electronMock.on.mock.calls.find(
      (call) => call[0] === 'remote-im:status'
    )?.[1]
    const status = { projectId: 'project-1', state: 'connected', detail: null, updatedAt: 1 }
    statusHandler({}, status)
    expect(statusCb).toHaveBeenCalledWith(status)
    offStatus()
    expect(electronMock.removeListener).toHaveBeenCalledWith('remote-im:status', statusHandler)

    const offMessage = api.remoteIm.onMessagesChanged(messageCb)
    const messageHandler = electronMock.on.mock.calls.find(
      (call) => call[0] === 'remote-im:messages-changed'
    )?.[1]
    const event = { projectId: 'project-1' }
    messageHandler({}, event)
    expect(messageCb).toHaveBeenCalledWith(event)
    offMessage()
    expect(electronMock.removeListener).toHaveBeenCalledWith(
      'remote-im:messages-changed',
      messageHandler
    )

    // 联系人名单变化必须有独立通道：只广播 messages-changed 的话，「好友」页
    // （读的是 config 而非消息列表）加了好友要重启才看得见。
    const configCb = vi.fn()
    const offConfig = api.remoteIm.onConfigChanged(configCb)
    const configHandler = electronMock.on.mock.calls.find(
      (call) => call[0] === 'remote-im:config-changed'
    )?.[1]
    expect(configHandler).toBeTypeOf('function')
    const configEvent = { projectId: 'project-1' }
    configHandler({}, configEvent)
    expect(configCb).toHaveBeenCalledWith(configEvent)
    offConfig()
    expect(electronMock.removeListener).toHaveBeenCalledWith(
      'remote-im:config-changed',
      configHandler
    )

    const outgoingCb = vi.fn()
    const offOutgoing = api.remoteIm.onOutgoingText(outgoingCb)
    const outgoingHandler = electronMock.on.mock.calls.find(
      (call) => call[0] === 'remote-im:outgoing-text'
    )?.[1]
    const outgoing = {
      projectId: 'project-1',
      toUserId: 'phone_admin',
      text: 'hello',
      origin: 'machine',
      runtimeIdentity,
      messageId: 42
    }
    outgoingHandler({}, outgoing)
    expect(outgoingCb).toHaveBeenCalledWith(outgoing)
    offOutgoing()
    expect(electronMock.removeListener).toHaveBeenCalledWith(
      'remote-im:outgoing-text',
      outgoingHandler
    )

    const outgoingImageCb = vi.fn()
    const offOutgoingImage = api.remoteIm.onOutgoingImage(outgoingImageCb)
    const outgoingImageHandler = electronMock.on.mock.calls.find(
      (call) => call[0] === 'remote-im:outgoing-image'
    )?.[1]
    const outgoingImage = {
      projectId: 'project-1',
      toUserId: 'phone_admin',
      origin: 'human',
      runtimeIdentity,
      fileToken: 'file-token-1',
      fileName: 'photo.png',
      mimeType: 'image/png',
      fileBytes: new Uint8Array([1, 2, 3]),
      messageId: 43
    }
    outgoingImageHandler({}, outgoingImage)
    expect(outgoingImageCb).toHaveBeenCalledWith(outgoingImage)
    offOutgoingImage()
    expect(electronMock.removeListener).toHaveBeenCalledWith(
      'remote-im:outgoing-image',
      outgoingImageHandler
    )
  })
})
