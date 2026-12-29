import { expect, it } from 'vitest'
import { patches } from '../../../electron/studio/fileChanges'
import { fileDetail } from '../../../electron/studio/commandDetails'

// Native paths can follow a different platform's syntax in a saved fixture.
it('normalizes both sides of a move and counts only the patch body', () => {
  const move = 'C:\\work\\lib\\File.ts'
  const body = '--- a/File.ts\n+++ b/lib/File.ts\n@@ -1 +1,2 @@\n-old\n+++i\n+new\n'
  const [row] = patches('C:\\work', [{
    path: 'C:\\work\\File.ts', kind: { type: 'update', move_path: move },
    diff: body + '\n\nMoved to: ' + move
  }])
  expect(row).toMatchObject({
    publishable: true, text: body, truncated: false,
    file: { action: 'rename', path: 'lib/File.ts', oldPath: 'File.ts', additions: 2, deletions: 1 }
  })
})

it('keeps incompatible paths and moves outside the project local', () => {
  for (const path of ['/work2/a', '../b', ' \t/x', '  /x', 'a:b', 'a\u0080', 'x\ud800', '文'.repeat(342)]) {
    const [row] = patches('/work', [{ path, kind: { type: 'add' }, diff: 'body' }])
    expect(row.publishable).toBe(false)
  }
  const kind = { type: 'update', movePath: 'D:\\outside' }
  expect(patches('C:\\work', [{ path: 'ok', kind, diff: '' }])[0].publishable).toBe(false)
})

it('preserves source markers, empty files and line counts without inventing a diff', () => {
  const rows = patches('/work', [
    { path: 'a', kind: { type: 'delete' }, diff: '---\n++' },
    { path: 'b', kind: { type: 'add' }, diff: '' }
  ])
  expect(rows[0]).toMatchObject({ text: '---\n++', file: { deletions: 2, additions: 0 } })
  expect(rows[1]).toMatchObject({ text: '', file: { additions: 0, deletions: 0 } })
})

it('limits both local and relay previews without splitting Unicode or escaped text', () => {
  const source = 'a'.repeat(63999) + '🎨'
  const [row] = patches('/work', [{ path: 'a', kind: { type: 'add' }, diff: source }])
  expect(row.text).toBe('a'.repeat(63999))
  expect(row.truncated).toBe(true)
  const detail = fileDetail('"\n🎨'.repeat(8000))
  expect(detail.truncated).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThanOrEqual(30000)
  expect(JSON.stringify(detail)).not.toContain('\\ud83c')
  expect(fileDetail('short', true)).toEqual({ content: 'short', truncated: true })
})
