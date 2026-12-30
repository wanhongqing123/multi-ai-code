import { randomUUID } from 'node:crypto'
import type { Schedule, ScheduleRequest, ScheduleSpec, Thread } from './types'
import { nextOccurrence, scheduleLabel } from './scheduleTime'
import { checkText } from './protocol'

// Older Codex threads keep the original schema on resume. Their string
// time field can carry an ISO duration or day@time without adding keys.
// Normalize only tool input; the editor and stored records stay typed.
export const scheduleHelp =
  'Runs stay in this chat. If your saved studio_schedule schema lacks intervalMinutes ' +
  'or monthDay, use the string time field: PT15M for every 15 minutes, PT2H for every 2 hours, ' +
  'or 31@09:00 for the 31st of each month (skip missing dates). Use all weekdays for these forms.'

export function scheduleToolRequest(request: ScheduleRequest): ScheduleRequest {
  if (
    (request?.operation !== 'create' && request?.operation !== 'update') ||
    typeof request.time !== 'string' ||
    request.intervalMinutes !== undefined ||
    request.monthDay !== undefined
  )
    return request
  const interval = /^PT([0-9]{1,6})(M|H)$/.exec(request.time)
  if (interval) return { ...request, intervalMinutes: Number(interval[1]) * (interval[2] === 'H' ? 60 : 1) }
  const date = /^([0-9]{1,2})@([0-9]{2}:[0-9]{2})$/.exec(request.time)
  if (date) return { ...request, monthDay: Number(date[1]), time: date[2] }
  return request
}

// Validate once at the host boundary for both explicit UI actions and tool calls.
// Rebuild the spec field by field: the caller cannot supply ownership, run state or a timestamp.
export function specification(value: ScheduleSpec): ScheduleSpec {
  const { intervalMinutes, monthDay } = value
  if (intervalMinutes !== undefined && monthDay !== undefined) throw Error('请选择一种重复方式')
  if (
    intervalMinutes !== undefined &&
    (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 525600)
  )
    throw Error('间隔需要是 1 到 525600 分钟的整数')
  if (monthDay !== undefined && (!Number.isInteger(monthDay) || monthDay < 1 || monthDay > 31))
    throw Error('每月日期应为 1 到 31 日')
  // Normalize unused fields so a change of cadence cannot retain an old
  // weekday filter. A tool may omit calendar fields for an elapsed interval.
  const days = monthDay || intervalMinutes ? [1, 2, 3, 4, 5, 6, 7] : value.days
  const time = intervalMinutes ? '00:00' : value.time
  if (!checkText(value.name) || value.name.trim().length > 80) throw Error('任务名称需要 1 到 80 个字符')
  if (!checkText(value.prompt)) throw Error('任务内容为空或过长')
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('请使用 HH:mm 格式')
  if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7))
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
    time,
    intervalMinutes,
    monthDay,
    days: [...new Set(days)].sort(),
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
      // Renaming a task or editing its prompt must not postpone an interval.
      nextRun:
        previous && spec.intervalMinutes && previous.intervalMinutes === spec.intervalMinutes
          ? previous.nextRun
          : previous?.nextRun === null
            ? null
            : nextOccurrence(spec, now)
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
