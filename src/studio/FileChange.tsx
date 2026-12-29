import React, { memo, useState } from 'react'
import { ChevronRightIcon, FileDiffIcon } from '@primer/octicons-react'
import type { Item } from '../../electron/studio/types'
import './fileChange.css'

// FC1 snapshots supply the body separately from the path. Old saved items
// have only paths/title and must never be interpreted as structured patches.
export type TranscriptItem = Item & {
  file?: {
    path: string
    action: 'add' | 'update' | 'delete' | 'rename'
    additions: number
    deletions: number
    oldPath?: string
  }
  truncated?: boolean
}
type Action = NonNullable<TranscriptItem['file']>['action']

// The rail shows the latest change per project path. Its key must not depend
// on the display name (two folders can contain the same file) or snapshot.
export function changedFiles(items: TranscriptItem[]) {
  const changes = new Map<string, TranscriptItem>()
  for (const item of items) {
    if (item.kind !== 'diff') continue
    if (item.file) changes.set(item.file.path, item)
    else if (item.paths?.length) {
      for (const path of item.paths) changes.set(path, { ...item, title: basename(path) })
    } else changes.set(item.id, item)
  }
  return changes
}

const basename = (path: string) => path.split(/[\\/]/).pop()
const labels = { add: '新增', update: '修改', delete: '删除', rename: '改名' }

// Only completed operations can claim an applied change. A declined delete
// still describes the attempted action, but must never read as “已删除”.
function outcome(status: string | undefined) {
  switch (status) {
    case 'completed': return ''
    case 'inProgress': return '进行中'
    case 'declined': return '已拒绝'
    case 'failed': return '失败'
    default: return '结果未确认'
  }
}

type Line = { text: string; old?: number; current?: number; tone?: 'added' | 'removed' | 'meta' }

// Only lines inside a hunk carry diff markers. In particular, +++ can be
// either a file header or an inserted ++ expression. Keep metadata and
// incomplete hunks readable without assigning invented line numbers.
export function patchLines(text: string): Line[] {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  let old = 0, current = 0, inHunk = false
  return lines.map((text): Line => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (header) {
      old = Number(header[1])
      current = Number(header[2])
      inHunk = true
    } else if (inHunk) {
      if (text.startsWith('+')) return { text, current: current++, tone: 'added' }
      if (text.startsWith('-')) return { text, old: old++, tone: 'removed' }
      if (text.startsWith(' ')) return { text, old: old++, current: current++ }
    }
    return { text, tone: 'meta' }
  })
}

// Pass primitive props so unrelated streaming snapshots don't rebuild an
// open file. Line numbers are CSS content to keep them out of copied code.
export const FileBody = memo(function FileBody({ action, text }: { action: Action; text: string }) {
  if (action === 'add' || action === 'delete') {
    // Keep a single literal text node, including indentation and the original
    // final newline. A leading + or - here is source, never a patch marker.
    const count = text.split('\n').length - Number(text.endsWith('\n'))
    const numbers = Array.from({ length: count }, (_, i) => i + 1).join('\n')
    return (
      <pre className="file-body file-source" tabIndex={0} aria-label="文件内容">
        <span data-number={numbers} aria-hidden="true" />
        <span>{text}</span>
      </pre>
    )
  }
  const lines = patchLines(text)
  const digits = lines.reduce(
    (n, line) => Math.max(n, String(line.old ?? 0).length, String(line.current ?? 0).length), 0
  )
  return (
    <pre className="file-body" tabIndex={0} aria-label="文件补丁">
      <span className="file-lines" style={{ '--digits': digits + 'ch' } as React.CSSProperties}>
        {lines.map(({ text, old, current, tone }, i) => (
          <span key={i} className={'file-line ' + (tone ?? '')}>
            <span data-number={old ?? ''} />
            <span data-number={current ?? ''} />
            <span>{text}</span>
          </span>
        ))}
      </span>
    </pre>
  )
})

export function FileChange({ item }: { item: TranscriptItem }) {
  // Native summary owns keyboard and pointer disclosure. Mount source only
  // while open, independently in each view, without controlling details.open.
  const [expanded, setExpanded] = useState(false)
  const { file, text, status, truncated } = item
  // A tool result or delivery with similar metadata is not a file edit.
  if (item.kind !== 'diff' || !file) return null
  const { action, path, oldPath, additions, deletions } = file
  const result = outcome(status)
  const label = action === 'delete' && !result ? '已删除' : labels[action]
  return (
    <details className="file-change" onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary title={path}>
        <FileDiffIcon size={16} />
        <b className="cut">{basename(path)}</b>
        <span className="file-info">
          {label}
          {result ? <span className="file-result">{result}</span> : action === 'update' && (
            <>
              <span className="file-plus">+{additions}</span>
              <span className="file-minus">−{deletions}</span>
            </>
          )}
        </span>
        <ChevronRightIcon size={14} />
      </summary>
      {expanded && (
        <>
          <div className="file-path">{oldPath && action === 'rename' && <>{oldPath} → </>}{path}</div>
          {text ? <FileBody action={action} text={text} /> : (
            <div className="file-hint">
              {result || truncated ? '暂无内容' : action === 'add' || action === 'delete' ? '空文件' : '无内容变更'}
            </div>
          )}
          {truncated && <div className="file-hint">内容已截断</div>}
        </>
      )}
    </details>
  )
}
