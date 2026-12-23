import { randomUUID } from 'node:crypto'
import type { Schedule, ScheduleRequest, ScheduleSpec, Thread } from './types'
import { nextOccurrence, scheduleLabel } from './scheduleTime'
import { checkText } from './protocol'

// Validate once at the host boundary for both explicit UI actions and tool calls.
// Rebuild the spec field by field: the caller cannot supply ownership, run state or a timestamp.
function specification(value: ScheduleSpec): ScheduleSpec {
  if (!checkText(value.name) || value.name.trim().length > 80) throw Error('任务名称需要 1 到 80 个字符')
  if (!checkText(value.prompt)) throw Error('任务内容为空或过长')
  if (typeof value.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time))
    throw Error('请使用 HH:mm 格式')
  if (
    !Array.isArray(value.days) ||
    !value.days.length ||
    value.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
  )
    throw Error('请选择执行日期')
  const timeZone = value.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  if (typeof timeZone !== 'string' || !timeZone) throw Error('缺少时区')
  try {
    new Intl.DateTimeFormat('en', { timeZone })
  } catch {
    throw Error('时区无效')
  }
  return {
    name: value.name.trim(),
    prompt: value.prompt.trim(),
    time: value.time,
    days: [...new Set(value.days)].sort(),
    timeZone
  }
}

export function prepareSchedule(thread: Thread, request: ScheduleRequest, now: number) {
  const previous =
    request.operation === 'create' ? undefined : thread.schedules?.find((x) => x.id === request.scheduleId)
  if (request.operation !== 'create' && !previous) throw Error('定时任务不存在')
  if (request.operation === 'create' || request.operation === 'update') {
    const spec = specification(request)
    const task: Schedule = {
      ...previous,
      ...spec,
      id: previous?.id ?? randomUUID(),
      nextRun: previous?.nextRun === null ? null : nextOccurrence(spec, now)
    }
    return task
  }
  if (request.operation === 'pause') return { ...previous!, nextRun: null }
  if (request.operation === 'resume') return { ...previous!, nextRun: nextOccurrence(previous!, now) }
  if (request.operation === 'delete' || request.operation === 'run') return previous!
  throw Error('未知的定时任务操作')
}

const verbs = {
  create: '创建',
  update: '修改',
  pause: '暂停',
  resume: '恢复',
  delete: '删除',
  run: '立即执行'
}
export function describeSchedule(op: ScheduleRequest['operation'], task: Schedule) {
  return {
    label: verbs[op] + '定时任务？',
    confirmLabel: '确认' + verbs[op],
    reason: task.name + ' · ' + scheduleLabel(task) + ' · ' + task.timeZone + '\n' + task.prompt
  }
}
