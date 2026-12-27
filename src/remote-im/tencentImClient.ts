import type { RemoteEvent } from '../../electron/conversation/remote.js'
import { hasStudioRoute, imageMime, validMedia, type MediaDescriptor } from '../../electron/remote-im/attachment.js'
import type {
  RemoteImConfig,
  RemoteImIncomingAudioMessage,
  RemoteImIncomingFileMessage,
  RemoteImIncomingImageMessage,
  RemoteImIncomingTextMessage,
  RemoteImApprovalAction,
  RemoteImGitDiffArtifact,
  RemoteImMessageOrigin,
  RemoteImActivitySignal,
  RemoteImIncomingActivityMessage,
  RemoteImMessageQuote,
  RemoteImTextInteraction,
  RemoteImRuntimeLogEntryInput
} from '../../electron/preload.js'
import { isRemoteImToolFrame } from '../../electron/remote-im/toolForwarding.js'

export const REMOTE_IM_CLOUD_METADATA_NAMESPACE = 'multi-ai-code'
export const REMOTE_IM_CLOUD_METADATA_VERSION = 2
export const REMOTE_IM_ACTIVITY_NAMESPACE = 'multi-ai-code-activity'
export const REMOTE_IM_ACTIVITY_VERSION = 2
const REMOTE_IM_ACTIVITY_KINDS = new Set([
  'human-typing',
  'machine-working',
  'machine-thinking',
  'machine-tool',
  'machine-waiting'
])
const REMOTE_IM_ACTIVITY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,192}$/

export function createRemoteImActivityData(signal: RemoteImActivitySignal): string {
  return JSON.stringify({
    namespace: REMOTE_IM_ACTIVITY_NAMESPACE,
    version: REMOTE_IM_ACTIVITY_VERSION,
    ...(signal.conversation ? {conversation:signal.conversation} : {}),
    activityId: signal.activityId,
    sequence: signal.sequence,
    kind: signal.kind,
    active: signal.active,
    startedAtMs: signal.startedAtMs,
    taskStartedAtMs: signal.taskStartedAtMs,
    ttlMs: Math.min(Math.max(Math.round(signal.ttlMs), 1_000), 30_000)
  })
}

export function parseRemoteImActivityData(value: unknown): RemoteImActivitySignal | undefined {
  try {
    const text = typeof value === 'string'
      ? value
      : value instanceof ArrayBuffer
        ? new TextDecoder().decode(new Uint8Array(value))
        : ArrayBuffer.isView(value)
          ? new TextDecoder().decode(
              new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            )
          : null
    const decoded = text === null ? value : JSON.parse(text)
    if (!decoded || typeof decoded !== 'object') return undefined
    const raw = decoded as Record<string, unknown>
    if (
      raw.namespace !== REMOTE_IM_ACTIVITY_NAMESPACE ||
      !Number.isSafeInteger(raw.sequence) || Number(raw.sequence) < 0 ||
      raw.version !== REMOTE_IM_ACTIVITY_VERSION ||
      typeof raw.activityId !== 'string' ||
      !REMOTE_IM_ACTIVITY_ID_PATTERN.test(raw.activityId) ||
      typeof raw.kind !== 'string' ||
      !REMOTE_IM_ACTIVITY_KINDS.has(raw.kind) ||
      typeof raw.active !== 'boolean' ||
      !Number.isSafeInteger(raw.startedAtMs) || Number(raw.startedAtMs) <= 0 ||
      !Number.isSafeInteger(raw.taskStartedAtMs) || Number(raw.taskStartedAtMs) <= 0 ||
      typeof raw.ttlMs !== 'number' ||
      !Number.isFinite(raw.ttlMs)
    ) return undefined
    const startedAtMs = raw.startedAtMs as number
    const taskStartedAtMs = raw.taskStartedAtMs as number
    if (taskStartedAtMs > startedAtMs) return undefined
    return {
      activityId: raw.activityId,
      sequence: raw.sequence as number,
      kind: raw.kind as RemoteImActivitySignal['kind'],
      active: raw.active,
      startedAtMs,
      taskStartedAtMs,
      ttlMs: Math.min(Math.max(Math.round(raw.ttlMs), 1_000), 30_000)
    }
  } catch {
    return undefined
  }
}

interface RemoteImCloudMetadata {
  conversation?: RemoteEvent
  attachment?: MediaDescriptor
  namespace: typeof REMOTE_IM_CLOUD_METADATA_NAMESPACE
  /** The sender's protocol version. May be newer than ours; see the gate in the parser. */
  version: number
  origin: RemoteImMessageOrigin
  interaction?: RemoteImTextInteraction
  captionAbove?: true
  artifact?: RemoteImGitDiffArtifact
  quote?: RemoteImMessageQuote
}

// 与 MaiChat 原生端 (TimSdkRemoteIMClient.cpp) 保持一致的字段上限：两端截断长度
// 不一样的话，一端存得下、另一端悄悄截短，出问题时很难看出是协议不对称。
const QUOTE_FIELD_LIMIT = 256
const QUOTE_DIGEST_LIMIT = 200

function quoteField(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value ? value.slice(0, limit) : undefined
}

/**
 * Decodes the quoted message a reply carries.
 *
 * Fault tolerance is deliberate and asymmetric: a malformed quote must never
 * invalidate the whole metadata object, because that would also discard
 * `origin` and downgrade a human message to the conservative fallback - a far
 * worse outcome than a missing quote block. Only `digest` is required; it is
 * the snapshot that makes the quote renderable without a local lookup.
 */
function parseRemoteImMessageQuote(value: unknown): RemoteImMessageQuote | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const digest = quoteField(raw.digest, QUOTE_DIGEST_LIMIT)
  if (!digest) return undefined
  const msgId = quoteField(raw.msgId, QUOTE_FIELD_LIMIT)
  const sender = quoteField(raw.sender, QUOTE_FIELD_LIMIT)
  const kind = quoteField(raw.kind, QUOTE_FIELD_LIMIT)
  return {
    ...(msgId ? { msgId } : {}),
    ...(sender ? { sender } : {}),
    digest,
    ...(kind ? { kind } : {})
  }
}

/** Encodes transport metadata shared by Web/Electron and native MaiChat clients. */
export function createRemoteImCloudCustomData(
  origin: RemoteImMessageOrigin,
  interaction?: RemoteImTextInteraction,
  artifact?: RemoteImGitDiffArtifact,
  attachment?: MediaDescriptor,
  conversation?: RemoteEvent
): string {
  const data = JSON.stringify({
    ...(conversation ? {conversation} : {}),
    namespace: REMOTE_IM_CLOUD_METADATA_NAMESPACE,
    version: REMOTE_IM_CLOUD_METADATA_VERSION,
    origin,
    ...(attachment && validMedia(attachment) ? { attachment } : {}),
    ...(interaction ? { interaction } : {}),
    ...(artifact ? { artifact } : {})
  } satisfies RemoteImCloudMetadata)
  // Match iOS. Never displace a diff or approval when the optional file
  // descriptor would put an ordinary message over the metadata budget.
  return attachment && new TextEncoder().encode(data).length > 1000
    ? createRemoteImCloudCustomData(origin, interaction, artifact)
    : data
}

const APPROVAL_TOKEN_PATTERN = /^approval-[A-Za-z0-9_-]{1,191}$/
const APPROVAL_ACTIONS = new Set<RemoteImApprovalAction>([
  'approve-once',
  'approve-prefix',
  'reject'
])

function parseApprovalAction(value: unknown): RemoteImApprovalAction | undefined {
  return typeof value === 'string' && APPROVAL_ACTIONS.has(value as RemoteImApprovalAction)
    ? (value as RemoteImApprovalAction)
    : undefined
}

function parseRemoteImTextInteraction(
  value: unknown,
  origin: RemoteImMessageOrigin
): RemoteImTextInteraction | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const token = typeof raw.token === 'string' ? raw.token : ''
  if (!APPROVAL_TOKEN_PATTERN.test(token)) return undefined

  if (raw.kind === 'approval-request' && origin === 'machine') {
    if (!Array.isArray(raw.actions)) return undefined
    const actions = raw.actions.map(parseApprovalAction)
    if (actions.some((action) => !action)) return undefined
    const normalized = actions as RemoteImApprovalAction[]
    if (
      normalized.length < 2 ||
      normalized.length > 3 ||
      new Set(normalized).size !== normalized.length ||
      !normalized.includes('approve-once') ||
      !normalized.includes('reject')
    ) {
      return undefined
    }
    return { kind: 'approval-request', token, actions: normalized }
  }

  if (raw.kind === 'approval-decision' && origin === 'human') {
    const action = parseApprovalAction(raw.action)
    return action ? { kind: 'approval-decision', token, action } : undefined
  }
  if (raw.kind === 'approval-resolved' && origin === 'machine') {
    const outcome = raw.outcome
    if (
      outcome === 'approved' ||
      outcome === 'rejected' ||
      outcome === 'auto-declined' ||
      outcome === 'resolved'
    ) {
      return { kind: 'approval-resolved', token, outcome }
    }
  }
  return undefined
}

