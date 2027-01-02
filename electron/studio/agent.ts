import type { SessionSettings, SettingKey } from './types'
import type { listAdditions, prepareExtras } from './additions'
import { agentOf, type AgentId, type ApprovalMode, type Model, type Thread } from './types'

export type AgentEvent = (method: string, data: Record<string, any>,
  reply?: (value: unknown, unsupported?: boolean) => void, requestId?: string | number) => void
type Session = { id: string; modelLabel?: string; model?: string; effort?: string; parent?: string }
type Options = { model?: string; effort?: string; mode: ApprovalMode; resetPlan?: boolean }
type Input = {
  threadId: string
  messageId: string
  text: string
  parts?: ReturnType<typeof prepareExtras>['parts']
}
export type Steer = Input & { turnId: string }
export type Turn = Input & Options & { planning: boolean; fast: boolean }
export type Change = { reviewer: ApprovalMode } | { model: string; effort?: string; serviceTier?: string | null }

// One runtime per authenticated provider and workspace. Optional operations
// are capabilities. A missing steer always means queue for the next turn.
export interface AgentRuntime {
  readonly id: AgentId
  // ACP advertises audio per connection, while Codex reports it per model.
  readonly audio?: boolean
  models?(): Promise<Model[]>
  close(): void
  open(session: { cwd: string; model?: string; threadId?: string }): Promise<Session>
  start(input: Turn): Promise<string>
  interrupt(threadId: string, turnId: string): Promise<void>
  // Some providers acknowledge a steer only at turn end. Persist its
  // receipt in the background so the composer stays available meanwhile.
  readonly deferredSteer?: boolean
  // A cancelling turn may still be draining its pending replies.
  acceptsSteer?(threadId: string, turnId: string): boolean
  steer?(input: Steer): Promise<void>
  // Session-scoped providers can change the available choices after each selection.
  settings?(threadId: string): SessionSettings | undefined
  setSetting?(threadId: string, key: SettingKey, value: string): Promise<void>
  readonly tipOnly?: boolean
  fork?(parent: string, turn: string, cwd: string, model?: string): Promise<Session>
  update?(threadId: string, turnId: string, change: Change): Promise<boolean>
  additions?(cwd: string): ReturnType<typeof listAdditions>
  prepareGoal?(threadId: string, options: Options): Promise<void>
  goal?(threadId: string, objective: string | null): Promise<Thread['goal']>
  plans?: boolean
}

// Reattaching even the same process creates a new generation. Neither stale
// RPC replies nor cached native sessions can cross that boundary.
export class AgentConnection {
  readonly loaded = new Map<string, Promise<void>>()
  readonly starting = new Set<string>()
  constructor(readonly runtime: AgentRuntime, public catalogReady?: Promise<void>) {}
}

export class AgentRegistry {
  private connections = new Map<AgentId, AgentConnection>()
  private catalogs = new Map<AgentId, Model[]>()
  get(id: AgentId) { return this.connections.get(id) }
  forThread(t: Thread) { return this.get(agentOf(t)) }
  models(id: AgentId) { return this.catalogs.get(id) ?? [] }
  setModels(id: AgentId, models: Model[]) { this.catalogs.set(id, models) }
  get ids() { return [...this.connections.keys()] }
  attach(runtime: AgentRuntime, ready?: Promise<void>) {
    if (this.get(runtime.id)) throw Error('助手已连接')
    const connection = new AgentConnection(runtime, ready)
    this.connections.set(runtime.id, connection)
    return connection
  }
  detach(id: AgentId) {
    this.connections.delete(id)
    this.catalogs.delete(id)
  }
  close() {
    const old = [...this.connections.values()]
    this.connections.clear()
    this.catalogs.clear()
    for (const connection of old) connection.runtime.close()
  }
}
