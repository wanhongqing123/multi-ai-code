import type { Item, Thread } from '../../electron/studio/types'

// Count one native item, not every output event or parsed shell action.
// The Studio reducer upserts each item by its job-scoped ID. A queued
// input may already be in the transcript while its predecessor is active.
function operation(item: Item) {
  if (item.kind === 'diff') return '修改文件'
  if (item.kind === 'tool') return '调用工具'
  const action = item.commandActions?.length === 1 && item.commandActions[0]
  if (action && action.type === 'read') return '读取文件'
  if (action && action.type === 'search') return '搜索内容'
  if (action && action.type === 'listFiles') return '列出目录'
  return '执行 Shell'
}

export function taskProgress(t: Thread, retrying = false) {
  const run = t.run
  if (!run) return
  let count = 0, parallel = 0, failed = 0
  let current: Item | undefined
  for (const item of t.items) {
    if (item.jobId !== run.jobId || item.status === 'declined') continue
    if (item.kind !== 'command' && item.kind !== 'tool' && item.kind !== 'diff') continue
    count++
    if (item.status === 'failed') failed++
    if (item.status === 'inProgress') {
      current = item
      parallel++
    }
  }
  // Waiting and terminal states take priority over a pending tool. Keep
  // raw commands, tool arguments and output in the expandable transcript.
  const plan = t.plan ?? []
  const index = plan.findIndex(step => step.status === 'inProgress')
  const step = index < 0 ? '' : `${index + 1}/${plan.length} ${plan[index].step}`
  const labels = {
    completed: '已完成', failed: '任务失败', interrupted: '已中断',
    approval: '等待审批', question: '等待回复', starting: '发送中', idle: ''
  }
  const running = t.status === 'running' && !retrying
  const label = t.status !== 'running' ? labels[t.status]
    : retrying ? '正在重试'
    : parallel > 1 ? `并行执行 ${parallel} 项`
    : current ? '正在' + operation(current)
    : step || '正在处理'
  return {
    count, failed, label,
    step: running && current ? step : '',
    // Parallel operations overlap. Only show a separate duration when
    // it unambiguously belongs to the single displayed operation.
    since: running && parallel === 1 ? current?.timestamp : undefined,
    startedAt: run.startedAt,
    durationMs: run.durationMs
  }
}