function parseGitDiffArtifact(value: unknown): RemoteImGitDiffArtifact | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (
    raw.schema !== 'git-diff/v1' ||
    typeof raw.id !== 'string' ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(raw.id) ||
    typeof raw.repositoryName !== 'string' ||
    !raw.repositoryName.trim() ||
    raw.repositoryName.length > 255 ||
    typeof raw.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(raw.sha256) ||
    typeof raw.complete !== 'boolean'
  ) {
    return undefined
  }
  const source = raw.source
  if (!source || typeof source !== 'object') return undefined
  const sourceRaw = source as Record<string, unknown>
  if (
    (sourceRaw.kind !== 'working' && sourceRaw.kind !== 'commit' && sourceRaw.kind !== 'range') ||
    typeof sourceRaw.label !== 'string' ||
    !sourceRaw.label ||
    typeof sourceRaw.headOid !== 'string' ||
    !(/^[0-9a-f]{40,64}$/i.test(sourceRaw.headOid) ||
      (sourceRaw.kind === 'working' && sourceRaw.headOid === 'unborn'))
  ) {
    return undefined
  }
  const optionalString = (key: string): string | undefined => {
    const item = sourceRaw[key]
    return typeof item === 'string' && item.length <= 255 ? item : undefined
  }
  const nonNegativeInteger = (key: string): number | undefined => {
    const item = raw[key]
    return typeof item === 'number' && Number.isSafeInteger(item) && item >= 0
      ? item
      : undefined
  }
  const files = nonNegativeInteger('files')
  const additions = nonNegativeInteger('additions')
  const deletions = nonNegativeInteger('deletions')
  const sizeBytes = nonNegativeInteger('sizeBytes')
  if (files === undefined || additions === undefined || deletions === undefined || !sizeBytes) {
    return undefined
  }
  const requestedRef = optionalString('requestedRef')
  const requestedBase = optionalString('requestedBase')
  const requestedHead = optionalString('requestedHead')
  const baseOid = optionalString('baseOid')
  if (baseOid && !/^[0-9a-f]{40,64}$/i.test(baseOid)) return undefined
  return {
    schema: 'git-diff/v1',
    id: raw.id,
    repositoryName: raw.repositoryName,
    source: {
      kind: sourceRaw.kind,
      label: sourceRaw.label,
      ...(requestedRef ? { requestedRef } : {}),
      ...(requestedBase ? { requestedBase } : {}),
      ...(requestedHead ? { requestedHead } : {}),
      ...(baseOid ? { baseOid } : {}),
      headOid: sourceRaw.headOid
    },
    files,
    additions,
    deletions,
    sha256: raw.sha256.toLowerCase(),
    sizeBytes,
    complete: raw.complete
  }
}

