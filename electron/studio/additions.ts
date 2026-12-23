import { addMedia } from './attachments'
import { mkdir, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Server, Json } from './codex'
import type { CatalogEntry, Extras } from './types'

// Keep native plugin IDs and skill paths on the host. A renderer can only
// select entries in the current session's catalog, never supply a skill path.
export type NativeEntry = CatalogEntry & { part: { type: 'mention' | 'skill'; name: string; path: string } }
export async function listAdditions(server: Server, cwd: string) {
  const entries = new Map<string, NativeEntry>()
  const [plugins, skills] = await Promise.allSettled([
    server.call('plugin/installed', { cwds: [cwd] }),
    server.call('skills/list', { cwds: [cwd], forceReload: true })
  ])
  if (plugins.status === 'fulfilled') {
    for (const market of plugins.value.marketplaces ?? []) {
      for (const p of market.plugins ?? []) {
        if (
          !p.installed ||
          !p.enabled ||
          p.availability !== 'AVAILABLE' ||
          p.disabledReason ||
          !p.id ||
          !p.name
        )
          continue
        const key = 'plugin:' + p.id
        entries.set(key, {
          key,
          label: p.interface?.displayName || p.name,
          description: p.interface?.shortDescription || '',
          part: { type: 'mention', name: p.name, path: 'plugin://' + p.id }
        })
      }
    }
  }
  if (skills.status === 'fulfilled') {
    for (const group of skills.value.data ?? []) {
      if (group.cwd !== cwd) continue
      for (const s of group.skills ?? []) {
        if (!s.enabled || s.pluginId || !s.path || !s.name) continue
        const key = 'skill:' + s.name
        if (!entries.has(key))
          entries.set(key, {
            key,
            label: s.interface?.displayName || s.name,
            description: s.shortDescription || s.description || '',
            part: { type: 'skill', name: s.name, path: s.path }
          })
      }
    }
  }
  return {
    entries,
    partial:
      plugins.status === 'rejected' ||
      skills.status === 'rejected' ||
      !!plugins.value.marketplaceLoadErrors?.length
  }
}
export function prepareExtras(extras: Extras | undefined, catalog?: Map<string, NativeEntry>) {
  const parts: Json[] = []
  const labels: string[] = []
  if (extras?.plan) labels.push('计划')
  if (extras?.selection) {
    const entry = catalog?.get(extras.selection)
    if (!entry) throw Error('请重新选择插件或技能')
    parts.push(entry.part)
    labels.push(entry.label)
  }
  if (extras?.sketch) {
    const url = extras.sketch
    if (
      typeof url !== 'string' ||
      url.length > 1500000 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(url)
    )
      throw Error('草图格式或大小无效')
    parts.push({ type: 'image', url })
    // The transcript renders the actual attachment separately from tool labels.
  }
  const attachments = extras?.files?.length ? addMedia(extras.files, parts) : undefined
  return { parts, labels, plan: extras?.plan === true, attachments, sketch: !!extras?.sketch }
}

// Only save explicitly reviewed text, inside a newly created private skill.
// Never overwrite an existing skill or follow a symlink outside the profile.
export async function saveSkill(home: string, name: string, description: string, steps: string) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64)
    throw Error('技能名请使用小写英文、数字和短横线')
  if (!description.trim() || description.length > 200 || !steps.trim() || steps.length > 16000)
    throw Error('请填写说明和步骤')
  const dir = join(home, 'skills')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if ((await realpath(dir)) !== join(await realpath(home), 'skills')) throw Error('技能目录不在当前账号内')
  const folder = join(dir, name)
  await mkdir(folder, { mode: 0o700 }).catch((e) => {
    if (e.code === 'EEXIST') throw Error('技能名已存在，请换一个名称')
    throw e
  })
  const text =
    '---\nname: ' +
    name +
    '\ndescription: ' +
    JSON.stringify(description.trim()) +
    '\n---\n\n' +
    steps.trim() +
    '\n'
  await writeFile(join(folder, 'SKILL.md'), text, { flag: 'wx', mode: 0o600 })
}
