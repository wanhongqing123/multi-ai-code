import { describe, expect, it } from 'vitest'
import type { AicliJsonValue, AicliToolEvent } from '../../../electron/aicli/toolEvents.js'
import { encodeTaskToolFrames } from '../../../electron/remote-im/fileChangeFrames.js'
import { isRemoteImToolFrame } from '../../../electron/remote-im/toolForwarding.js'

const patch = '--- a/file\n+++ b/file\n@@ -10,2 +10,3 @@\n keep\n-old\n+new\n+++literal\n'
const changes: AicliJsonValue[] = [
  { path: '/repo/App/Login.swift', kind: { type: 'add' }, diff: '+plain\n中文\n' },
  { path: 'src/main.rs', kind: { type: 'update', move_path: null }, diff: patch },
  { path: 'old.txt', kind: { type: 'delete' }, diff: '-source' },
  { path: 'before.ts', kind: { type: 'update', movePath: '/repo/after.ts' },
    diff: patch + '\n\nMoved to: /repo/after.ts' }
]
function event(rows: AicliJsonValue[] = changes, status = 'completed'):
  Extract<AicliToolEvent, { item: unknown }> {
  return {
    kind: 'tool_completed', sessionId: 's', threadId: 't', provider: 'codex', protocolVersion: 1,
    turnId: 'turn', itemId: 'patch', messageId: 'm', replyId: 'reply', taskId: 'task',
    toolType: 'fileChange', sequence: 3, truncated: false, originalBytes: 1000,
    item: { id: 'patch', type: 'fileChange', changes: rows, status, cwd: '/private', arguments: 'private' }
  }
}

// Reassemble the same independent TIM transfers a remote client sees.
function decode(frames: string[]) {
  const parts = new Map<string, Buffer[]>()
  for (const raw of frames) {
    expect(isRemoteImToolFrame(raw)).toBe(true)
    const f = JSON.parse(raw)
    if (!parts.has(f.transferId)) parts.set(f.transferId, [])
    parts.get(f.transferId)![f.partIndex] = Buffer.from(f.data, 'base64')
  }
  return [...parts.values()].map(bytes => JSON.parse(Buffer.concat(bytes).toString('utf8')))
}

