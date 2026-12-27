import { snapshot, textPart, toolPart } from '../conversation/steps'
import { createHash } from 'node:crypto'
import { encode, frame, phone, type Packet } from './protocol'

// The phone groups parts by session, input and item. Hash the native ID so
// opaque or long provider IDs never escape into the v1 address alphabet.
export function publicItemId(input: Packet, nativeId?: string) {
  const key = JSON.stringify([input.to.device, input.to.session, input.id, nativeId])
  const hash = createHash('sha256').update(key).digest('hex')
  return nativeId === undefined ? 'final-' + hash : hash
}

// Generate a complete batch or nothing. The v1 phone assembler accepts
// at most 256 parts and treats missing part counters as a single message.
export function commentaryFrames(input: Packet, itemId: string, seq: number, text: string): Packet[] {
  if (text.includes('\0') || !text.trim()) return []
  const packet = (body: string, index?: number, count?: number) => {
    const step = snapshot(input.to.session, input.id, textPart(itemId, body), seq)
    const fragment = index ? {index, count} : undefined
    return frame(input.to, phone, 'progress', JSON.stringify({...step, fragment}), input.id)
  }
  const max = 256
  if (Buffer.byteLength(text) > max * 8000) return []
  const single = packet(text)
  try {
    encode(single)
    return [single]
  } catch {
    // Reserve three digits for each counter. Both the inner JSON and the
    // escaped outer frame have byte limits. Never split a Unicode scalar.
    const empty = packet('', max, max)
    const inner = 8000 - Buffer.byteLength(empty.text)
    const outer = 10000 - Buffer.byteLength(encode(empty))
    const chunks: string[] = []
    let start = 0, end = 0, bodyBytes = 0, wireBytes = 0
    for (const char of text) {
      const escaped = JSON.stringify(char).slice(1, -1)
      const body = Buffer.byteLength(escaped)
      const wire = Buffer.byteLength(JSON.stringify(escaped)) - 2
      if (bodyBytes + body > inner || wireBytes + wire > outer) {
        chunks.push(text.slice(start, end))
        if (chunks.length >= max) return []
        start = end
        bodyBytes = wireBytes = 0
      }
      end += char.length
      bodyBytes += body
      wireBytes += wire
    }
    chunks.push(text.slice(start))
    return chunks.map((chunk, i) => packet(chunk, i + 1, chunks.length))
  }
}

// Completed tool summaries share the same order and durable queue as text.
// Only native types are exported. Names, arguments and command lines stay local.
export function toolFrame(input: Packet, nativeId: string, seq: number, item: Record<string, unknown>) {
  const type = String(item.type)
  if (!['commandExecution','fileChange','dynamicToolCall','mcpToolCall','webSearch'].includes(type)) return
  const part = toolPart(publicItemId(input, nativeId), type, item)
  if (part.kind !== 'tool' || part.state === 'pending' || part.state === 'running') return
  const body = snapshot(input.to.session, input.id, part, seq)
  return frame(input.to, phone, 'progress', JSON.stringify(body), input.id)
}
