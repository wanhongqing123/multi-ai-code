// MaiChat Android's MediaRecorder emits ADTS, while Codex accepts AAC in an
// MP4 container. Repackage one constant-format AAC-LC track without resampling,
// transcoding or launching a media decoder on the user's machine.
const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]
const invalid = () => Error('AAC 录音格式无效，请重新发送 M4A 语音')
function words(...values: number[]) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, i) => buffer.writeUInt32BE(value, i * 4))
  return buffer
}
function box(type: string, ...parts: Buffer[]) {
  const size = parts.reduce((sum, b) => sum + b.length, 8)
  return Buffer.concat([words(size), Buffer.from(type, 'ascii'), ...parts], size)
}
function descriptor(tag: number, ...parts: Buffer[]) {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag, body.length]), body])
}

export function wrapAdts(data: Buffer) {
  const index = (data[2] >> 2) & 15
  const rate = rates[index]
  const channels = ((data[2] & 1) << 2) | (data[3] >> 6)
  if (!rate || rate > 65535 || ![1, 2].includes(channels)) throw invalid()
  const frames: Buffer[] = []
  let offset = 0
  while (offset < data.length) {
    const h = data.subarray(offset, offset + 7)
    // One 1024-sample AAC-LC access unit per frame, with or without a CRC.
    if (
      h.length !== 7 ||
      h[0] !== 255 ||
      (h[1] & 246) !== 240 ||
      h[2] >> 6 !== 1 ||
      ((h[2] >> 2) & 15) !== index ||
      (((h[2] & 1) << 2) | (h[3] >> 6)) !== channels ||
      (h[6] & 3) !== 0
    )
      throw invalid()
    const header = h[1] & 1 ? 7 : 9
    const size = ((h[3] & 3) << 11) | (h[4] << 3) | (h[5] >> 5)
    if (size <= header || offset + size > data.length || (frames.length + 1) * 1024 > rate * 1200)
      throw invalid()
    frames.push(data.subarray(offset + header, offset + size))
    offset += size
  }
  const n = frames.length
  const duration = n * 1024
  const ftyp = box('ftyp', Buffer.from('M4A '), words(0), Buffer.from('M4A isommp42'))
  const mdat = box('mdat', Buffer.concat(frames))
  // All access units occupy one chunk. stco points past its box header.
  const sizes = Buffer.alloc(n * 4)
  frames.forEach((frame, i) => sizes.writeUInt32BE(frame.length, i * 4))
  const matrix = words(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000)
  const mvhd = box(
    'mvhd',
    words(0, 0, 0, rate, duration, 65536, 0x01000000, 0, 0),
    matrix,
    Buffer.alloc(24),
    words(2)
  )
  const tkhd = box('tkhd', words(7, 0, 0, 1, 0, duration, 0, 0, 0, 0x01000000), matrix, words(0, 0))
  const mdhd = box('mdhd', words(0, 0, 0, rate, duration, 0x55c40000))
  const hdlr = box('hdlr', words(0, 0), Buffer.from('soun'), Buffer.alloc(13))
  const dinf = box('dinf', box('dref', words(0, 1), box('url ', words(1))))
  const asc = descriptor(5, Buffer.from([16 | (index >> 1), ((index & 1) << 7) | (channels << 3)]))
  const decoder = descriptor(4, Buffer.from([64, 21, 0, 32, 0]), words(0, 0), asc)
  const esds = box(
    'esds',
    words(0),
    descriptor(3, Buffer.from([0, 1, 0]), decoder, descriptor(6, Buffer.from([2])))
  )
  const mp4a = box('mp4a', words(0, 1, 0, 0, (channels << 16) | 16, 0, rate * 65536), esds)
  const stbl = box(
    'stbl',
    box('stsd', words(0, 1), mp4a),
    box('stts', words(0, 1, n, 1024)),
    box('stsc', words(0, 1, 1, n, 1)),
    box('stsz', words(0, 0, n), sizes),
    box('stco', words(0, 1, ftyp.length + 8))
  )
  const minf = box('minf', box('smhd', words(0, 0)), dinf, stbl)
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, minf))
  return Buffer.concat([ftyp, mdat, box('moov', mvhd, trak)])
}