describe('TUI file changes over the bound IM tool route', () => {
  it('sends separate terminal FC1 cards with stable identities and no parent tool row', () => {
    const original = event()
    const sequence = { fileSeq: 4 }
    const send = () => decode(encodeTaskToolFrames(original, '/repo', sequence))
    const cards = send()
    expect(cards.map(c => c.item.file)).toEqual([
      { action: 'add', path: 'App/Login.swift', additions: 2, deletions: 0 },
      { action: 'update', path: 'src/main.rs', additions: 2, deletions: 1 },
      { action: 'delete', path: 'old.txt', additions: 0, deletions: 1 },
      { action: 'rename', path: 'after.ts', oldPath: 'before.ts', additions: 2, deletions: 1 }
    ])
    expect(cards.map(c => c.item.content)).toEqual(['+plain\n中文\n', patch, '-source', patch])
    expect(cards.map(c => c.conversation.seq)).toEqual([5, 6, 7, 8])
    expect(new Set(cards.map(c => c.itemId)).size).toBe(4)
    expect(send().map(c => c.itemId)).toEqual(cards.map(c => c.itemId))
    for (const c of cards) {
      expect(c.itemId).toMatch(/^[0-9a-f]{64}$/)
      expect(c).toMatchObject({ taskId: 'task', replyId: 'reply', item: { id: c.itemId, truncated: false },
        conversation: { id: c.itemId, sessionId: 's', turnId: 'turn', kind: 'tool', state: 'completed' } })
      expect(JSON.stringify(c)).not.toMatch(/private|\/repo|changes"/)
    }
    expect(encodeTaskToolFrames({ ...original, kind: 'tool_started' }, '/repo', sequence)).toEqual([])
    expect(encodeTaskToolFrames({ ...original, kind: 'tool_output_delta', delta: 'detail',
      outputKind: 'output' }, '/repo', sequence)).toEqual([])
  })

  it('handles Windows TUI moves and removes only the generated destination trailer', () => {
    const move = 'D:\\App\\src\\new.ts'
    const input = event([{ path: 'D:\\App\\src\\old.ts', kind: { type: 'update', move_path: move },
      diff: patch + '\n\nMoved to: ' + move }])
    const [card] = decode(encodeTaskToolFrames(input, 'D:\\App', {}))
    expect(card.item).toMatchObject({ content: patch, file: {
      action: 'rename', oldPath: 'src/old.ts', path: 'src/new.ts'
    } })
    expect(JSON.stringify(card)).not.toContain('D:')
  })

  it.each([['failed', 'error'], ['declined', 'declined'], ['interrupted', 'canceled'], ['other', 'unknown']])(
    'keeps %s distinct from a successful change', (status, expected) => {
      const [card] = decode(encodeTaskToolFrames(event([changes[0]], status), '/repo', {}))
      expect(card.conversation.state).toBe(expected)
      expect(card.item.status).toBe(expected)
    }
  )

  it('does not publish out-of-project or malformed file records, even within a valid batch', () => {
    const bad = ['/repo2/secret', '../secret', 'a/../secret', 'a//secret', 'D:/secret', 'a\nsecret']
    const inputs = [...bad.map(path => ({ path, kind: { type: 'add' }, diff: 'secret' })),
      { path: 'a', kind: { type: 'update', move_path: '/elsewhere' }, diff: 'secret' },
      { path: 'b', kind: { type: 'unknown' }, diff: 'secret' }]
    const cards = decode(encodeTaskToolFrames(event([...inputs, changes[1]]), '/repo', {}))
    expect(cards).toHaveLength(1)
    expect(JSON.stringify(cards)).not.toMatch(/secret|elsewhere/)
    const [fallback] = decode(encodeTaskToolFrames(event(inputs), '/repo', {}))
    expect(fallback.item.file).toBeUndefined()
    expect(JSON.stringify(fallback)).not.toMatch(/secret|elsewhere/)
  })

  it('retains empty files and large Unicode content, and does not fabricate missing native snapshots', () => {
    const content = '你好 🌍\n'.repeat(12000)
    const frames = encodeTaskToolFrames(event([
      { path: 'empty', kind: { type: 'add' }, diff: '' },
      { path: 'data.txt', kind: { type: 'delete' }, diff: content }
    ]), '/repo', {})
    expect(frames.length).toBeGreaterThan(2)
    const [first, second] = decode(frames)
    expect(first.item).toMatchObject({ content: '', file: { additions: 0, deletions: 0 } })
    expect(second.item.content).toBe(content)
    expect(second.item.file.deletions).toBe(12000)
    const missing = { ...event(), truncated: true,
      item: { id: 'patch', type: 'fileChange' as const, status: 'completed' } }
    const [fallback] = decode(encodeTaskToolFrames(missing, '/repo', {}))
    expect(fallback.truncated).toBe(true)
    expect(fallback.item.file).toBeUndefined()
    expect(fallback.item.content).toBeUndefined()
  })

  it('never promotes an ordinary tool or a filename into a file card', () => {
    const original = event()
    const input = { ...original, toolType: 'dynamicToolCall' as const,
      item: { id: 'patch', type: 'dynamicToolCall' as const, tool: 'send_file',
        arguments: { path: 'App/Login.swift', name: 'remote-im-diff-example.html' }, status: 'completed' } }
    const [card] = decode(encodeTaskToolFrames(input, '/repo', {}))
    expect(card.item).toEqual(input.item)
    expect(card.item.file).toBeUndefined()
    expect(card.itemId).toBe('patch')
  })
})
