import type { Json } from './codex'
import type { SessionSelect, SessionSettings } from './types'

// Only these three selects have a matching Studio control. Never forward
// opaque provider settings or let the renderer pick arbitrary ACP config IDs.
export const configIds = { model: 'model', effort: 'thought_level', mode: 'mode' } as const
const modes = ['default', 'accept-edits', 'auto', 'plan']

function select(config: Json[], id: string): SessionSelect | undefined {
  const item = config.find(x => x?.id === id)
  if (!Array.isArray(item?.options) || (item.type && item.type !== 'select')) return
  const options = item.options.flatMap((x: Json) => Array.isArray(x?.options) ? x.options : [x])
    .flatMap((x: Json) => {
      if (!x || typeof x.value !== 'string' || !x.value || typeof x.name !== 'string' || !x.name.trim()) return []
      if (id === 'mode' && !modes.includes(x.value)) return []
      return [{ value: x.value, name: x.name.trim().slice(0, 100) }]
    })
  if (options.some((x: Json) => x.value === item.currentValue)) return { current: item.currentValue, options }
}

// A model change may remove the entire thought-level selector. Always
// replace the complete catalog and invalidate usage from a different model.
export function readSettings(result: Json, previous?: SessionSettings): SessionSettings {
  const config = Array.isArray(result.configOptions) ? result.configOptions : []
  const model = select(config, configIds.model)
  return { model, effort: select(config, configIds.effort), mode: select(config, configIds.mode),
    context: model?.current === previous?.model?.current ? previous?.context : undefined }
}

export function modelName(settings: SessionSettings, legacy?: Json) {
  const model = settings.model
  const name = model?.options.find(x => x.value === model.current)?.name
  if (name || !Array.isArray(legacy?.availableModels)) return name
  const old = legacy.availableModels.find((x: Json) => x?.modelId === legacy.currentModelId)?.name
  if (typeof old === 'string') return old.trim().slice(0, 100) || undefined
}