export function parseRemoteImCloudMetadata(value: unknown): RemoteImCloudMetadata | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  try {
    const raw = JSON.parse(value) as Record<string, unknown> | null
    // 版本闸门只挡「比我们旧」的格式，不挡「比我们新」的：新增可选字段时
    // 各端不必同一天发版。这条规则与 MaiChat 原生端一致。
    if (
      !raw ||
      raw.namespace !== REMOTE_IM_CLOUD_METADATA_NAMESPACE ||
      typeof raw.version !== 'number' ||
      raw.version < REMOTE_IM_CLOUD_METADATA_VERSION ||
      (raw.origin !== 'human' && raw.origin !== 'machine')
    ) {
      return undefined
    }
    const origin = raw.origin
    const version = raw.version
    const captionAbove = raw.captionAbove === true ? true : undefined
    const artifact = raw.artifact === undefined ? undefined : parseGitDiffArtifact(raw.artifact)
    if (raw.artifact !== undefined && !artifact) return undefined
    const quote = parseRemoteImMessageQuote(raw.quote)
    const base = {
      namespace: REMOTE_IM_CLOUD_METADATA_NAMESPACE,
      version,
      origin,
      ...(validMedia(raw.attachment) ? { attachment: raw.attachment } : {}),
      ...(captionAbove ? { captionAbove } : {}),
      ...(artifact ? { artifact } : {}),
      ...(quote ? { quote } : {})
    } satisfies RemoteImCloudMetadata
    if (raw.interaction === undefined) {
      return base
    }
    const interaction = parseRemoteImTextInteraction(raw.interaction, origin)
    return interaction
      ? { ...base, interaction }
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Reads only this application's versioned metadata. Missing, malformed or
 * foreign custom data deliberately returns undefined so the host can apply its
 * conservative fallback policy.
 */
export function parseRemoteImMessageOrigin(cloudCustomData: unknown): RemoteImMessageOrigin | undefined {
  return parseRemoteImCloudMetadata(cloudCustomData)?.origin
}

function messageMetadata(message: Record<string, unknown>): RemoteImCloudMetadata | undefined {
  return parseRemoteImCloudMetadata(message.cloudCustomData)
}

export interface TencentImTextMessage {
  remoteMessageId: string | null
  fromUserId: string
  toUserId: string | null
  text: string
  origin?: RemoteImMessageOrigin
  interaction?: RemoteImTextInteraction
  quote?: RemoteImMessageQuote
  createdAt?: number
}

export interface TencentImAudioMessage {
  remoteMessageId: string | null
  fromUserId: string
  toUserId: string | null
  audioUrl: string
  durationSeconds: number | null
  sizeBytes: number | null
  uuid: string | null
  origin?: RemoteImMessageOrigin
  createdAt?: number
}

export interface TencentImImageMessage {
  remoteMessageId: string | null
  fromUserId: string
  toUserId: string | null
  imageUrl: string
  thumbnailUrl: string | null
  width: number | null
  height: number | null
  sizeBytes: number | null
  uuid: string | null
  fileName: string | null
  mimeType: string | null
  origin?: RemoteImMessageOrigin
  createdAt?: number
}

export interface TencentImFileMessage {
  remoteMessageId: string | null
  fromUserId: string
  toUserId: string | null
  fileUrl: string
  sizeBytes: number | null
  uuid: string | null
  fileName: string | null
  mimeType: string | null
  origin?: RemoteImMessageOrigin
  artifact?: RemoteImGitDiffArtifact
  createdAt?: number
}

export function extractUserSig(payload: unknown): string {
  if (payload && typeof payload === 'object') {
    const value = payload as { userSig?: unknown }
    if (typeof value.userSig === 'string' && value.userSig.trim()) {
      return value.userSig.trim()
    }
  }
  throw new Error('凭证接口响应缺少有效凭证')
}

export interface GenerateTencentUserSigInput {
  sdkAppId: number
  userId: string
  secretKey: string
  expireSeconds?: number
  nowSeconds?: number
}

export interface TencentUserSigLifetime {
  issuedAtSeconds: number
  expiresAtSeconds: number
  ttlSeconds: number
}

interface ResolvedTencentUserSig {
  userSig: string
  lifetime: TencentUserSigLifetime | null
}

const DEFAULT_TENCENT_USER_SIG_TTL_SECONDS = 7 * 24 * 60 * 60
const TENCENT_USER_SIG_REFRESH_LEAD_SECONDS = 20 * 60
const TENCENT_USER_SIG_FAILURE_WINDOW_MS = 10_000
const TENCENT_USER_SIG_MAX_CONSECUTIVE_FAILURES = 3

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.slice(index, index + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

function toTencentBase64Url(base64: string): string {
  return base64.replace(/\+/g, '*').replace(/\//g, '-').replace(/=/g, '_')
}

async function hmacSha256Base64(secretKey: string, content: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secretKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(content))
  return bytesToBase64(new Uint8Array(signature))
}

async function deflateUtf8(input: string): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持生成本地登录凭证')
  }
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function inflateUtf8(input: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持解析登录凭证有效期')
  }
  const bytes = new Uint8Array(input.byteLength)
  bytes.set(input)
  const stream = new Blob([bytes.buffer]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Response(stream).text()
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

export async function inspectTencentUserSigLifetime(
  userSig: string
): Promise<TencentUserSigLifetime | null> {
  try {
    const base64 = userSig.replace(/\*/g, '+').replace(/-/g, '/').replace(/_/g, '=')
    const payload = JSON.parse(await inflateUtf8(base64ToBytes(base64))) as Record<string, unknown>
    const issuedAtSeconds = Number(payload['TLS.time'])
    const ttlSeconds = Number(payload['TLS.expire'])
    if (
      !Number.isSafeInteger(issuedAtSeconds) ||
      issuedAtSeconds <= 0 ||
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds <= 0
    ) {
      return null
    }
    return {
      issuedAtSeconds,
      expiresAtSeconds: issuedAtSeconds + ttlSeconds,
      ttlSeconds
    }
  } catch {
    return null
  }
}

export async function generateTencentUserSig(input: GenerateTencentUserSigInput): Promise<string> {
  const userId = input.userId.trim()
  const secretKey = input.secretKey.trim()
  if (!Number.isInteger(input.sdkAppId) || input.sdkAppId <= 0) {
    throw new Error('IM 应用配置无效')
  }
  if (!userId) throw new Error('请填写登录账号')
  if (!secretKey) throw new Error('内置连接凭证无效')

  const expireSeconds = input.expireSeconds ?? DEFAULT_TENCENT_USER_SIG_TTL_SECONDS
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  const contentToSign =
    `TLS.identifier:${userId}\n` +
    `TLS.sdkappid:${input.sdkAppId}\n` +
    `TLS.time:${nowSeconds}\n` +
    `TLS.expire:${expireSeconds}\n`
  const sig = await hmacSha256Base64(secretKey, contentToSign)
  const payload = {
    'TLS.ver': '2.0',
    'TLS.identifier': userId,
    'TLS.sdkappid': input.sdkAppId,
    'TLS.expire': expireSeconds,
    'TLS.time': nowSeconds,
    'TLS.sig': sig
  }
  return toTencentBase64Url(bytesToBase64(await deflateUtf8(JSON.stringify(payload))))
}

function getTextPayload(message: Record<string, unknown>): string | null {
  const payload = message.payload
  if (!payload || typeof payload !== 'object') return null
  const text = (payload as { text?: unknown }).text
  return typeof text === 'string' && text.trim() ? text : null
}

function getStringField(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function getTencentImFriendListPayload(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload
  if (!payload || typeof payload !== 'object') return null
  const raw = payload as Record<string, unknown>
  for (const key of ['data', 'friendList', 'friends', 'list', 'items']) {
    const nested = getTencentImFriendListPayload(raw[key])
    if (nested !== null) return nested
  }
  return null
}

function getTencentImFriendUserId(friend: unknown): string | null {
  if (typeof friend === 'string') return friend.trim() || null
  if (!friend || typeof friend !== 'object') return null
  const raw = friend as Record<string, unknown>
  const direct = getStringField(raw, [
    'userID',
    'userId',
    'userIDList',
    'identifier',
    'friendUserID',
    'friendUserId'
  ])
  if (direct) return direct
  for (const key of ['profile', 'friendProfile', 'userProfile', 'friendInfo', 'userInfo']) {
    const nested = raw[key]
    if (nested && typeof nested === 'object') {
      const userId = getTencentImFriendUserId(nested)
      if (userId) return userId
    }
  }
  return null
}

export function extractTencentImFriendUserIds(payload: unknown): string[] {
  return Array.from(
    new Set(
      (getTencentImFriendListPayload(payload) ?? [])
        .map((friend) => getTencentImFriendUserId(friend))
        .filter((userId): userId is string => Boolean(userId))
    )
  )
}

function parseTencentImFriendUserIdsSnapshot(payload: unknown): string[] | null {
  const friends = getTencentImFriendListPayload(payload)
  if (friends === null) return null
  const userIds: string[] = []
  for (const friend of friends) {
    const userId = getTencentImFriendUserId(friend)
    if (!userId) return null
    userIds.push(userId)
  }
  return Array.from(new Set(userIds))
}

function getNumberField(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string') {
      const parsed = Number(value.trim())
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

function isTencentAudioMessage(message: Record<string, unknown>): boolean {
  const type = typeof message.type === 'string' ? message.type : ''
  return type === 'TIMSoundElem' || type === 'MSG_AUDIO'
}

function isTencentImageMessage(message: Record<string, unknown>): boolean {
  const type = typeof message.type === 'string' ? message.type : ''
  return type === 'TIMImageElem' || type === 'MSG_IMAGE'
}

function isTencentFileMessage(message: Record<string, unknown>): boolean {
  const type = typeof message.type === 'string' ? message.type : ''
  return type === 'TIMFileElem' || type === 'MSG_FILE'
}

function isTencentVideoMessage(message: Record<string, unknown>): boolean {
  const type = typeof message.type === 'string' ? message.type : ''
  // Web SDK 的常量是 TIMVideoFileElem（不是移动端/C SDK 那套 TIMVideoElem）。
  // 三个都认，免得换个发送端就收不到。
  return type === 'TIMVideoFileElem' || type === 'TIMVideoElem' || type === 'MSG_VIDEO'
}

function mimeTypeFromFileName(fileName: string | null): string | null {
  const ext = fileName?.split('.').pop()?.trim().toLowerCase()
  switch (ext) {
    case 'md':
    case 'markdown':
      return 'text/markdown'
    case 'html':
    case 'htm':
      return 'text/html'
    default:
      return null
  }
}

function getAudioPayload(
  message: Record<string, unknown>
): Omit<TencentImAudioMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null {
  if (!isTencentAudioMessage(message)) return null
  const payload = message.payload
  if (!payload || typeof payload !== 'object') return null
  const audio = payload as Record<string, unknown>
  const audioUrl = getStringField(audio, ['url', 'URL', 'downloadUrl', 'downloadURL'])
  if (!audioUrl) return null
  return {
    audioUrl,
    durationSeconds: getNumberField(audio, ['duration', 'second', 'seconds', 'time']),
    sizeBytes: getNumberField(audio, ['size', 'dataSize', 'fileSize']),
    uuid: getStringField(audio, ['uuid', 'UUID', 'fileId', 'fileID'])
  }
}

function toRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
}

function getImageInfoArray(payload: Record<string, unknown>): Record<string, unknown>[] {
  for (const key of ['imageInfoArray', 'imageList', 'imageArray', 'images']) {
    const images = toRecordArray(payload[key])
    if (images.length > 0) return images
  }
  return []
}

function getImageInfoUrl(info: Record<string, unknown>): string | null {
  return getStringField(info, ['url', 'URL', 'imageUrl', 'imageURL', 'downloadUrl', 'downloadURL'])
}

function getImageInfoScore(info: Record<string, unknown>): number {
  const size = getNumberField(info, ['size', 'dataSize', 'fileSize'])
  if (size !== null) return size
  const width = getNumberField(info, ['width', 'imageWidth'])
  const height = getNumberField(info, ['height', 'imageHeight'])
  return (width ?? 0) * (height ?? 0)
}

function getImagePayload(
  message: Record<string, unknown>
): Omit<TencentImImageMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null {
  // An original image can arrive as TIMFileElem. Match both native fields
  // before routing it as a picture, and never submit it a second time as a file.
  if (isTencentFileMessage(message)) {
    const meta = messageMetadata(message)
    const image = meta?.attachment
    if (meta?.version !== 2 || image?.kind !== 'image') return null
    const file = getFilePayload(message)
    if (!file || file.fileName !== image.name || file.sizeBytes !== image.size) return null
    return {
      imageUrl: file.fileUrl,
      thumbnailUrl: null,
      width: null,
      height: null,
      uuid: file.uuid,
      fileName: image.name,
      sizeBytes: image.size,
      mimeType: imageMime(image.name) ?? null
    }
  }
  if (!isTencentImageMessage(message)) return null
  const payload = message.payload
  if (!payload || typeof payload !== 'object') return null
  const image = payload as Record<string, unknown>
  const imageInfos = getImageInfoArray(image).filter((info) => Boolean(getImageInfoUrl(info)))

  const primaryInfo =
    imageInfos.length > 0
      ? imageInfos.reduce((current, next) =>
          getImageInfoScore(next) > getImageInfoScore(current) ? next : current
        )
      : image
  const imageUrl = getImageInfoUrl(primaryInfo)
  if (!imageUrl) return null

  const thumbnailInfo =
    imageInfos.length > 1
      ? imageInfos.reduce((current, next) =>
          getImageInfoScore(next) < getImageInfoScore(current) ? next : current
        )
      : null
  const rawMimeType = getStringField(image, ['mimeType', 'contentType'])
  return {
    imageUrl,
    thumbnailUrl: thumbnailInfo ? getImageInfoUrl(thumbnailInfo) : null,
    width: getNumberField(primaryInfo, ['width', 'imageWidth']),
    height: getNumberField(primaryInfo, ['height', 'imageHeight']),
    sizeBytes: getNumberField(primaryInfo, ['size', 'dataSize', 'fileSize']),
    uuid: getStringField(image, ['uuid', 'UUID', 'imageUUID', 'fileId', 'fileID']),
    fileName: getStringField(image, ['fileName', 'filename', 'name']),
    mimeType: rawMimeType?.startsWith('image/') ? rawMimeType : null
  }
}

function getFilePayload(
  message: Record<string, unknown>
): Omit<TencentImFileMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null {
  if (!isTencentFileMessage(message)) return null
  const payload = message.payload
  if (!payload || typeof payload !== 'object') return null
  const file = payload as Record<string, unknown>
  // 腾讯 Web SDK 的文件元素把地址放在 **fileUrl**（content = { downloadFlag, fileUrl,
  // uuid, fileName, fileSize }），不是图片/语音那样的 url。这里以前只找 url，取不到
  // 就 return null，于是每一条收到的文件都在渲染层被静默丢掉——不进主进程、不落库、
  // 连一条失败回执都没有，发送方看到的是「发送成功」而接收方毫无反应。
  const fileUrl = getStringField(file, [
    'fileUrl',
    'fileURL',
    'url',
    'URL',
    'downloadUrl',
    'downloadURL'
  ])
  if (!fileUrl) return null
  const fileName = getStringField(file, ['fileName', 'filename', 'name'])
  // 不再按 MIME 过滤。以前只放行 md/html，其余类型在这里就被丢掉，用户发来的
  // pdf/zip/docx 会**静默消失**——连一条"收到但不支持"都没有。发送侧
  // （send-file）早就不限类型了，接收侧没跟上是不对称。
  const mimeType =
    getStringField(file, ['mimeType', 'contentType']) ?? mimeTypeFromFileName(fileName)
  return {
    fileUrl,
    sizeBytes: getNumberField(file, ['size', 'dataSize', 'fileSize']),
    uuid: getStringField(file, ['uuid', 'UUID', 'fileId', 'fileID']),
    fileName,
    mimeType
  }
}

interface TencentImElement {
  type: string
  content: unknown
}

// 腾讯 Web SDK 的 Message 只暴露单一 type/payload（取自首个元素），多元素消息（如
// 图片 + 配文）的其余元素藏在私有 _elements 里。这里把整条消息的元素列表取出来，
// 逐元素解析，才能把随图片一起发来的配文一并读到（否则配文在接收层就被丢掉）。
function getTencentImMessageElements(message: Record<string, unknown>): TencentImElement[] {
  const raw = (message as { _elements?: unknown })._elements
  if (Array.isArray(raw)) {
    const list = raw
      .filter((element): element is Record<string, unknown> => Boolean(element && typeof element === 'object'))
      .map((element) => ({
        type: typeof element.type === 'string' ? element.type : '',
        content: (element as { content?: unknown }).content
      }))
    if (list.length > 0) return list
  }
  // 回退：SDK 未暴露 _elements（或为空）时退回单元素（公开的 type/payload）。
  return [
    {
      type: typeof message.type === 'string' ? message.type : '',
      content: (message as { payload?: unknown }).payload
    }
  ]
}

export interface TencentImMessageParts {
  image: Omit<TencentImImageMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null
  file: Omit<TencentImFileMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null
  audio: Omit<TencentImAudioMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null
  /**
   * 视频按「文件」投递：下载到缓存后把本地路径交给 AICLI，与收文件完全同一条链路。
   * 单独留一个字段而不是直接塞进 file，只是为了运行日志能把两者分开——
   * 排障时「收到 3 个文件」和「收到 1 个视频 2 个文件」是两回事。
   */
  video: Omit<TencentImFileMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null
  caption: string | null
  /** false = attachment then caption; true = caption then attachment. Caption presence is `caption`. */
  captionAbove: boolean
}

const VIDEO_MIME_BY_FORMAT: Record<string, string> = {
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  quicktime: 'video/quicktime'
}

/**
 * 把收到的视频元素映射成文件形态。视频元素不带文件名，扩展名只能从 videoFormat 推；
 * 一个都推不出来时按 mp4 兜底——SDK 本来就只收 mp4/mov，落成 .bin 反而让接收方
 * 拿到一个双击打不开的文件。
 */
function getVideoAsFilePayload(
  message: Record<string, unknown>
): Omit<TencentImFileMessage, 'remoteMessageId' | 'fromUserId' | 'toUserId' | 'createdAt'> | null {
  if (!isTencentVideoMessage(message)) return null
  const payload = message.payload
  if (!payload || typeof payload !== 'object') return null
  const video = payload as Record<string, unknown>
  const fileUrl = getStringField(video, ['remoteVideoUrl', 'videoUrl', 'url', 'URL'])
  if (!fileUrl) return null
  const uuid = getStringField(video, ['videoUUID', 'videoUuid', 'uuid', 'UUID'])
  const format = (getStringField(video, ['videoFormat', 'format']) ?? 'mp4').toLowerCase()
  const extension = /^[a-z0-9]{1,8}$/.test(format) ? format : 'mp4'
  return {
    fileUrl,
    sizeBytes: getNumberField(video, ['videoSize', 'size', 'fileSize']),
    uuid,
    fileName: `${uuid || 'remote-im-video'}.${extension}`,
    mimeType: VIDEO_MIME_BY_FORMAT[format] ?? `video/${extension}`
  }
}

// 把一条（可能多元素的）消息拆成：首个图片/文件/语音附件 + 首条非空文本（作为附件配文）。
// 复用既有的单元素 payload 解析器：为每个元素构造 { type, payload } 伪消息喂进去。
export function extractTencentImMessageParts(message: Record<string, unknown>): TencentImMessageParts {
  const parts: TencentImMessageParts = {
    image: null,
    file: null,
    audio: null,
    video: null,
    caption: null,
    captionAbove: false
  }
  if (hasStudioRoute(message.cloudCustomData)) return parts
  const elements = getTencentImMessageElements(message)
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index]
    const pseudo = { ...message, type: element.type, payload: element.content }
    if (!parts.image) {
      const image = getImagePayload(pseudo)
      if (image) {
        parts.image = image
        continue
      }
    }
    if (!parts.file) {
      const file = getFilePayload(pseudo)
      if (file) {
        parts.file = file
        continue
      }
    }
    if (!parts.audio) {
      const audio = getAudioPayload(pseudo)
      if (audio) {
        parts.audio = audio
        continue
      }
    }
    if (!parts.video) {
      const video = getVideoAsFilePayload(pseudo)
      if (video) {
        parts.video = video
        continue
      }
    }
    if (parts.caption === null) {
      const text = getTextPayload(pseudo)
      if (text) {
        parts.caption = text
      }
    }
  }
  parts.captionAbove = parts.caption !== null && messageMetadata(message)?.captionAbove === true
  return parts
}

export function extractTencentImTextMessages(event: unknown): TencentImTextMessage[] {
  const data = event && typeof event === 'object' ? (event as { data?: unknown }).data : null
  if (!Array.isArray(data)) return []
  return data.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const message = item as Record<string, unknown>
    if (hasStudioRoute(message.cloudCustomData)) return []
    const text = getTextPayload(message)
    if (!text) return []
    const from = typeof message.from === 'string' ? message.from : ''
    if (!from) return []
    const metadata = messageMetadata(message)
    return [
      {
        remoteMessageId: typeof message.ID === 'string' ? message.ID : null,
        fromUserId: from,
        toUserId: typeof message.to === 'string' ? message.to : null,
        text,
        ...(metadata?.origin ? { origin: metadata.origin } : {}),
        ...(metadata?.interaction ? { interaction: metadata.interaction } : {}),
        ...(metadata?.quote ? { quote: metadata.quote } : {}),
        createdAt: typeof message.time === 'number' ? message.time * 1000 : undefined
      }
    ]
  })
}

