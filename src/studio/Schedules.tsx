import { useState } from 'react'
import { ClockIcon, PlusIcon, XIcon } from '@primer/octicons-react'
import type {
  Action,
  Item,
  Schedule,
  ScheduleRequest,
  ScheduleSpec,
  Thread
} from '../../electron/studio/types'
import { scheduleLabel } from '../../electron/studio/scheduleTime'
import './schedules.css'

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const statusText = {
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  approval: '等待审批',
  question: '等待回复',
  completed: '已完成',
  failed: '失败',
  interrupted: '已中断',
  idle: '空闲'
}

function when(task: Schedule) {
  return (task.nextRun === null ? '已暂停 · ' : '') + scheduleLabel(task)
}
function date(ms: number, zone: string) {
  return new Date(ms).toLocaleString('zh-CN', {
    timeZone: zone,
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

// The transcript records creation. Resolve the live definition for display
// so an edit cannot leave old times or stale controls on the card.
export function ScheduleCard({ item, task, open }: { item: Item; task?: Schedule; open: () => void }) {
  return (
    <div className="schedule-card row">
      <ClockIcon size={18} />
      <div>
        <b>{task?.name ?? item.title}</b>
        <small>{task ? when(task) + ' · ' + task.timeZone : '已删除'}</small>
      </div>
      {task && (
        <button className="push" onClick={open}>
          打开
        </button>
      )}
    </div>
  )
}

type Props = {
  thread: Thread
  selected?: string
  select: (id?: string) => void
  run: (action: Action) => Promise<string | undefined>
}
export function Schedules({ thread, selected, select, run }: Props) {
  const tasks = thread.schedules ?? []
  const task = tasks.find((t) => t.id === selected)
  return (
    <section className="schedules">
      <h3 className="row">
        定时任务
        <button title="新建定时任务" className="push" onClick={() => select('new')}>
          <PlusIcon />
        </button>
      </h3>
      {tasks.map((t) => (
        <button
          className="schedule-row"
          key={t.id}
          title={when(t) + ' · ' + t.timeZone}
          aria-expanded={selected === t.id}
          onClick={() => select(t.id === selected ? undefined : t.id)}
        >
          <ClockIcon size={15} />
          <span className="cut">{t.name}</span>
          <small className="push">{t.nextRun === null ? '已暂停' : scheduleLabel(t)}</small>
        </button>
      ))}
      {(selected === 'new' || task) && (
        <ScheduleEditor
          key={selected}
          task={task}
          close={() => select()}
          submit={(request) => run({ type: 'schedule', id: thread.id, request })}
        />
      )}
    </section>
  )
}

function ScheduleEditor({
  task,
  close,
  submit
}: {
  task?: Schedule
  close: () => void
  submit: (request: ScheduleRequest) => Promise<string | undefined>
}) {
  const [draft, set] = useState<ScheduleSpec>(() => ({
    name: task?.name ?? '',
    prompt: task?.prompt ?? '',
    days: task?.days ?? [1, 2, 3, 4, 5, 6, 7],
    time: task?.time ?? '09:00',
    timeZone: task?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  }))
  const [busy, wait] = useState(false)
  const [removing, remove] = useState(false)
  const running = task?.lastStatus === 'running' || task?.lastStatus === 'queued'
  const changed =
    !task ||
    draft.name !== task.name ||
    draft.prompt !== task.prompt ||
    draft.time !== task.time ||
    draft.timeZone !== task.timeZone ||
    draft.days.join() !== task.days.join()
  async function apply(request: ScheduleRequest) {
    wait(true)
    try {
      if (await submit(request)) {
        if (['create', 'update', 'delete'].includes(request.operation)) close()
      }
    } finally {
      wait(false)
    }
  }
  return (
    <div className="schedule-editor">
      <div className="row">
        <b>{task ? '任务详情' : '新建定时任务'}</b>
        <button title="关闭任务详情" className="push" onClick={close}>
          <XIcon size={14} />
        </button>
      </div>
      <label>
        名称
        <input
          value={draft.name}
          maxLength={80}
          placeholder="任务名称"
          onChange={(e) => set({ ...draft, name: e.target.value })}
        />
      </label>
      <label>
        执行内容
        <textarea
          rows={4}
          value={draft.prompt}
          placeholder="希望每次执行什么？"
          onChange={(e) => set({ ...draft, prompt: e.target.value })}
        />
      </label>
      <div role="group" aria-label="执行日期" className="schedule-days">
        {weekdays.map((label, i) => {
          const day = i + 1,
            on = draft.days.includes(day)
          return (
            <button
              key={day}
              aria-label={'周' + label}
              aria-pressed={on}
              onClick={() =>
                set({
                  ...draft,
                  days: on ? draft.days.filter((d) => d !== day) : [...draft.days, day].sort()
                })
              }
            >
              {label}
            </button>
          )
        })}
      </div>
      <label>
        执行时间
        <input type="time" value={draft.time} onChange={(e) => set({ ...draft, time: e.target.value })} />
      </label>
      <label>
        时区
        <input value={draft.timeZone} onChange={(e) => set({ ...draft, timeZone: e.target.value })} />
      </label>
      {task?.nextRun != null && <small>下次运行 {date(task.nextRun, task.timeZone)}</small>}
      {task?.lastStatus && (
        <small>
          {task.lastRun && task.lastStatus !== 'queued' ? date(task.lastRun, task.timeZone) + ' · ' : ''}
          {statusText[task.lastStatus]}
        </small>
      )}
      <small>需保持 MaiStudio 运行并登录。离线期间错过多次，恢复后只补跑一次。</small>
      {changed && (
        <button
          className="primary"
          disabled={
            busy ||
            running ||
            !draft.name.trim() ||
            !draft.prompt.trim() ||
            !draft.days.length ||
            !draft.time ||
            !draft.timeZone.trim()
          }
          onClick={() =>
            apply(
              task
                ? { operation: 'update', scheduleId: task.id, ...draft }
                : { operation: 'create', ...draft }
            )
          }
        >
          {task ? '保存修改' : '创建任务'}
        </button>
      )}
      {task && !changed && (
        <div className="schedule-controls">
          {removing ? (
            <>
              <button onClick={() => remove(false)}>取消</button>
              <button
                className="remove"
                disabled={busy || running}
                onClick={() => apply({ operation: 'delete', scheduleId: task.id })}
              >
                确认删除
              </button>
            </>
          ) : (
            <>
              <button
                disabled={busy || running}
                onClick={() => apply({ operation: 'run', scheduleId: task.id })}
              >
                立即运行
              </button>
              <button
                disabled={busy || running}
                onClick={() =>
                  apply({ operation: task.nextRun === null ? 'resume' : 'pause', scheduleId: task.id })
                }
              >
                {task.nextRun === null ? '恢复' : '暂停'}
              </button>
              <button className="remove" disabled={busy || running} onClick={() => remove(true)}>
                删除
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
