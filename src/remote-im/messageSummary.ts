import type { RemoteImMessage } from '../../electron/remote-im/types.js'

// 界面与 imcli 共享的纯格式化逻辑。输入是账号级记录，不依赖 DOM 或 Electron 运行时。
// 顶部统计（总条数/会话数/时间范围），按会话分组（最近活跃在前），组内按时间升序。
// 消息正文本身多为 Markdown（AICLI 输出），原样嵌入、由渲染层统一渲染。

export interface RemoteImMessageSummaryOptions {
  ownerUserId?: string | null
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatSummaryTime(timestamp: number): string {
  const date = new Date(timestamp)
  return `${formatSummaryDay(timestamp)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function formatSummaryDay(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function formatSummaryClock(timestamp: number): string {
  const date = new Date(timestamp)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

// 会话对端：入站看发送者、出站看接收者；internal/system 归到有名字的一方，否则「系统」。
export function summaryPeer(
  message: Pick<RemoteImMessage, 'direction' | 'fromUserId' | 'toUserId'>
): string {
  if (message.direction === 'incoming') return message.fromUserId?.trim() || '未知会话'
  if (message.direction === 'outgoing') return message.toUserId?.trim() || '未知会话'
  return message.fromUserId?.trim() || message.toUserId?.trim() || '系统'
}

export function summarySenderLabel(message: RemoteImMessage, ownerUserId?: string | null): string {
  if (message.direction === 'incoming') return message.fromUserId?.trim() || '对方'
  if (message.direction === 'outgoing') return message.fromUserId?.trim() || ownerUserId?.trim() || '我'
  return message.role === 'aicli' ? 'AICLI' : '系统'
}

function summarySenderKey(message: RemoteImMessage, ownerUserId?: string | null): string {
  if (message.direction === 'internal') return `internal:${message.role}`
  const userId = message.fromUserId?.trim()
    || (message.direction === 'outgoing' ? ownerUserId?.trim() : '')
  return userId ? `user:${userId}` : `unknown:${message.direction}`
}

export function remoteImSummarySenders(messages: RemoteImMessage[], ownerUserId?: string | null): {
  key: string
  label: string
}[] {
  const senders = new Map<string, string>()
  for (const message of messages) {
    if (message.role === 'system') continue
    senders.set(summarySenderKey(message, ownerUserId), summarySenderLabel(message, ownerUserId))
  }
  return [...senders].map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

export function filterRemoteImSummaryMessages(
  messages: RemoteImMessage[], senderKey: string, ownerUserId?: string | null
): RemoteImMessage[] {
  return messages.filter(message => message.role !== 'system'
    && (!senderKey || summarySenderKey(message, ownerUserId) === senderKey))
}

export interface RemoteImSummaryAttachmentParts {
  icon: '📷' | '📄'
  kindLabel: '图片' | '文件'
  fileName: string | null
}

export function summaryAttachmentParts(message: RemoteImMessage): RemoteImSummaryAttachmentParts | null {
  if (message.kind === 'image') {
    return { icon: '📷', kindLabel: '图片', fileName: message.attachment?.fileName ?? null }
  }
  if (message.kind === 'file') {
    return { icon: '📄', kindLabel: '文件', fileName: message.attachment?.fileName ?? null }
  }
  return null
}

/**
 * Image/file messages persist a generated first line such as
 * `[图片消息] shot.png`. The attachment card already presents that metadata,
 * so the summary body should contain only a real caption that followed it.
 */
export function summaryMessageContent(message: RemoteImMessage): string {
  const content = message.content.trim()
  if (!content || (message.kind !== 'image' && message.kind !== 'file')) return content

  const lines = content.split(/\r?\n/)
  const placeholder = message.kind === 'image' ? /^\[图片消息\](?:\s.*)?$/ : /^\[文件消息\](?:\s.*)?$/
  if (!placeholder.test(lines[0]?.trim() ?? '')) return content
  return lines.slice(1).join('\n').trim()
}

function attachmentLine(message: RemoteImMessage): string | null {
  const parts = summaryAttachmentParts(message)
  if (!parts) return null
  const fileName = parts.fileName
    ?.replace(/[\r\n\u0000-\u001f]+/g, ' ')
    .replace(/`/g, "'")
    .trim()
  return `${parts.icon} ${parts.kindLabel}${fileName ? `：\`${fileName}\`` : ''}`
}

function imageMarkdownLine(message: RemoteImMessage): string | null {
  const attachment = message.attachment?.type === 'image' ? message.attachment : null
  if (message.kind !== 'image' || !attachment) return null
  const localPath = attachment.localPath?.trim()
  const remoteSource = attachment.thumbnailUrl?.trim() || attachment.remoteUrl?.trim()
  const source =
    localPath && !/[\r\n]/.test(localPath)
      ? localPath
      : remoteSource && /^https?:\/\//i.test(remoteSource) && !/[\r\n]/.test(remoteSource)
        ? remoteSource
        : null
  if (!source) return null
  const alt = (attachment.fileName ?? '图片消息')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
  const destination = source.replace(/</g, '%3C').replace(/>/g, '%3E')
  return `![${alt}](<${destination}>)`
}

export interface RemoteImSummaryGroup {
  peer: string
  messages: RemoteImMessage[]
}

export interface RemoteImMessageSummaryData {
  total: number
  sessionCount: number
  firstAt: number
  lastAt: number
  groups: RemoteImSummaryGroup[]
}

// 汇总的共享结构：按会话分组（最近活跃在前）、组内按时间升序。
// Markdown 生成与弹窗的结构化展示共用同一份分组逻辑。
// 系统回执（role='system'，如「已发送给当前 AICLI，开始处理。」）是流程噪音，
// 对回顾对话与找回记忆都没有信息量，直接过滤。
export function summarizeRemoteImMessages(messages: RemoteImMessage[]): RemoteImMessageSummaryData | null {
  const meaningful = messages.filter((message) => message.role !== 'system')
  if (!meaningful.length) return null
  const sorted = [...meaningful].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
  const groups = new Map<string, RemoteImMessage[]>()
  for (const message of sorted) {
    const peer = summaryPeer(message)
    const bucket = groups.get(peer)
    if (bucket) bucket.push(message)
    else groups.set(peer, [message])
  }
  const orderedGroups = [...groups.entries()]
    .sort((a, b) => b[1][b[1].length - 1].createdAt - a[1][a[1].length - 1].createdAt)
    .map(([peer, peerMessages]) => ({ peer, messages: peerMessages }))
  return {
    total: sorted.length,
    sessionCount: orderedGroups.length,
    firstAt: sorted[0].createdAt,
    lastAt: sorted[sorted.length - 1].createdAt,
    groups: orderedGroups
  }
}

// Both the in-memory formatter and the SQLite export use the same Markdown
// fragments. Each fragment owns its final newline, including across batches.
export function summaryHeader(summary: Omit<RemoteImMessageSummaryData, 'groups'>): string {
  return '# 消息记录汇总\n\n' +
    `> 📊 **共 ${summary.total} 条消息 · ${summary.sessionCount} 个会话** · 时间范围：` +
    `${formatSummaryTime(summary.firstAt)} ~ ${formatSummaryTime(summary.lastAt)}\n`
}

export function summaryGroupHeader(peer: string, count: number): string {
  return `\n---\n\n## 💬 ${peer} · ${count} 条\n`
}

