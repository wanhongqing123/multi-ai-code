import { useEffect, useState } from 'react'
import type { RetryStatus } from '../../electron/studio/types'

// The board has a fixed status column. Keep details in its tooltip instead
// of starting a separate timer for every background conversation.
export function retryLabel(retry: RetryStatus, compact = false): string {
  switch (retry.phase) {
    case 'network':
      return compact ? '等待网络' : '等待网络恢复 · 第 ' + retry.waits + ' 次'
    case 'https':
      return compact ? '切换连接' : '已切换至 HTTPS'
    case 'busy':
    case 'stream': {
      const step = retry.attempt + '/' + retry.limit
      if (compact) return '重试 ' + step
      return (retry.phase === 'busy' ? '服务繁忙，重试 ' : '正在重连 ') + step
    }
    case 'unknown':
      return '正在重试'
  }
}

export function retryTitle(retry: RetryStatus) {
  const detail = retry.phase === 'network'
    ? '次数为本阶段 Codex 报告的网络等待次数，没有固定上限'
    : '连接恢复并收到新进展后会自动更新'
  return 'Codex ' + retryLabel(retry) + '。' + detail + '。无需重新发送。'
}

export function RetryHint({ retry }: { retry: RetryStatus }) {
  // Count from the first visible retry, not task start or a guessed next attempt.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - retry.since) / 1000))
  const clock = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  return (
    <span className="retry-hint" title={retryTitle(retry)}>
      <span className="retry-detail">Codex {retryLabel(retry)}</span>
      <span className="retry-short">
        {retryLabel(retry, true)}{retry.phase === 'network' && ' · 第 ' + retry.waits + ' 次'}
      </span>
      <span className="retry-clock" aria-label={'累计等待 ' + seconds + ' 秒'}>
        <span className="retry-detail">已等待 </span>{clock}
      </span>
    </span>
  )
}
