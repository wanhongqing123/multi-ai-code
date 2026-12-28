export function normalizeExternalHttpUrl(value: string): string | null {
  const candidate = value.trim()
  if (!candidate) return null

  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.href
  } catch {
    return null
  }
}

// Assistant links are untrusted. Require an explicit web address and
// reject hidden credentials and ambiguous host separators. Keep the query
// and fragment together, including routes whose parameters follow a hash.
export function replyWebUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\\?#]/i.test(value) || /[\\\x00-\x1f\x7f]/.test(value))
    return null
  const href = normalizeExternalHttpUrl(value)
  if (!href) return null
  const url = new URL(href)
  return url.username || url.password ? null : href
}
