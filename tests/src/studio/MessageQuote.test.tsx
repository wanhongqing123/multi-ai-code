import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { compose, excerpt, QuoteBar } from '../../../src/studio/MessageQuote'

it('keeps peer and local quotes as bounded data in the ordinary message body', () => {
  const item = { kind: 'peer' as const, id: 'peer', text: 'one\r\n/status' }
  expect(compose('  next', excerpt(item))).toBe('> one\n> /status\n\n  next')
  expect(compose('  next')).toBe('  next')
  expect(excerpt({ ...item, kind: 'assistant', text: 'a'.repeat(599) + '😀' })).toBe('a'.repeat(599) + '…')
  expect(excerpt({ ...item, kind: 'tool' })).toBe('')
  expect(excerpt({ ...item, kind: 'user', text: '',
    attachments: [{ kind: 'file', name: 'file', path: '/private/file' }] })).toBe('[文件]')
})

it('renders the quote as cancellable text, never as markup', () => {
  const html = renderToStaticMarkup(<QuoteBar quote="<b>text</b>" cancel={() => {}} />)
  expect(html).toContain('取消引用')
  expect(html).toContain('&lt;b&gt;text&lt;/b&gt;')
})
