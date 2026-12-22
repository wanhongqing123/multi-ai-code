import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { buildRemoteImMessageSummaryMarkdown } from '../../src/remote-im/messageSummary.js'
import { getRemoteImPeerRelation } from './rolePermissions.js'
import type { RemoteImConfig, RemoteImMessage } from './types.js'

// The file backs the local attachment card. Concurrent exports must never overwrite
// an earlier snapshot, even when the dialog and CLI run in the same second.
export async function saveRemoteImSummaryMarkdown(rootDir: string, projectId: string, markdown: string) {
  const dir = join(rootDir, 'remote-im-summaries')
  await fs.mkdir(dir, { recursive: true })
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const project = projectId.replace(/[^\w-]/g, '_')
  const path = join(dir, `messages-summary-${project}-${date}-${time}-${randomUUID()}.md`)
  await fs.writeFile(path, markdown, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  return path
}

// Run inside the host's account-bound operation. Only the destination is selected
// by the caller; the host supplies the same unfiltered snapshot as the dialog.
export async function sendRemoteImTimeCapsule(input: {
  rootDir: string
  projectId: string
  toUserId: string
  config: RemoteImConfig
  listMessagesForSummary: (projectId: string) => RemoteImMessage[]
  sendFile: (projectId: string, path: string, toUserId: string) =>
    Promise<{ ok: boolean; error?: string; toUserId?: string }>
}) {
  const { projectId, config } = input
  const peer = input.toUserId.trim()
  if (!peer || peer === config.desktopUserId || !getRemoteImPeerRelation(config, peer)) {
    return { ok: false, error: '请选择已添加的 IM 好友' }
  }
  const messages = input.listMessagesForSummary(projectId)
  if (!messages.some(message => message.role !== 'system')) {
    return { ok: false, error: '暂无可发送的时光胶囊消息记录' }
  }
  const markdown = buildRemoteImMessageSummaryMarkdown(messages, { ownerUserId: config.desktopUserId })
  const path = await saveRemoteImSummaryMarkdown(input.rootDir, projectId, markdown)
  return input.sendFile(projectId, path, peer)
}
