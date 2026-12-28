import { useEffect, useMemo, useState } from 'react'
import { CheckIcon, ClockIcon, ToolsIcon } from '@primer/octicons-react'
import type { Thread } from '../../electron/studio/types'
import { elapsed } from './transcript'
import { taskProgress } from './taskSummary'
import './taskProgress.css'

// Tick only the visible row, never the IPC snapshot or the whole transcript.
function Clocks({ progress }: { progress: NonNullable<ReturnType<typeof taskProgress>> }) {
  const { since, startedAt, durationMs } = progress
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (durationMs != null) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [durationMs])
  return (
    <>
      {since != null && <span className="step-time">{elapsed(now - Math.max(since, startedAt))}</span>}
      <span className="task-total">
        <ClockIcon size={14} />
        任务总耗时 {elapsed(durationMs ?? now - startedAt)}
      </span>
    </>
  )
}

export function TaskProgress({ thread, retrying }: { thread: Thread; retrying?: boolean }) {
  // Typing a draft does not change the last IPC snapshot.
  const progress = useMemo(() => taskProgress(thread, retrying), [thread, retrying])
  if (!progress) return null
  const { count, failed, step, label } = progress
  const live = progress.durationMs == null
  const description = step ? step + ' · ' + label : label
  return (
    <div className={'task-progress ' + thread.status} role="group" aria-label="任务进度">
      <span className="task-step">
        {live ? <i className="spinner" /> : thread.status === 'completed' && <CheckIcon size={15} />}
        <span className="cut" title={description}>{description}</span>
      </span>
      <span className="task-count">
        <ToolsIcon size={14} />
        工具调用 {count} 次
        {failed > 0 && <span className="task-failed">（{failed} 次失败）</span>}
      </span>
      <Clocks progress={progress} />
    </div>
  )
}