export interface TencentImRoamedTextMessage {
  remoteMessageId: string
  fromUserId: string
  toUserId: string | null
  text: string
  origin?: RemoteImMessageOrigin
  createdAt: number | undefined
  flow: 'in' | 'out'
}

// 漫游历史（getMessageList 返回的 messageList）里的文本消息：与实时事件不同，
// 双向消息（flow in/out）都在，且必须带 SDK 消息 ID 才能与已入库的消息去重——
// 没有 ID 的条目直接丢弃（无法安全合并）。
export function extractTencentImRoamedTextMessages(
  messageList: unknown
): TencentImRoamedTextMessage[] {
  if (!Array.isArray(messageList)) return []
  return messageList.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const message = item as Record<string, unknown>
    if (hasStudioRoute(message.cloudCustomData)) return []
    const text = getTextPayload(message)
    if (!text) return []
    const remoteMessageId = typeof message.ID === 'string' && message.ID.trim() ? message.ID : null
    if (!remoteMessageId) return []
    const from = typeof message.from === 'string' ? message.from : ''
    if (!from) return []
    const flow = message.flow === 'out' ? 'out' : 'in'
    const metadata = messageMetadata(message)
    const origin = metadata?.origin
    return [
      {
        remoteMessageId,
        fromUserId: from,
        toUserId: typeof message.to === 'string' ? message.to : null,
        text,
        ...(origin ? { origin } : {}),
        createdAt: typeof message.time === 'number' ? message.time * 1000 : undefined,
        flow
      } as TencentImRoamedTextMessage
    ]
  })
}

export function extractTencentImImageMessages(event: unknown): TencentImImageMessage[] {
  const data = event && typeof event === 'object' ? (event as { data?: unknown }).data : null
  if (!Array.isArray(data)) return []
  return data.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const message = item as Record<string, unknown>
    if (hasStudioRoute(message.cloudCustomData)) return []
    const image = getImagePayload(message)
    if (!image) return []
    const from = typeof message.from === 'string' ? message.from : ''
    if (!from) return []
    const metadata = messageMetadata(message)
    const origin = metadata?.origin
    return [
      {
        remoteMessageId: typeof message.ID === 'string' ? message.ID : null,
        fromUserId: from,
        toUserId: typeof message.to === 'string' ? message.to : null,
        ...image,
        ...(origin ? { origin } : {}),
        createdAt: typeof message.time === 'number' ? message.time * 1000 : undefined
      }
    ]
  })
}

export function extractTencentImFileMessages(event: unknown): TencentImFileMessage[] {
  const data = event && typeof event === 'object' ? (event as { data?: unknown }).data : null
  if (!Array.isArray(data)) return []
  return data.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const message = item as Record<string, unknown>
    if (hasStudioRoute(message.cloudCustomData)) return []
    const file = getFilePayload(message)
    if (!file || getImagePayload(message)) return []
    const from = typeof message.from === 'string' ? message.from : ''
    if (!from) return []
    const metadata = messageMetadata(message)
    const origin = metadata?.origin
    return [
      {
        remoteMessageId: typeof message.ID === 'string' ? message.ID : null,
        fromUserId: from,
        toUserId: typeof message.to === 'string' ? message.to : null,
        ...file,
        ...(origin ? { origin } : {}),
        ...(metadata?.artifact ? { artifact: metadata.artifact } : {}),
        createdAt: typeof message.time === 'number' ? message.time * 1000 : undefined
      }
    ]
  })
}

export function extractTencentImAudioMessages(event: unknown): TencentImAudioMessage[] {
  const data = event && typeof event === 'object' ? (event as { data?: unknown }).data : null
  if (!Array.isArray(data)) return []
  return data.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const message = item as Record<string, unknown>
    if (hasStudioRoute(message.cloudCustomData)) return []
    const audio = getAudioPayload(message)
    if (!audio) return []
    const from = typeof message.from === 'string' ? message.from : ''
    if (!from) return []
    const origin = messageMetadata(message)?.origin
    return [
      {
        remoteMessageId: typeof message.ID === 'string' ? message.ID : null,
        fromUserId: from,
        toUserId: typeof message.to === 'string' ? message.to : null,
        ...audio,
        ...(origin ? { origin } : {}),
        createdAt: typeof message.time === 'number' ? message.time * 1000 : undefined
      }
    ]
  })
}

/**
 * 按账号配置取 userSig：secret-key 本地算，endpoint 走凭证接口。
 *
 * 导出是给远程桌面用的：TRTC 和 IM 同 sdkAppId、同 userId，签名必须
 * 用同一套规则算出来。远程桌面那边原先无条件本地生成，账号是 endpoint
 * 模式时 secretKey 为空，直接抛「内置连接凭证无效」。
 */
async function resolveUserSig(config: RemoteImConfig): Promise<ResolvedTencentUserSig> {
  if (config.userSigMode === 'secret-key') {
    const issuedAtSeconds = Math.floor(Date.now() / 1000)
    const userSig = await generateTencentUserSig({
      sdkAppId: config.sdkAppId ?? 0,
      userId: config.desktopUserId,
      secretKey: config.userSigSecretKey,
      expireSeconds: DEFAULT_TENCENT_USER_SIG_TTL_SECONDS,
      nowSeconds: issuedAtSeconds
    })
    return {
      userSig,
      lifetime: {
        issuedAtSeconds,
        expiresAtSeconds: issuedAtSeconds + DEFAULT_TENCENT_USER_SIG_TTL_SECONDS,
        ttlSeconds: DEFAULT_TENCENT_USER_SIG_TTL_SECONDS
      }
    }
  }
  const response = await fetch(config.userSigEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sdkAppId: config.sdkAppId,
      userId: config.desktopUserId
    })
  })
  if (!response.ok) {
    throw new Error(`凭证接口返回 HTTP ${response.status}`)
  }
  const userSig = extractUserSig(await response.json())
  return {
    userSig,
    lifetime: await inspectTencentUserSigLifetime(userSig)
  }
}

