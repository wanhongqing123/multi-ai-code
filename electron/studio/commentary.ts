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
  const event = { state: 'commentary', itemId, seq }
  const packet = (body: string, part?: number, parts?: number) =>
    frame(input.to, phone, 'progress', JSON.stringify({ ...event, text: body, part, parts }), input.id)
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
