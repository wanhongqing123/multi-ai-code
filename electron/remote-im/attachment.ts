// Shared by both desktops and the Swift codec. Tencent carries bytes in its
// native element. Never put local paths, download URLs or credentials here.
export type MediaDescriptor = { kind: 'image' | 'file'; name: string; size: number }
export const studioMediaLimit = 20 * 1024 * 1024
export const imageMime = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase()
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'png' || ext === 'gif' || ext === 'webp') return 'image/' + ext
}
export function validMedia(value: unknown): value is MediaDescriptor {
  const m = value as MediaDescriptor
  return (
    !!m &&
    typeof m.name === 'string' &&
    !!m.name.trim() &&
    m.name === m.name.trim() &&
    !m.name.endsWith('.') &&
    !/[\\/:*?"<>|\p{Cc}\p{Cf}\u2028\u2029]/u.test(m.name) &&
    !/^(con|aux|nul|prn|com[1-9]|lpt[1-9])(\.|$)/i.test(m.name) &&
    new TextEncoder().encode(m.name).length <= 180 &&
    Number.isSafeInteger(m.size) &&
    m.size > 0 &&
    m.size <= studioMediaLimit &&
    (m.kind === 'file' || (m.kind === 'image' && !!imageMime(m.name)))
  )
}

// Even an invalid Studio route must never fall through to a project's active session.
export function hasStudioRoute(value: unknown) {
  if (typeof value !== 'string' || (!value.includes('studio') && !value.includes('\\u'))) return false
  try {
    const raw = JSON.parse(value)
    return !!raw && Object.hasOwn(raw, 'studio')
  } catch {
    return value.includes('"studio"')
  }
}
