import { expect, it } from 'vitest'
import { retryLabel, retryTitle } from '../../../src/studio/RetryHint'

it('shows the reported fraction even if the first retry was silent', () => {
  const status = { phase: 'stream', since: 100, attempt: 2, limit: 5 } as const
  expect(retryLabel(status)).toBe('正在重连 2/5')
  expect(retryLabel(status, true)).toBe('重试 2/5')
  expect(retryLabel({ ...status, phase: 'busy' })).toBe('服务繁忙，重试 2/5')
  expect(retryLabel({ phase: 'https', since: 100 })).toBe('已切换至 HTTPS')
})

it('distinguishes network waits from attempts with a fixed limit', () => {
  const status = { phase: 'network', since: 100, waits: 2 } as const
  expect(retryLabel(status)).toBe('等待网络恢复 · 第 2 次')
  expect(retryTitle(status)).toContain('没有固定上限')
  expect(retryLabel({ phase: 'unknown', since: 100 })).toBe('正在重试')
})
