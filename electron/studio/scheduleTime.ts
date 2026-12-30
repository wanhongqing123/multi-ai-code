import type { ScheduleSpec } from './types'

export function scheduleLabel(spec: ScheduleSpec) {
  if (spec.intervalMinutes) {
    const minutes = spec.intervalMinutes
    return minutes % 60 ? '每隔 ' + minutes + ' 分钟' : '每隔 ' + minutes / 60 + ' 小时'
  }
  if (spec.monthDay) return '每月 ' + spec.monthDay + ' 日 ' + spec.time
  const days = spec.days.join('')
  const repeat =
    days === '1234567'
      ? '每天'
      : days === '12345'
        ? '工作日'
        : '每周' + spec.days.map((d) => '一二三四五六日'[d - 1]).join('、')
  return repeat + ' ' + spec.time
}

// Match local calendar days, never add 24h to a previous UTC instant.
// Missing spring-forward minutes are skipped. On a fall-back day use the
// first occurrence only. Compute offsets on both sides of a potential transition.
export function nextOccurrence(spec: ScheduleSpec, after: number, due = after) {
  // Advance from the scheduled instant, not the 15s polling clock. A late
  // tick queues only one run even after several intervals have elapsed.
  if (spec.intervalMinutes) {
    const step = spec.intervalMinutes * 60000
    return due + (Math.floor((after - due) / step) + 1) * step
  }
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: spec.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const wall = (ms: number) => {
    const parts = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, Number(p.value)]))
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  }
  const day = 86400000
  const [h, m] = spec.time.split(':').map(Number)
  const start = Math.floor(wall(after) / day) * day + (h * 60 + m) * 60000
  // A 31st can be absent in a short month, then skipped by a DST gap.
  // Walk UTC calendar labels and only resolve offsets on matching dates.
  const limit = spec.monthDay ? 366 : 14
  for (let n = 0; n <= limit; n++) {
    const target = start + n * day
    const date = new Date(target)
    if (spec.monthDay ? date.getUTCDate() !== spec.monthDay : !spec.days.includes(date.getUTCDay() || 7))
      continue
    const candidates = [target - day, target + day].map((ms) => target - (wall(ms) - ms))
    const first = Math.min(...candidates.filter((ms) => wall(ms) === target))
    if (Number.isFinite(first) && first > after) return first
  }
  throw Error('找不到可执行的日期，请检查时间和时区')
}
