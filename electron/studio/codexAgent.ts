import type { AgentRuntime, Change, Turn } from './agent'
import type { Server, Json } from './codex'
import { listAdditions } from './additions'
import { tools } from './protocol'
import type { ApprovalMode, Model } from './types'

// Both explicit turns and native goals can initiate execution. Do not let an
// earlier turn's permissions leak across changes to the local selector.
function executionPolicy(mode: ApprovalMode) {
  return {
    approvalPolicy: mode === 'full' ? 'never' : 'on-request',
    approvalsReviewer: mode === 'review' ? 'auto_review' : 'user',
    sandboxPolicy:
      mode === 'full'
        ? { type: 'dangerFullAccess' }
        : {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false
          }
  }
}

function session(r: Json) {
  return { id: r.thread?.id, parent: r.thread?.forkedFromId, model: r.model, effort: r.reasoningEffort }
}
function input({ text, parts, messageId, threadId }: Pick<Turn, 'text' | 'parts' | 'messageId' | 'threadId'>) {
  return { threadId, clientUserMessageId: messageId,
    input: [...(text ? [{ type: 'text', text }] : []), ...(parts ?? [])] }
}
function collaboration({ model, effort, resetPlan, planning }: Partial<Turn>) {
  // Plan is sticky in the app-server. Reset only after a successful change.
  if (planning || resetPlan) return {
    mode: planning ? 'plan' : 'default',
    settings: { model, reasoning_effort: effort ?? null, developer_instructions: null }
  }
}

// Only this adapter translates Studio turn operations into Codex app-server
// RPCs. Dynamic tools belong on new threads, never on a resumed history.
export function codexAgent(server: Server): AgentRuntime {
  return {
    id: 'codex',
    plans: true,
    close: () => server.close(),
    additions: cwd => listAdditions(server, cwd),
    async open({ cwd, model, threadId }) {
      const opts = { cwd, model, sandbox: 'workspace-write', approvalPolicy: 'on-request' }
      return session(await (threadId
        ? server.call('thread/resume', { ...opts, threadId, excludeTurns: true })
        : server.call('thread/start', { ...opts, dynamicTools: tools })))
    },
    async fork(threadId, lastTurnId, cwd, model) {
      return session(await server.call('thread/fork', {
        threadId, lastTurnId, excludeTurns: true, cwd, model,
        sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user'
      }))
    },
    async start(turn) {
      const result = await server.call('turn/start', {
        serviceTierForTurn: turn.fast ? 'priority' : undefined,
        collaborationMode: collaboration(turn),
        ...executionPolicy(turn.mode),
        model: turn.model, effort: turn.effort, ...input(turn)
      })
      return result.turn?.id
    },
    async interrupt(threadId, turnId) { await server.call('turn/interrupt', { threadId, turnId }) },
    async steer(turn) { await server.call('turn/steer', { ...input(turn), expectedTurnId: turn.turnId }) },
    async update(threadId, turnId, change: Change) {
      const patch = 'reviewer' in change
        ? { approvalsReviewer: executionPolicy(change.reviewer).approvalsReviewer } : change
      const result = await server.call('turn/settings/update', { threadId, turnId, ...patch })
      return result?.status === 'applied'
    },
    async prepareGoal(threadId, options) {
      await server.call('thread/settings/update', {
        threadId, ...executionPolicy(options.mode), model: options.model, effort: options.effort,
        collaborationMode: collaboration(options)
      })
    },
    async goal(threadId, objective) {
      const params = { threadId, origin: 'user' }
      if (objective === null) {
        await server.call('thread/goal/clear', params)
        return
      }
      const result = await server.call('thread/goal/set', { ...params, objective, status: 'active' })
      return result.goal
    }
  }
}

// The multiplier comes from the catalog and varies by model. Do not infer
// availability or a speed promise from a particular model's display name.
function fastSpeed(m: Json) {
  const tier = m.serviceTiers?.find((t: Json) => t.id === 'priority')
  if (!tier && (m.serviceTiers != null || !m.additionalSpeedTiers?.includes('fast'))) return
  const multiplier = tier?.description?.match(/(\d+(?:\.\d+)?)\s*(?:x|×|倍)/i)?.[1]
  return multiplier ? multiplier + ' 倍速度' : '快速模式'
}

// Fetch the provider's advertised options instead of hardcoding a model from the mockup.
export async function codexModels(client: Server): Promise<Model[]> {
  const result = await client.call('model/list', { limit: 100 })
  return result.data
    .filter((m: Json) => !m.hidden)
    .map((m: Json) => ({
      id: m.model,
      isDefault: m.isDefault,
      audio: Array.isArray(m.inputModalities) && m.inputModalities.includes('audio'),
      // Keep the provider ID intact when formatting the display name.
      label: (m.displayName || m.model).replace(/^(GPT-[0-9.]+)-(?=[A-Za-z])/, '$1 '),
      fastSpeed: fastSpeed(m),
      defaultEffort: m.defaultReasoningEffort,
      efforts: m.supportedReasoningEfforts.map((e: Json) => e.reasoningEffort)
    }))
}