export async function requestUserSig(config: RemoteImConfig): Promise<string> {
  return (await resolveUserSig(config)).userSig
}

async function loadTencentImSdk(): Promise<any> {
  const mod: any = await import('@tencentcloud/lite-chat')
  return mod.default ?? mod.TencentCloudChat ?? mod
}

function waitForTencentImReady(chat: any, TencentCloudChat: any): Promise<void> {
  if (typeof chat.isReady === 'function' && chat.isReady()) return Promise.resolve()
  if (typeof chat.on !== 'function') return Promise.resolve()

  const eventName = TencentCloudChat.EVENT?.SDK_READY ?? 'sdkStateReady'
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chat.off?.(eventName, onReady)
      if (error) reject(error)
      else resolve()
    }
    const onReady = (): void => finish()
    const timer = setTimeout(
      () => finish(new Error('IM SDK 就绪超时')),
      15_000
    )
    chat.on(eventName, onReady)
    if (typeof chat.isReady === 'function' && chat.isReady()) finish()
  })
}

function getTencentImApiFailure(action: string, result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const response = result as { code?: unknown; message?: unknown }
  const code = Number(response.code ?? 0)
  if (!Number.isFinite(code) || code === 0) return null
  const message =
    typeof response.message === 'string' && response.message.trim()
      ? response.message.trim()
      : JSON.stringify(result)
  return `IM ${getTencentImApiActionLabel(action)}失败 (${code}): ${message}`
}

const TENCENT_USER_SIG_EXPIRED_ERROR_CODES = new Set([
  6206,
  6226,
  70001,
  70052,
  -10001,
  -10003
])

function getTencentImErrorCode(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null
  const source = value as { code?: unknown; errorCode?: unknown }
  const code = Number(source.code ?? source.errorCode)
  return Number.isFinite(code) ? code : null
}

function isTencentUserSigExpiredFailure(value: unknown): boolean {
  const code = getTencentImErrorCode(value)
  if (code !== null && TENCENT_USER_SIG_EXPIRED_ERROR_CODES.has(code)) return true
  const message = value instanceof Error ? value.message : String(value ?? '')
  return (
    /user\s*sig.{0,32}(expired|过期|失效)/i.test(message) ||
    /(登录凭证|票据).{0,16}(过期|失效)/.test(message) ||
    /(?:^|\D)(6206|6226|70001|70052|-10001|-10003)(?:\D|$)/.test(message)
  )
}

function getTencentImApiActionLabel(action: string): string {
  switch (action) {
    case 'login':
      return '登录'
    case 'send':
      return '发送'
    case 'friend-list':
      return '好友列表同步'
    default:
      return '操作'
  }
}

function summarizeTencentImApiResult(result: unknown): { code: number | null; message: string | null } {
  if (!result || typeof result !== 'object') return { code: null, message: null }
  const response = result as { code?: unknown; message?: unknown }
  const code = Number(response.code ?? 0)
  return {
    code: Number.isFinite(code) ? code : null,
    message: typeof response.message === 'string' ? response.message : null
  }
}

function summarizeTencentImMessage(message: unknown): Record<string, unknown> | null {
  if (!message || typeof message !== 'object') return null
  const raw = message as Record<string, unknown>
  return {
    ID: typeof raw.ID === 'string' ? raw.ID : null,
    conversationID: typeof raw.conversationID === 'string' ? raw.conversationID : null,
    to: typeof raw.to === 'string' ? raw.to : null,
    type: typeof raw.type === 'string' ? raw.type : null
  }
}

function getTencentImLoginUser(chat: any): string | null {
  if (typeof chat.getLoginUser !== 'function') return null
  const userId = chat.getLoginUser()
  return typeof userId === 'string' && userId.trim() ? userId.trim() : ''
}

async function loginTencentImClient(
  chat: any,
  TencentCloudChat: any,
  config: RemoteImConfig,
  emitRuntimeLog?: (event: string, patch?: Partial<RemoteImRuntimeLogEntryInput>) => void
): Promise<TencentUserSigLifetime | null> {
  try {
    emitRuntimeLog?.('login:user-sig:start', {
      detail: { mode: config.userSigMode }
    })
    const resolvedUserSig = await resolveUserSig(config)
    const remainingTtlSeconds = resolvedUserSig.lifetime
      ? Math.max(0, resolvedUserSig.lifetime.expiresAtSeconds - Math.floor(Date.now() / 1000))
      : null
    emitRuntimeLog?.('login:user-sig:ready', {
      detail: {
        mode: config.userSigMode,
        issuedAtSeconds: resolvedUserSig.lifetime?.issuedAtSeconds ?? null,
        expiresAtSeconds: resolvedUserSig.lifetime?.expiresAtSeconds ?? null,
        remainingTtlSeconds
      }
    })
    emitRuntimeLog?.('login:start')
    const result = await chat.login({
      userID: config.desktopUserId,
      userSig: resolvedUserSig.userSig
    })
    emitRuntimeLog?.('login:resolved', {
      detail: summarizeTencentImApiResult(result)
    })
    const failure = getTencentImApiFailure('login', result)
    if (failure) throw new Error(failure)
    emitRuntimeLog?.('ready:wait:start', {
      detail: {
        isReady: typeof chat.isReady === 'function' ? Boolean(chat.isReady()) : null
      }
    })
    await waitForTencentImReady(chat, TencentCloudChat)

    const loginUser = getTencentImLoginUser(chat)
    emitRuntimeLog?.('ready:wait:resolved', {
      detail: { loginUser }
    })
    if (loginUser !== null && loginUser !== config.desktopUserId) {
      throw new Error(
        loginUser
          ? `IM 已登录账号 ${loginUser}，预期 ${config.desktopUserId}`
          : 'IM 登录未建立有效会话'
      )
    }
    return resolvedUserSig.lifetime
  } catch (err) {
    emitRuntimeLog?.('login:failed', {
      detail: { error: err instanceof Error ? err.message : String(err) }
    })
    throw err
  }
}

export interface TencentImSendTextOptions {
  conversation?: RemoteEvent
  messageId?: number | null
  /** Defaults to machine so an unclassified programmatic sender cannot create an auto-reply loop. */
  origin?: RemoteImMessageOrigin
  interaction?: RemoteImTextInteraction
}

export type TencentImSendImageOptions = TencentImSendTextOptions
export interface TencentImSendFileOptions extends TencentImSendTextOptions {
  artifact?: RemoteImGitDiffArtifact
}
export type TencentImSendVideoOptions = TencentImSendTextOptions

export interface TencentImSendResult {
  remoteMessageId: string | null
}

export interface TencentImRuntime {
  disconnect(): Promise<void>
  listFriendUserIds?(): Promise<string[]>
  // 登录后补拉各 C2C 会话的漫游文本消息（离线期间的消息只能从这里拿到），
  // 供宿主按 remoteMessageId 去重后补入本地消息库。
  listRoamedTextMessages?(options?: {
    perConversationCount?: number
  }): Promise<TencentImRoamedTextMessage[]>
  sendText(
    toUserId: string,
    text: string,
    options?: TencentImSendTextOptions
  ): Promise<TencentImSendResult | void>
  sendActivity?(
    toUserId: string,
    signal: RemoteImActivitySignal
  ): Promise<TencentImSendResult | void>
  sendToolFrame?(
    toUserId: string,
    frame: string,
    options: { isCurrent(): boolean | Promise<boolean> }
  ): Promise<TencentImSendResult | void>
  sendImage?(
    toUserId: string,
    file: File,
    options?: TencentImSendImageOptions
  ): Promise<TencentImSendResult | void>
  sendFile?(
    toUserId: string,
    file: File,
    options?: TencentImSendFileOptions
  ): Promise<TencentImSendResult | void>
  sendVideo?(
    toUserId: string,
    file: File,
    options?: TencentImSendVideoOptions
  ): Promise<TencentImSendResult | void>
}

/** 视频时长探测的硬超时。探不出来不该拖住整条发送链路。 */
const VIDEO_DURATION_PROBE_TIMEOUT_MS = 3_000

/**
 * 用 <video> 读一次 metadata 拿时长（秒）。腾讯 IM Web SDK 直接从 File 上读
 * `duration` 字段，而浏览器的 File 根本没有这个字段——不补的话对端气泡永远显示 0 秒。
 * 任何一步失败都返回 0：时长只是展示信息，不值得让发送失败。
 */
export async function probeVideoDurationSeconds(file: File): Promise<number> {
  try {
    if (typeof document === 'undefined') return 0
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return 0
    const objectUrl = URL.createObjectURL(file)
    return await new Promise<number>((resolve) => {
      let settled = false
      const element = document.createElement('video')
      const finish = (seconds: number) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        element.removeAttribute('src')
        URL.revokeObjectURL(objectUrl)
        resolve(Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0)
      }
      const timer = setTimeout(() => finish(0), VIDEO_DURATION_PROBE_TIMEOUT_MS)
      element.preload = 'metadata'
      element.onloadedmetadata = () => finish(element.duration)
      element.onerror = () => finish(0)
      element.src = objectUrl
    })
  } catch {
    return 0
  }
}

/** 把探到的时长挂到 File 上供 SDK 读取；挂不上就原样返回（SDK 落到 0 秒）。 */
export function withProbedVideoDuration(file: File, durationSeconds: number): File {
  if (!(durationSeconds > 0)) return file
  try {
    Object.defineProperty(file, 'duration', {
      value: durationSeconds,
      configurable: true,
      enumerable: false,
      writable: true
    })
  } catch {
    // 只读/密封的 File 实现：交给 SDK 的 0 秒兜底。
  }
  return file
}

