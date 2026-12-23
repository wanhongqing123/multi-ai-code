import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listAdditions, prepareExtras, saveSkill } from '../../../electron/studio/additions'
import { Studio, initial } from '../../../electron/studio/studio'
import type { Json } from '../../../electron/studio/codex'

describe('composer additions', () => {
  it('only exposes enabled installed plugins and workspace skills, resolving mentions on the host', async () => {
    const allowed = {
      installed: true,
      enabled: true,
      availability: 'AVAILABLE',
      id: 'github@local',
      name: 'github'
    }
    const plugins = [
      allowed,
      { ...allowed, id: 'blocked', availability: 'DISABLED_BY_ADMIN' },
      { ...allowed, id: 'disabled', enabled: false },
      { ...allowed, id: 'uninstalled', installed: false }
    ]
    const skill = { name: 'review', path: '/workspace/review/SKILL.md', enabled: true }
    const server = {
      close() {},
      async call(method: string) {
        return method === 'plugin/installed'
          ? { marketplaces: [{ plugins }] }
          : {
              data: [
                { cwd: '/workspace', skills: [skill, { ...skill, name: 'hidden', enabled: false }] },
                { cwd: '/other', skills: [{ ...skill, name: 'external' }] }
              ]
            }
      }
    }
    const { entries } = await listAdditions(server, '/workspace')
    expect([...entries.keys()]).toEqual(['plugin:github@local', 'skill:review'])
    expect(prepareExtras({ selection: 'plugin:github@local' }, entries).parts).toEqual([
      { type: 'mention', name: 'github', path: 'plugin://github@local' }
    ])
    expect(prepareExtras({ selection: 'skill:review' }, entries).parts).toEqual([
      { type: 'skill', name: 'review', path: skill.path }
    ])
    expect(() => prepareExtras({ selection: 'skill:external' }, entries)).toThrow()
    expect(() => prepareExtras({ sketch: 'file:///no' })).toThrow()
  })
  it('does not overwrite an existing skill or accept arbitrary relative paths', async () => {
    const home = await mkdtemp(join(tmpdir(), 'studio-steps-'))
    try {
      await saveSkill(home, 'review', 'Review changes', 'Step 1')
      await expect(saveSkill(home, 'review', 'Review changes', 'Step 2')).rejects.toThrow()
      await expect(saveSkill(home, '../other', 'Review changes', 'Step 2')).rejects.toThrow()
      expect(await readFile(join(home, 'skills/review/SKILL.md'), 'utf8')).toContain('Step 1')
    } finally {
      await rm(home, { recursive: true })
    }
  })
  it('sends one planned turn, resets the next and accepts native goal turns without a second start', async () => {
    const calls: { method: string; p: Json }[] = []
    const server = {
      close() {},
      async call(method: string, p: Json) {
        calls.push({ method, p })
        if (method === 'thread/start') return { thread: { id: 'native' }, model: 'sample' }
        if (method === 'thread/goal/set') return { goal: { status: 'active', objective: p.objective } }
        return { turn: { id: 't' + calls.length } }
      }
    }
    const h = new Studio(
      { owner: 'local', device: 'a' },
      initial(),
      () => {},
      () => {}
    )
    h.attach(server)
    const id = h.create('/workspace', 'demo')
    await h.handle({ type: 'input', id, text: 'first', extras: { plan: true } })
    await vi.waitFor(() => expect(h.thread(id).status).toBe('running'))
    expect(calls.at(-1)?.p.collaborationMode.mode).toBe('plan')
    h.receive('turn/completed', { threadId: 'native', turn: { id: 't2', status: 'completed' } })
    await h.handle({ type: 'input', id, text: 'second' })
    await vi.waitFor(() => expect(h.thread(id).status).toBe('running'))
    expect(calls.at(-1)?.p.collaborationMode.mode).toBe('default')
    h.receive('turn/completed', { threadId: 'native', turn: { id: 't3', status: 'completed' } })
    await h.handle({ type: 'goal', id, objective: 'Finish tests' })
    expect(calls.at(-1)).toMatchObject({
      method: 'thread/goal/set',
      p: { threadId: 'native', origin: 'user' }
    })
    h.receive('turn/started', { threadId: 'native', turn: { id: 'goal-turn' } })
    expect(h.data.active[id].turn).toBe('goal-turn')
    expect(calls.filter((c) => c.method === 'turn/start')).toHaveLength(2)
    await h.handle({ type: 'goal', id, objective: null })
    expect(h.thread(id).goal).toBeUndefined()
    h.close()
  })
})
