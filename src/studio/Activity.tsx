import { Fragment, memo, type ReactNode } from 'react'
import {
  BookIcon,
  ChevronRightIcon,
  FileDirectoryIcon,
  SearchIcon,
  TerminalIcon,
  ToolsIcon
} from '@primer/octicons-react'
import type { Item } from '../../electron/studio/types'
import { activitySummary, elapsed, foldedCalls, sameItem, transcriptTurns, type TranscriptBlock } from './transcript'

// Only shorten a shell wrapper in the preview. The expanded record always
// shows the original command, including quotes, flags and redirections.
function preview(item: Item) {
  const title = (item.title ?? '').replace(/^探索 · /, '')
  return title.replace(/^\/(?:usr\/)?bin\/(?:ba|z)?sh -lc (['"])([\s\S]*)\1$/, '$2')
}

function ActivityRow({ item }: { item: Item }) {
  const actions = item.commandActions
  const action = actions?.length === 1 ? actions[0] : undefined
  const tool = item.kind === 'tool'
  // An interrupted connection leaves the outcome unknown, including
  // commands that may already have produced output or changed files.
  const outcome = item.status === 'failed' ? '失败'
    : item.status === 'declined' ? '已拒绝'
    : item.status === 'interrupted' ? '结果未确认' : undefined
  const running = item.status === 'inProgress'
  const Icon = tool
    ? ToolsIcon
    : action?.type === 'read'
      ? BookIcon
      : action?.type === 'search'
        ? SearchIcon
        : action?.type === 'listFiles'
          ? FileDirectoryIcon
          : TerminalIcon
  let text: ReactNode = preview(item)
  if (!outcome) {
    if (tool) text = (running ? '正在调用 ' : '已调用 ') + text
    else if (action?.type === 'read')
      text = (
        <>
          {running ? '正在读取 ' : '已读取 '}
          <span className="activity-file" title={action.path}>
            {action.name || action.path}
          </span>
        </>
      )
    else if (action?.type === 'listFiles')
      text = (running ? '正在列出文件' : '已列出文件') + (action.path ? ' · ' + action.path : '')
    else if (action?.type === 'search')
      text =
        (running ? '正在' : '已') +
        (action.path ? '在 ' + action.path + ' 中' : '') +
        '搜索' +
        (action.query ? '“' + action.query + '”' : '文件')
    else
      text =
        (running
          ? '正在运行 '
          : item.durationMs != null && item.durationMs >= 1000
            ? '已在 ' + elapsed(Math.ceil(item.durationMs / 1000) * 1000) + '内运行 '
            : '已运行 ') + text
  }
  return (
    <details className="activity operation">
      <summary>
        <Icon size={15} />
        <span className="cut" title={typeof text === 'string' ? text : undefined}>
          {text}
        </span>
        {running ? (
          <i className="spinner" />
        ) : outcome ? (
          <span className="outcome">{outcome}</span>
        ) : (
          <ChevronRightIcon size={13} />
        )}
      </summary>
      <pre>
        {!tool && item.title && <code>{item.title + '\n\n'}</code>}
        {item.text || (running ? '执行中…' : '暂无输出')}
      </pre>
    </details>
  )
}

const ActivityGroup = memo(function ActivityGroup({ items }: { items: Item[] }) {
  const first = items[0]
  if (items.length === 1 && !first.step) return <ActivityRow item={first} />
  const summary = activitySummary(items)
  const running = items.some((x) => x.status === 'inProgress')
  const problem = items.some((x) => ['failed', 'declined', 'interrupted'].includes(x.status ?? ''))
  return (
    <details className="activity-group">
      <summary>
        {first.step ? <BookIcon size={15} /> : <ToolsIcon size={15} />}
        <span className="cut" title={summary}>
          {first.step || summary}
        </span>
        {first.step && problem && <span className="outcome">有未完成项</span>}
        {running && <i className="spinner" />}
        <ChevronRightIcon size={14} />
      </summary>
      <div>
        {items.map((item) => (
          <ActivityRow key={item.id} item={item} />
        ))}
      </div>
    </details>
  )
}, (a, b) => a.items.length === b.items.length && a.items.every((item, i) => sameItem(item, b.items[i])))

export function Timeline({ items, render }: { items: Item[]; render: (item: Item) => ReactNode }) {
  function row(block: TranscriptBlock) {
    return block.kind === 'message' ? (
      render(block.item)
    ) : (
      <ActivityGroup key={block.items[0].id} items={block.items} />
    )
  }
  return (
    <>
      {transcriptTurns(items).map(({ id, durationMs, blocks }) => {
        const last = blocks.at(-1)
        // Do not hide a running task or a failure with no final response.
        if (durationMs == null || last?.kind !== 'message' || last.item.kind !== 'assistant') {
          return <Fragment key={id}>{blocks.map(row)}</Fragment>
        }
        const calls = foldedCalls(blocks)
        return (
          <div className="completed-turn" key={id}>
            <details className="turn-work">
              <summary title="Codex 用时不包括发送前准备会话的时间">
                {calls && calls + ' · '}Codex 用时 {elapsed(durationMs)}
                <ChevronRightIcon size={14} />
              </summary>
              {blocks.slice(0, -1).map(row)}
            </details>
            {row(last)}
          </div>
        )
      })}
    </>
  )
}
