import { useEffect, useState } from 'react'
import { ArrowDownIcon, ArrowUpIcon, XIcon } from '@primer/octicons-react'
import type { Action, Item, Snapshot, Thread } from '../../electron/studio/types'
import { Popup } from './ComposerControls'
import './taskQueue.css'

type Waiting = NonNullable<Snapshot['queues']>[string]
type QueueAction = Extract<Action, { type: 'queue' }>

// Only show acknowledgement on a live transition, never when opening
// history. An accepted RPC does not establish when the model read it.
export function DeliveryStatus({ status, position }: { status?: string; position?: number }) {
  const [last, remember] = useState(status)
  useEffect(() => {
    if (last === '提交中' && status === '') {
      const timer = setTimeout(() => remember(status), 1400)
      return () => clearTimeout(timer)
    }
    remember(status)
  }, [status, last])
  const label = position ? '等待中 · 第 ' + position + ' 位'
    : status === '未确认' ? '追加未确认，请核对执行结果后再重试'
    : status || (last === '提交中' && status === '' ? '已提交' : '')
  if (!label) return null
  return (
    <small className={'delivery-status' + (status === '未确认' ? ' failed' : '')}>
      {status === '提交中' && <i className="spinner" />}{label}
    </small>
  )
}

function source(item?: Item) {
  if (item?.source === 'im') return '手机'
  if (item?.source === 'peer') return item.title ? '来自 ' + item.title : '协作'
  if (item?.source === 'schedule') return item.labels?.[0] || '定时任务'
  return ''
}

// Use the initiating row rather than the most recent correction. A phone
// steer must not relabel a desktop or peer task, or change its permissions.
export function TaskOrigin({ thread }: { thread: Thread }) {
  const job = thread.run?.jobId
  const label = job && source(thread.items.find(i => i.id === job))
  return label ? <span className="task-origin cut" title={label}>{label}</span> : null
}

export function TaskQueue({ thread, waiting, run }: {
  thread: Thread
  waiting: Waiting
  run: (action: Action) => Promise<string | undefined>
}) {
  if (!waiting.length) return null
  return (
    <Popup title="等待队列" className="task-queue" side="right" button={waiting.length + ' 项等待'}>
      {() => (
        <>
          <div className="picker-label">等待队列</div>
          {waiting.map(({ message, target }, index) => {
            const row = thread.items.find(i => i.id === message)
            const preview = row?.text || row?.attachments?.map(f => f.name).join('、') || '草图'
            const apply = (operation: QueueAction['operation']) =>
              void run({ type: 'queue', id: thread.id, message, operation, target })
            return (
              <div className="waiting-job" key={message}>
                <div className="row muted">
                  <span className="cut">{index + 1} · {source(row) || '本地'}</span>
                  {row?.timestamp && <time className="push">{new Date(row.timestamp).toLocaleTimeString()}</time>}
                </div>
                <div className="cut" title={preview}>{preview}</div>
                <div className="row">
                  {target && <button className="join-turn" onClick={() => apply('steer')}>立即追加</button>}
                  <button className="push" title="上移" disabled={!index} onClick={() => apply('up')}>
                    <ArrowUpIcon />
                  </button>
                  <button title="下移" disabled={index === waiting.length - 1} onClick={() => apply('down')}>
                    <ArrowDownIcon />
                  </button>
                  <button title="取消等待任务" onClick={() => apply('cancel')}><XIcon /></button>
                </div>
              </div>
            )
          })}
        </>
      )}
    </Popup>
  )
}
