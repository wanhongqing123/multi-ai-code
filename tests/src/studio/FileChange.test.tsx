import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { changedFiles, FileBody, FileChange, patchLines, type TranscriptItem } from '../../../src/studio/FileChange'

const change = (path: string, action: NonNullable<TranscriptItem['file']>['action']): TranscriptItem => ({
  kind: 'diff', id: path, text: 'private body', status: 'completed',
  file: { path, action, additions: 3, deletions: 1 }
})

const card = (item: TranscriptItem) => renderToStaticMarkup(<FileChange item={item} />)

it('keeps FC1 cards initially closed and reserves +/- counters for completed updates', () => {
  const html = card(change('App/Login.swift', 'update'))
  expect(html).toContain('>Login.swift</b>')
  expect(html).toContain('+3')
  expect(html).toContain('−1')
  expect(html).not.toMatch(/<details[^>]* open|private body/)
  for (const [action, label] of [['add', '新增'], ['delete', '已删除'], ['rename', '改名']] as const) {
    const header = card(change('src\\file.ts', action))
    expect(header).toContain('>file.ts</b>')
    expect(header).toContain(label)
    expect(header).not.toMatch(/file-plus|file-minus/)
  }
})

it.each([
  ['declined', '已拒绝'], ['failed', '失败'], ['interrupted', '结果未确认'],
  ['inProgress', '进行中'], [undefined, '结果未确认']
])('never implies success for %s', (status, label) => {
  const deletion = card({ ...change('x', 'delete'), status })
  expect(deletion).toContain(label)
  expect(deletion).not.toContain('已删除')
  expect(card({ ...change('x', 'update'), status })).not.toContain('file-plus')
})

it('keys the rail by full paths and keeps legacy multi-file and untitled items', () => {
  const latest = change('app/x', 'update')
  const legacy: TranscriptItem = { kind: 'diff', id: 'old', paths: ['one/a', 'two/b'], text: 'full patch' }
  const files = changedFiles([
    change('app/x', 'add'), change('test/x', 'add'), latest, legacy,
    { kind: 'diff', id: 'opaque', text: '' }, { kind: 'assistant', id: 'reply', text: '' }
  ])
  expect([...files.keys()]).toEqual(['app/x', 'test/x', 'one/a', 'two/b', 'opaque'])
  expect(files.get('app/x')).toBe(latest)
  expect(files.get('one/a')).toMatchObject({ title: 'a', text: legacy.text })
  expect(files.get('two/b')).toMatchObject({ title: 'b', text: legacy.text })
})

it('resets both gutters at hunk boundaries and distinguishes headers from literal +/- operators', () => {
  const lines = patchLines([
    '--- a/x', '+++ b/x', '@@ -9,2 +20,2 @@ fn', ' keep', '---i',
    '\\ No newline at end of file', '+++i', '@@ -50,0 +60 @@', '+', ''
  ].join('\r\n'))
  expect(lines.slice(0, 3).map(line => line.tone)).toEqual(['meta', 'meta', 'meta'])
  expect(lines.slice(3)).toEqual([
    { text: ' keep', old: 9, current: 20 },
    { text: '---i', tone: 'removed', old: 10 },
    { text: '\\ No newline at end of file', tone: 'meta' },
    { text: '+++i', tone: 'added', current: 21 },
    { text: '@@ -50,0 +60 @@', tone: 'meta' },
    { text: '+', tone: 'added', current: 60 }
  ])
})

it('shows literal new and deleted source, including signs, blank lines and markup', () => {
  for (const action of ['add', 'delete'] as const) {
    const html = renderToStaticMarkup(<FileBody action={action} text={'++i\n\n-1\n<b>\n'} />)
    expect(html).toContain('data-number="1\n2\n3\n4"')
    expect(html).toContain('>++i\n\n-1\n&lt;b&gt;\n</span>')
    expect(html).not.toMatch(/added|removed/)
  }
})

it('uses the same numbered patch for edits and renames', () => {
  for (const action of ['update', 'rename'] as const) {
    const html = renderToStaticMarkup(<FileBody action={action} text={'@@ -5 +6 @@\n-out\n+in'} />)
    expect(html).toContain('file-line removed')
    expect(html).toContain('file-line added')
    expect(html).toContain('data-number="5"')
    expect(html).toContain('data-number="6"')
  }
})