// sendMessage resolve 结果里带服务端确认的消息（含 ID）。取出来回填到本地
// 出站记录，漫游重投同一条消息时才能按 remote_message_id 去重。
export function getSentRemoteMessageId(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const message = (result as { data?: { message?: unknown } }).data?.message
  if (!message || typeof message !== 'object') return null
  const id = (message as { ID?: unknown }).ID
  return typeof id === 'string' && id.trim() ? id : null
}

export async function connectTencentImClient(input: {
  projectId: string
  config: RemoteImConfig
  onIncomingText: (message: RemoteImIncomingTextMessage) => void
  onIncomingActivity?: (message: RemoteImIncomingActivityMessage) => void
  onIncomingAudio?: (message: RemoteImIncomingAudioMessage) => void
  onIncomingImage?: (message: RemoteImIncomingImageMessage) => void
  onIncomingFile?: (message: RemoteImIncomingFileMessage) => void
  onFriendListUpdated?: (userIds: string[]) => void
  onRuntimeLog?: (entry: RemoteImRuntimeLogEntryInput) => void
  onConnectionStateChanged?: (
    state: 'connecting' | 'connected' | 'error',
    detail: string | null
  ) => void
}): Promise<TencentImRuntime> {
  const emitRuntimeLog = (
    event: string,
    patch: Partial<RemoteImRuntimeLogEntryInput> = {}
  ): void => {
    input.onRuntimeLog?.({
      projectId: input.projectId,
      sdkAppId: input.config.sdkAppId,
      desktopUserId: input.config.desktopUserId,
      event,
      createdAt: Date.now(),
      ...patch
    })
  }

  emitRuntimeLog('connect:start')
  const TencentCloudChat = await loadTencentImSdk()
  const chat = TencentCloudChat.create({ SDKAppID: input.config.sdkAppId })
  emitRuntimeLog('sdk:create')
  chat.setLogLevel?.(1)
  let sdkReady = false
  let loggedInUserId: string | null = null
  const userSigExpiredType =
    TencentCloudChat.TYPES?.KICKED_OUT_USERSIG_EXPIRED ?? 'userSigExpired'
  const multipleAccountType =
    TencentCloudChat.TYPES?.KICKED_OUT_MULT_ACCOUNT ?? 'multipleAccount'
  const multipleDeviceType =
    TencentCloudChat.TYPES?.KICKED_OUT_MULT_DEVICE ?? 'multipleDevice'
  const restApiKickType = TencentCloudChat.TYPES?.KICKED_OUT_REST_API ?? 'REST_API_Kick'
  const repeatedUserSigFailureType = 'repeatedUserSigFailure'
  let terminalKickType: string | null = null
  let userSigExpired = false
  let currentUserSigLifetime: TencentUserSigLifetime | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let userSigFailureResetTimer: ReturnType<typeof setTimeout> | null = null
  let loginInFlight: Promise<void> | null = null
  let disconnected = false
  let lastKickEvent: { type: string; createdAt: number } | null = null
  let consecutiveUserSigFailures = 0
  let lastUserSigFailureAt = 0

  const userSigLogDetail = (): Record<string, unknown> => {
    const nowSeconds = Math.floor(Date.now() / 1000)
    return {
      issuedAtSeconds: currentUserSigLifetime?.issuedAtSeconds ?? null,
      expiresAtSeconds: currentUserSigLifetime?.expiresAtSeconds ?? null,
      remainingTtlSeconds: currentUserSigLifetime
        ? Math.max(0, currentUserSigLifetime.expiresAtSeconds - nowSeconds)
        : null
    }
  }

  const userSigRefreshLeadSeconds = (lifetime: TencentUserSigLifetime): number =>
    Math.min(
      TENCENT_USER_SIG_REFRESH_LEAD_SECONDS,
      Math.max(60, Math.floor(lifetime.ttlSeconds / 10))
    )

  const clearRefreshTimer = (): void => {
    if (refreshTimer !== null) clearTimeout(refreshTimer)
    refreshTimer = null
  }

  const clearUserSigFailureResetTimer = (): void => {
    if (userSigFailureResetTimer !== null) clearTimeout(userSigFailureResetTimer)
    userSigFailureResetTimer = null
  }

  const terminalKickMessage = (): string => {
    if (terminalKickType === repeatedUserSigFailureType) {
      return '登录凭证反复失效，请检查系统时间与账号配置'
    }
    if (terminalKickType === multipleAccountType || terminalKickType === multipleDeviceType) {
      return 'IM 账号已在其他客户端登录，本端已被踢下线，已停止自动重登'
    }
    if (terminalKickType === restApiKickType) {
      return 'IM 账号已被服务端下线，已停止自动重登'
    }
    return 'IM 账号已被踢下线，已停止自动重登'
  }

  const scheduleUserSigFailureReset = (): void => {
    clearUserSigFailureResetTimer()
    if (consecutiveUserSigFailures === 0 || disconnected) return
    userSigFailureResetTimer = setTimeout(() => {
      userSigFailureResetTimer = null
      consecutiveUserSigFailures = 0
      lastUserSigFailureAt = 0
    }, TENCENT_USER_SIG_FAILURE_WINDOW_MS)
  }

  const registerUserSigFailure = (source: string, type: string): boolean => {
    clearUserSigFailureResetTimer()
    const createdAt = Date.now()
    consecutiveUserSigFailures =
      lastUserSigFailureAt > 0 &&
      createdAt - lastUserSigFailureAt < TENCENT_USER_SIG_FAILURE_WINDOW_MS
        ? consecutiveUserSigFailures + 1
        : 1
    lastUserSigFailureAt = createdAt
    if (consecutiveUserSigFailures < TENCENT_USER_SIG_MAX_CONSECUTIVE_FAILURES) return true

    terminalKickType = repeatedUserSigFailureType
    userSigExpired = false
    clearRefreshTimer()
    const detail = {
      source,
      type,
      consecutiveFailures: consecutiveUserSigFailures,
      windowMs: TENCENT_USER_SIG_FAILURE_WINDOW_MS,
      ...userSigLogDetail()
    }
    input.onConnectionStateChanged?.('error', terminalKickMessage())
    emitRuntimeLog('user-sig:refresh:aborted', { detail })
    return false
  }

  function scheduleUserSigRefresh(lifetime: TencentUserSigLifetime | null): void {
    clearRefreshTimer()
    currentUserSigLifetime = lifetime
    if (!lifetime || disconnected) return

    const nowSeconds = Math.floor(Date.now() / 1000)
    const leadSeconds = userSigRefreshLeadSeconds(lifetime)
    // endpoint 若持续返回同一张临期票据，至少退避一分钟，避免零延迟刷新风暴。
    const delaySeconds = Math.max(60, lifetime.expiresAtSeconds - nowSeconds - leadSeconds)
    emitRuntimeLog('user-sig:refresh:scheduled', {
      detail: {
        ...userSigLogDetail(),
        leadSeconds,
        refreshAtSeconds: nowSeconds + delaySeconds
      }
    })
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void performLogin('ttl-threshold').catch(() => undefined)
    }, delaySeconds * 1000)
  }

  async function performLogin(reason: string): Promise<void> {
    if (terminalKickType) {
      emitRuntimeLog('login:skip-kicked-out', { detail: { type: terminalKickType } })
      throw new Error(terminalKickMessage())
    }
    if (loginInFlight) return loginInFlight

    const isRefresh = reason !== 'initial'
    const task = (async () => {
      if (isRefresh) {
        input.onConnectionStateChanged?.(
          'connecting',
          reason === 'user-sig-expired' || reason === 'send-retry'
            ? '登录凭证已过期，正在重新登录'
            : '正在刷新登录凭证'
        )
        emitRuntimeLog('user-sig:refresh:start', {
          detail: { reason, ...userSigLogDetail() }
        })
      }
      try {
        const lifetime = await loginTencentImClient(
          chat,
          TencentCloudChat,
          input.config,
          emitRuntimeLog
        )
        if (disconnected) return
        if (terminalKickType) throw new Error(terminalKickMessage())
        sdkReady = true
        loggedInUserId = input.config.desktopUserId
        userSigExpired = false
        scheduleUserSigRefresh(lifetime)
        scheduleUserSigFailureReset()
        if (isRefresh) {
          input.onConnectionStateChanged?.('connected', null)
          emitRuntimeLog('user-sig:refresh:success', {
            detail: { reason, ...userSigLogDetail() }
          })
        }
      } catch (error) {
        sdkReady = false
        loggedInUserId = null
        if (isRefresh) {
          const errorText = error instanceof Error ? error.message : String(error)
          input.onConnectionStateChanged?.('error', `登录凭证刷新失败：${errorText}`)
          emitRuntimeLog('user-sig:refresh:failed', {
            detail: { reason, error: errorText, ...userSigLogDetail() }
          })
        }
        throw error
      }
    })()
    loginInFlight = task
    try {
      await task
    } finally {
      if (loginInFlight === task) loginInFlight = null
    }
  }

  const onMessageReceived = (event: unknown): void => {
    const data = event && typeof event === 'object' ? (event as { data?: unknown }).data : null
    if (!Array.isArray(data)) return

    let textCount = 0
    let audioCount = 0
    let imageCount = 0
    let fileCount = 0
    let videoCount = 0

    for (const item of data) {
      if (!item || typeof item !== 'object') continue
      const message = item as Record<string, unknown>
      if (hasStudioRoute(message.cloudCustomData)) continue
      const fromUserId = typeof message.from === 'string' ? message.from : ''
      if (!fromUserId) continue
      const remoteMessageId = typeof message.ID === 'string' ? message.ID : null
      const toUserId = typeof message.to === 'string' ? message.to : null
      const createdAt = typeof message.time === 'number' ? message.time * 1000 : undefined
      const metadata = messageMetadata(message)
      const origin = metadata?.origin

      const activity = parseRemoteImActivityData(
        (message.payload as { data?: unknown } | undefined)?.data
      )
      if (activity) {
        input.onIncomingActivity?.({
          projectId: input.projectId,
          fromUserId,
          toUserId,
          ...activity
        })
        continue
      }

      // 逐条消息按元素拆解：附件（图片/文件/语音）与配文来自「同一条」消息，
      // 图片 + 配文合并成一次 AICLI 投递。
      const parts = extractTencentImMessageParts(message)

      if (parts.image) {
        imageCount++
        input.onIncomingImage?.({
          projectId: input.projectId,
          remoteMessageId,
          fromUserId,
          toUserId,
          imageUrl: parts.image.imageUrl,
          thumbnailUrl: parts.image.thumbnailUrl,
          width: parts.image.width,
          height: parts.image.height,
          sizeBytes: parts.image.sizeBytes,
          uuid: parts.image.uuid,
          fileName: parts.image.fileName,
          mimeType: parts.image.mimeType,
          caption: parts.caption,
          captionAbove: parts.captionAbove,
          ...(origin ? { origin } : {}),
          createdAt
        })
        continue
      }

      // 视频与文件走同一条投递链路：下载到缓存 → 把本地路径交给 AICLI。
      // 以前视频在这里既不匹配 image 也不匹配 file，四个回调一个都不触发，
      // 整条消息静默消失；带配文时更糟——只有文字进了 AICLI，视频没了，
      // 用户看到 AICLI 回应了他的话，以为视频收到了。
      const fileLike = parts.file ?? parts.video
      if (fileLike) {
        if (parts.file) fileCount++
        else videoCount++
        // 配文与文件合并成一次投递，与图片一致：拆成两条会让 AICLI
        // 把用户的一条消息当成两个独立任务。
        input.onIncomingFile?.({
          projectId: input.projectId,
          remoteMessageId,
          fromUserId,
          toUserId,
          fileUrl: fileLike.fileUrl,
          sizeBytes: fileLike.sizeBytes,
          uuid: fileLike.uuid,
          fileName: fileLike.fileName,
          mimeType: fileLike.mimeType,
          caption: parts.caption,
          captionAbove: parts.captionAbove,
          ...(origin ? { origin } : {}),
          ...(metadata?.artifact ? { artifact: metadata.artifact } : {}),
          createdAt
        })
        continue
      }

      if (parts.audio) {
        audioCount++
        input.onIncomingAudio?.({
          projectId: input.projectId,
          remoteMessageId,
          fromUserId,
          toUserId,
          audioUrl: parts.audio.audioUrl,
          durationSeconds: parts.audio.durationSeconds,
          sizeBytes: parts.audio.sizeBytes,
          uuid: parts.audio.uuid,
          ...(origin ? { origin } : {}),
          createdAt
        })
        continue
      }

      if (parts.caption) {
        textCount++
        input.onIncomingText({
          projectId: input.projectId,
          remoteMessageId,
          fromUserId,
          toUserId,
          text: parts.caption,
          ...(origin ? { origin } : {}),
          ...(metadata?.interaction ? { interaction: metadata.interaction } : {}),
          // 引用块必须跟着正文一起进 AICLI：只发正文的话，模型看不出在回哪一条，
          // 而且这个丢失是静默的——人在客户端看得见引用，会以为模型也看见了。
          ...(metadata?.quote ? { quote: metadata.quote } : {}),
          createdAt
        })
      }
    }

    emitRuntimeLog('message:received', {
      detail: {
        count: textCount,
        audioCount,
        imageCount,
        fileCount,
        videoCount
      }
    })
  }

  const eventName = TencentCloudChat.EVENT?.MESSAGE_RECEIVED ?? 'messageReceived'
  const sdkReadyEventName = TencentCloudChat.EVENT?.SDK_READY ?? 'sdkStateReady'
  const sdkNotReadyEventName = TencentCloudChat.EVENT?.SDK_NOT_READY ?? 'sdkStateNotReady'
  const friendListUpdatedEventName =
    TencentCloudChat.EVENT?.FRIEND_LIST_UPDATED ?? 'onFriendListUpdated'
  const onSdkReady = (): void => {
    sdkReady = true
    emitRuntimeLog('sdk:ready')
  }
  const onSdkNotReady = (): void => {
    sdkReady = false
    emitRuntimeLog('sdk:not-ready')
  }
  const kickedOutEventName = TencentCloudChat.EVENT?.KICKED_OUT ?? 'kickedOut'
  const onKickedOut = (event: { data?: { type?: string } } | undefined): void => {
    const type = event?.data?.type ?? 'unknown'
    if (terminalKickType === type) return
    if (type === userSigExpiredType && userSigExpired && loginInFlight) return
    const createdAt = Date.now()
    if (lastKickEvent?.type === type && createdAt - lastKickEvent.createdAt < 2_000) return
    lastKickEvent = { type, createdAt }
    sdkReady = false
    loggedInUserId = null
    if (type === userSigExpiredType) {
      if (!registerUserSigFailure('sdk-event', type)) return
      userSigExpired = true
      emitRuntimeLog('user-sig:expired', {
        detail: {
          type,
          multipleAccount: false,
          multipleDevice: false,
          ...userSigLogDetail()
        }
      })
      void performLogin('user-sig-expired').catch(() => undefined)
      return
    }

    terminalKickType = type
    clearRefreshTimer()
    clearUserSigFailureResetTimer()
    input.onConnectionStateChanged?.('error', terminalKickMessage())
    emitRuntimeLog('kicked-out', {
      detail: {
        type,
        multipleAccount: type === multipleAccountType,
        multipleDevice: type === multipleDeviceType,
        restApiKick: type === restApiKickType
      }
    })
  }
  const onFriendListUpdated = (event: unknown): void => {
    const userIds = extractTencentImFriendUserIds(event)
    emitRuntimeLog('friend-list:updated', {
      detail: { count: userIds.length }
    })
    // The event is a refresh signal, not necessarily a complete snapshot.
    // Notify even when its payload is empty so the host can call
    // getFriendList() and persist an authoritative empty list.
    input.onFriendListUpdated?.(userIds)
  }
  chat.on?.(eventName, onMessageReceived)
  chat.on?.(sdkReadyEventName, onSdkReady)
  chat.on?.(sdkNotReadyEventName, onSdkNotReady)
  chat.on?.(kickedOutEventName, onKickedOut)
  chat.on?.(friendListUpdatedEventName, onFriendListUpdated)
  await performLogin('initial')

  async function ensureLoggedIn(): Promise<void> {
    if (terminalKickType) {
      emitRuntimeLog('login:skip-kicked-out', { detail: { type: terminalKickType } })
      throw new Error(terminalKickMessage())
    }
    const nowSeconds = Math.floor(Date.now() / 1000)
    const nearingExpiry = currentUserSigLifetime
      ? currentUserSigLifetime.expiresAtSeconds - nowSeconds <=
        userSigRefreshLeadSeconds(currentUserSigLifetime)
      : false
    if (
      loggedInUserId === input.config.desktopUserId &&
      sdkReady &&
      !userSigExpired &&
      !nearingExpiry
    ) {
      return
    }
    const reason = userSigExpired
      ? 'user-sig-expired'
      : nearingExpiry
        ? 'ttl-threshold'
        : 'sdk-not-ready'
    emitRuntimeLog('login:refresh-required', {
      detail: { reason, sdkReady, loggedInUserId, ...userSigLogDetail() }
    })
    await performLogin(reason)
  }

  async function sendMessageWithUserSigRetry(options: {
    eventPrefix: string
    peerUserId: string
    messageId?: number | null
    createMessage: () => unknown
    onlineUserOnly?: boolean
    toolFrame?: true
    isCurrent?: () => boolean | Promise<boolean>
  }): Promise<unknown> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await ensureLoggedIn()
      if (options.isCurrent && !await options.isCurrent()) throw new Error('Remote IM tool authority changed')
      const message = options.createMessage()
      emitRuntimeLog(`${options.eventPrefix}:created`, {
        peerUserId: options.peerUserId,
        messageId: options.messageId,
        detail: { ...summarizeTencentImMessage(message), attempt }
      })
      try {
        // Tool parts remain in roaming history without changing server unread
        // counts or last-message previews once per fragment. Ordinary replies
        // and approvals retain their original one-argument SDK send contract.
        const result = options.toolFrame
          ? await chat.sendMessage(message, { messageControlInfo: {
            excludedFromUnreadCount: true, excludedFromLastMessage: true
          } })
          : options.onlineUserOnly
            ? await chat.sendMessage(message, { onlineUserOnly: true })
            : await chat.sendMessage(message)
        const failure = getTencentImApiFailure('send', result)
        if (failure) {
          const error = new Error(failure) as Error & { code?: number }
          const code = getTencentImErrorCode(result)
          if (code !== null) error.code = code
          throw error
        }
        return result
      } catch (error) {
        if (isTencentUserSigExpiredFailure(error)) {
          const errorText = error instanceof Error ? error.message : String(error)
          const errorType = String(getTencentImErrorCode(error) ?? 'unknown')
          if (!registerUserSigFailure('send', errorType)) {
            throw new Error(terminalKickMessage())
          }
          if (attempt === 1) {
            sdkReady = false
            loggedInUserId = null
            userSigExpired = true
            emitRuntimeLog('user-sig:expired-during-send', {
              peerUserId: options.peerUserId,
              messageId: options.messageId,
              detail: { error: errorText, ...userSigLogDetail() }
            })
            await performLogin('send-retry')
            continue
          }
          emitRuntimeLog('user-sig:send-retry-exhausted', {
            peerUserId: options.peerUserId,
            messageId: options.messageId,
            detail: { error: errorText, ...userSigLogDetail() }
          })
        }
        throw error
      }
    }
    throw new Error('IM 发送重试次数已耗尽')
  }

  return {
    async disconnect() {
      emitRuntimeLog('disconnect:start')
      disconnected = true
      clearRefreshTimer()
      clearUserSigFailureResetTimer()
      chat.off?.(eventName, onMessageReceived)
      chat.off?.(sdkReadyEventName, onSdkReady)
      chat.off?.(sdkNotReadyEventName, onSdkNotReady)
      chat.off?.(kickedOutEventName, onKickedOut)
      chat.off?.(friendListUpdatedEventName, onFriendListUpdated)
      sdkReady = false
      loggedInUserId = null
      terminalKickType = null
      userSigExpired = false
      currentUserSigLifetime = null
      consecutiveUserSigFailures = 0
      lastUserSigFailureAt = 0
      await chat.logout?.()
      await chat.destroy?.()
      emitRuntimeLog('disconnect:complete')
    },
    async listFriendUserIds() {
      await ensureLoggedIn()
      if (typeof chat.getFriendList !== 'function') {
        emitRuntimeLog('friend-list:unsupported')
        // An unavailable API is not an authoritative empty snapshot. Reject so
        // the account keeps its last known allow-list instead of revoking every
        // contact because this SDK build cannot enumerate friends.
        throw new Error('Tencent IM friend-list API is unavailable')
      }
      emitRuntimeLog('friend-list:start')
      try {
        const result = await chat.getFriendList()
        const failure = getTencentImApiFailure('friend-list', result)
        if (failure) throw new Error(failure)
        const userIds = parseTencentImFriendUserIdsSnapshot(result)
        if (userIds === null) {
          throw new Error('Tencent IM returned a malformed friend-list snapshot')
        }
        emitRuntimeLog('friend-list:resolved', {
          detail: {
            count: userIds.length
          }
        })
        return userIds
      } catch (err) {
        emitRuntimeLog('friend-list:failed', {
          detail: { error: err instanceof Error ? err.message : String(err) }
        })
        throw err
      }
    },
    async listRoamedTextMessages(options = {}) {
      await ensureLoggedIn()
      if (typeof chat.getConversationList !== 'function' || typeof chat.getMessageList !== 'function') {
        emitRuntimeLog('roam:unsupported')
        return []
      }
      const perConversationCount = options.perConversationCount ?? 15
      emitRuntimeLog('roam:start')
      const roamed: TencentImRoamedTextMessage[] = []
      try {
        const conversationsResult = await chat.getConversationList()
        const conversationList =
          (conversationsResult as { data?: { conversationList?: unknown } })?.data
            ?.conversationList ?? []
        const c2cType = TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C'
        for (const item of Array.isArray(conversationList) ? conversationList : []) {
          if (!item || typeof item !== 'object') continue
          const conversation = item as { conversationID?: unknown; type?: unknown }
          if (conversation.type !== c2cType) continue
          const conversationID =
            typeof conversation.conversationID === 'string' ? conversation.conversationID : ''
          if (!conversationID) continue
          try {
            const listResult = await chat.getMessageList({
              conversationID,
              count: perConversationCount
            })
            const messageList =
              (listResult as { data?: { messageList?: unknown } })?.data?.messageList ?? []
            roamed.push(...extractTencentImRoamedTextMessages(messageList))
          } catch (err) {
            // 单个会话拉取失败不阻断其他会话的补拉。
            emitRuntimeLog('roam:conversation-failed', {
              detail: {
                conversationID,
                error: err instanceof Error ? err.message : String(err)
              }
            })
          }
        }
        emitRuntimeLog('roam:resolved', { detail: { count: roamed.length } })
        return roamed
      } catch (err) {
        emitRuntimeLog('roam:failed', {
          detail: { error: err instanceof Error ? err.message : String(err) }
        })
        return roamed
      }
    },
    async sendText(toUserId: string, text: string, options: TencentImSendTextOptions = {}) {
      emitRuntimeLog('send:start', {
        peerUserId: toUserId,
        messageId: options.messageId,
        detail: {
          sdkReady,
          loginUser: getTencentImLoginUser(chat),
          isReady: typeof chat.isReady === 'function' ? Boolean(chat.isReady()) : null
        }
      })
      try {
        const result = await sendMessageWithUserSigRetry({
          eventPrefix: 'send',
          peerUserId: toUserId,
          messageId: options.messageId,
          createMessage: () =>
            chat.createTextMessage({
              to: toUserId,
              conversationType: TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C',
              payload: { text },
              cloudCustomData: createRemoteImCloudCustomData(
                options.origin ?? 'machine',
                options.interaction, undefined, undefined, options.conversation
              )
            })
        })
        emitRuntimeLog('send:resolved', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: summarizeTencentImApiResult(result)
        })
        return { remoteMessageId: getSentRemoteMessageId(result) }
      } catch (err) {
        emitRuntimeLog('send:rejected', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: { error: err instanceof Error ? err.message : String(err) }
        })
        throw err
      }
    },
    async sendToolFrame(toUserId, frame, options) {
      if (!isRemoteImToolFrame(frame)) throw new Error('Invalid Remote IM tool frame')
      const result = await sendMessageWithUserSigRetry({
        eventPrefix: 'send:tool', peerUserId: toUserId, isCurrent: options.isCurrent, toolFrame: true,
        // No onlineUserOnly: tools are durable conversation items, unlike typing/activity.
        createMessage: () => chat.createCustomMessage({
          to: toUserId,
          conversationType: TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C',
          payload: { data: frame, description: '', extension: '' },
          cloudCustomData: createRemoteImCloudCustomData('machine')
        })
      })
      return { remoteMessageId: getSentRemoteMessageId(result) }
    },
    async sendActivity(toUserId: string, signal: RemoteImActivitySignal) {
      emitRuntimeLog('send:activity:start', {
        peerUserId: toUserId,
        detail: { kind: signal.kind, active: signal.active }
      })
      const result = await sendMessageWithUserSigRetry({
        eventPrefix: 'send:activity',
        peerUserId: toUserId,
        onlineUserOnly: true,
        createMessage: () =>
          chat.createCustomMessage({
            to: toUserId,
            conversationType: TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C',
            payload: {
              data: createRemoteImActivityData(signal),
              description: '',
              extension: ''
            }
          })
      })
      return { remoteMessageId: getSentRemoteMessageId(result) }
    },
    async sendImage(toUserId: string, file: File, options: TencentImSendImageOptions = {}) {
      emitRuntimeLog('send:image:start', {
        peerUserId: toUserId,
        messageId: options.messageId,
        detail: {
          sdkReady,
          loginUser: getTencentImLoginUser(chat),
          isReady: typeof chat.isReady === 'function' ? Boolean(chat.isReady()) : null,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type
        }
      })
      try {
        const result = await sendMessageWithUserSigRetry({
          eventPrefix: 'send:image',
          peerUserId: toUserId,
          messageId: options.messageId,
          createMessage: () =>
            chat.createImageMessage({
              to: toUserId,
              conversationType: TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C',
              payload: { file },
              cloudCustomData: createRemoteImCloudCustomData(options.origin ?? 'machine', undefined, undefined, {
                kind: 'image', name: file.name, size: file.size
              })
            })
        })
        emitRuntimeLog('send:image:resolved', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: summarizeTencentImApiResult(result)
        })
        return { remoteMessageId: getSentRemoteMessageId(result) }
      } catch (err) {
        emitRuntimeLog('send:image:rejected', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: { error: err instanceof Error ? err.message : String(err) }
        })
        throw err
      }
    },
    async sendFile(toUserId: string, file: File, options: TencentImSendFileOptions = {}) {
      emitRuntimeLog('send:file:start', {
        peerUserId: toUserId,
        messageId: options.messageId,
        detail: {
          sdkReady,
          loginUser: getTencentImLoginUser(chat),
          isReady: typeof chat.isReady === 'function' ? Boolean(chat.isReady()) : null,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type
        }
      })
      try {
        const result = await sendMessageWithUserSigRetry({
          eventPrefix: 'send:file',
          peerUserId: toUserId,
          messageId: options.messageId,
          createMessage: () =>
            chat.createFileMessage({
              to: toUserId,
              conversationType: TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C',
              payload: { file },
              cloudCustomData: createRemoteImCloudCustomData(
                options.origin ?? 'machine',
                undefined,
                options.artifact,
                { kind: 'file', name: file.name, size: file.size }
              )
            })
        })
        emitRuntimeLog('send:file:resolved', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: summarizeTencentImApiResult(result)
        })
        return { remoteMessageId: getSentRemoteMessageId(result) }
      } catch (err) {
        emitRuntimeLog('send:file:rejected', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: { error: err instanceof Error ? err.message : String(err) }
        })
        throw err
      }
    },
    async sendVideo(toUserId: string, file: File, options: TencentImSendVideoOptions = {}) {
      // 时长只影响对端气泡上显示的秒数；探测失败就交给 SDK 落到 0，别因此拦下发送。
      const durationSeconds = await probeVideoDurationSeconds(file)
      emitRuntimeLog('send:video:start', {
        peerUserId: toUserId,
        messageId: options.messageId,
        detail: {
          sdkReady,
          loginUser: getTencentImLoginUser(chat),
          isReady: typeof chat.isReady === 'function' ? Boolean(chat.isReady()) : null,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type,
          durationSeconds
        }
      })
      try {
        const result = await sendMessageWithUserSigRetry({
          eventPrefix: 'send:video',
          peerUserId: toUserId,
          messageId: options.messageId,
          createMessage: () =>
            chat.createVideoMessage({
              to: toUserId,
              conversationType: TencentCloudChat.TYPES?.CONV_C2C ?? 'C2C',
              payload: { file: withProbedVideoDuration(file, durationSeconds) },
              cloudCustomData: createRemoteImCloudCustomData(options.origin ?? 'machine')
            })
        })
        emitRuntimeLog('send:video:resolved', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: summarizeTencentImApiResult(result)
        })
        return { remoteMessageId: getSentRemoteMessageId(result) }
      } catch (err) {
        emitRuntimeLog('send:video:rejected', {
          peerUserId: toUserId,
          messageId: options.messageId,
          detail: { error: err instanceof Error ? err.message : String(err) }
        })
        throw err
      }
    }
  }
}
