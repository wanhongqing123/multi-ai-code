import { expect, it } from 'vitest'
import type { Item } from '../../../electron/studio/types'
import { transcriptItems } from '../../../src/studio/transcript'

const reply = (id: string, status?: string, text = 'same'): Item => ({
  kind: 'assistant',
  id,
  status,
  text
})

it('hides only superseded legacy drafts without editing the stored conversation', () => {
  const interrupted = reply('job1/m1', 'inProgress')
  const progress = reply('job2/m2', 'completed')
  const draft = reply('job2/m3', 'inProgress', 'abandoned')
  const deltaOnly = reply('job2/m4')
  const command: Item = { id: 'job2/c', kind: 'command', status: 'inProgress', text: 'output' }
  const final = reply('job2/m5', 'completed')
  const items = [interrupted, progress, draft, deltaOnly, command, final]
  const initial = structuredClone(items)
  expect(transcriptItems(items)).toEqual([interrupted, progress, command, final])
  expect(items).toEqual(initial)
})

it('does not collapse completed messages, empty replacements or unrelated IDs', () => {
  const items = [
    reply('older', 'inProgress'),
    reply('job/m1', 'completed'),
    reply('job/m2', 'completed'),
    reply('job/m3', 'inProgress'),
    reply('job/m4', 'completed', ''),
    reply('job2/m5', 'completed')
  ]
  expect(transcriptItems(items)).toBe(items)
})