export function summaryEntry(
  message: RemoteImMessage, lastDay: string, ownerUserId?: string | null
): string {
  const day = formatSummaryDay(message.createdAt)
  const failed = message.status === 'failed' ? ' ⚠️ 发送失败' : ''
  const sender = summarySenderLabel(message, ownerUserId)
  const lines = [
    day !== lastDay ? `### 📅 ${day}` : null,
    `**${sender}** · \`${formatSummaryTime(message.createdAt)}\`${failed}`,
    attachmentLine(message),
    imageMarkdownLine(message),
    summaryMessageContent(message)
  ]
  return '\n' + lines.filter(Boolean).join('\n\n') + '\n'
}

export function buildRemoteImMessageSummaryMarkdown(
  messages: RemoteImMessage[],
  options: RemoteImMessageSummaryOptions = {}
): string {
  const summary = summarizeRemoteImMessages(messages)
  if (!summary) return '# 消息记录汇总\n\n_暂无消息记录。_\n'
  const blocks = [summaryHeader(summary)]
  for (const { peer, messages: rows } of summary.groups) {
    blocks.push(summaryGroupHeader(peer, rows.length))
    let lastDay = ''
    for (const row of rows) {
      blocks.push(summaryEntry(row, lastDay, options.ownerUserId))
      lastDay = formatSummaryDay(row.createdAt)
    }
  }
  return blocks.join('')
}
