import type { StudioDetailKey, StudioFileDetail } from '../conversation/MaiConversationWire'

// Commands and published file snapshots share the owner's detail address.
// The response body remains specific to the originally published tool.
export type CommandTarget = StudioDetailKey
export type CommandDetail = { command: string; output: string; truncated: boolean }
export type ToolDetail = CommandDetail | StudioFileDetail
const key = (t: CommandTarget) => JSON.stringify([t.device, t.grant, t.session, t.turn, t.item])

// Budget escaped UTF-8 bytes, without slicing a code point or a JSON escape.
function clip(text: string, budget: number): string {
  let used = 0, end = 0
  for (const ch of text) {
    used += Buffer.byteLength(JSON.stringify(ch)) - 2
    if (used > budget) break
    end += ch.length
  }
  return text.slice(0, end)
}

export class CommandDetails {
  private readonly entries = new Map<string, CommandDetail>()
  remember(target: CommandTarget, command: string, output: string) {
    if (!command || typeof command !== 'string' || typeof output !== 'string') return
    const header = clip(command, 12000)
    const text = clip(output, 30000 - Buffer.byteLength(JSON.stringify(header)))
    this.entries.set(key(target), { command: header, output: text, truncated: header !== command || text !== output })
    if (this.entries.size > 128) this.entries.delete(this.entries.keys().next().value!)
  }
  read(target: CommandTarget) { return this.entries.get(key(target)) }
  clear() { this.entries.clear() }
}

// The same detail-reply envelope carries both commands and edit snapshots.
// Reserve room for JSON escaping, routing fields and the truncation flag.
export function fileDetail(text: string, truncated = false): ToolDetail {
  const content = clip(text, 29900)
  return { content, truncated: truncated || content.length !== text.length }
}
