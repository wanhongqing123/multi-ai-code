import { describe, expect, it } from 'vitest'
import { normalizeExternalHttpUrl, replyWebUrl } from '../../../electron/util/externalUrl.js'

describe('normalizeExternalHttpUrl', () => {
  it('accepts and normalizes HTTP and HTTPS URLs', () => {
    expect(normalizeExternalHttpUrl(' https://Example.com/path?q=1 ')).toBe(
      'https://example.com/path?q=1'
    )
    expect(normalizeExternalHttpUrl('http://example.com')).toBe('http://example.com/')
  })

  it('rejects non-web protocols and malformed values', () => {
    expect(normalizeExternalHttpUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeExternalHttpUrl('file:///tmp/report.html')).toBeNull()
    expect(normalizeExternalHttpUrl('not a url')).toBeNull()
    expect(normalizeExternalHttpUrl('')).toBeNull()
  })
})

describe('replyWebUrl', () => {
  it('preserves encoded dashboard parameters after the fragment separator', () => {
    const url = 'https://example.invalid/#/case?v=%E5%85%A8%E9%83%A8&id=a%2Bb%3D&range=1,2'
    expect(replyWebUrl(url)).toBe(url)
    expect(replyWebUrl('http://example.invalid/报告')).toBe('http://example.invalid/%E6%8A%A5%E5%91%8A')
  })

  it('rejects non-web targets and ambiguous destinations before shell dispatch', () => {
    for (const value of [
      null, {}, 1, '', '/local', '//example.invalid', 'http:example.invalid', 'https:///example.invalid',
      'javascript:alert(1)', 'file:///tmp/a', 'data:text/html,test', 'mailto:user@example.invalid',
      'https://user:pass@example.invalid', 'https://example.invalid\\path', 'https://example.invalid/\n'
    ]) expect(replyWebUrl(value)).toBeNull()
  })
})
