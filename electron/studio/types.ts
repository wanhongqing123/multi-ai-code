// Only plain presentation data crosses the sandbox. Login secrets, IM keys,
// native filesystem access and Codex RPC handles stay in the main process.
export type Status =
  | 'idle'
  | 'starting'
  | 'running'
  | 'approval'
  | 'question'
  | 'completed'
  | 'failed'
  | 'interrupted'
export type CatalogEntry = { key: string; label: string; description: string }
// Heavy image and audio data stays in drafts and RPC input, never workspace snapshots.
export type Attachment = { kind: 'image' | 'audio' | 'folder' | 'file'; name: string; path?: string; size?: number }
export type Picked = Attachment & { url?: string }
export type Extras = { files?: Picked[]; selection?: string; plan?: boolean; sketch?: string }
export type CommandAction =
  | { type: 'read'; name: string; path: string }
  | { type: 'search'; query?: string | null; path?: string | null }
  | { type: 'listFiles'; path?: string | null }
  | { type: 'unknown' }
export type ScheduleSpec = {
  name: string
  prompt: string
  time: string
  // Fixed elapsed intervals and calendar dates are mutually exclusive.
  // Old definitions have neither field and continue to use ISO weekdays.
  intervalMinutes?: number
  monthDay?: number
  // ISO weekdays (Monday = 1). The timezone belongs to the schedule, not the viewer.
  days: number[]
  timeZone: string
}
export type Schedule = ScheduleSpec & {
  id: string
  nextRun: number | null
  lastRun?: number
  lastStatus?: Status | 'queued'
}
export type ScheduleRequest =
  | ({ operation: 'create' } & ScheduleSpec)
  | ({ operation: 'update'; scheduleId: string } & ScheduleSpec)
  | { operation: 'pause' | 'resume' | 'delete' | 'run'; scheduleId: string }

export type Item = {
  source?: 'local' | 'im' | 'peer' | AgentId | 'system' | 'schedule'
  jobId?: string
  turnId?: string
  phase?: string
  scheduleId?: string
  scheduledFor?: number
  link?: { device: string; session: string; direction: 'in' | 'out'; packetId: string; replyTo?: string }
  labels?: string[]
  attachments?: Attachment[]
  // The image lives under this native thread. Only its reference and
  // server delivery state belong in the UI snapshot, never the encoded file.
  generated?: { name: string; delivery?: 'queued' | 'accepted' | 'failed' }
  sketch?: boolean
  id: string
  kind: 'user' | 'assistant' | 'command' | 'diff' | 'tool' | 'note' | 'error' | 'peer' | 'plan' | 'schedule'
  text: string
  title?: string
  timestamp?: number
  commandActions?: CommandAction[]
  durationMs?: number
  turnDurationMs?: number
  step?: string
  paths?: string[]
  // Structured patches store the immutable body in text. Legacy diff rows
  // have no file field and retain their original path-prefixed presentation.
  file?: import('../conversation/MaiConversationWire').StudioFileChange
  truncated?: boolean
  // Opaque binding of a published file to its original detail query.
  fileRef?: string
  status?: string
}
export type Question = {
  id: string
  question: string
  options?: { label: string; description?: string }[] | null
  isSecret?: boolean
}
// Approval details stay separate from the trusted action label. Shell text
// and paths may contain newlines and must not be parsed out of a display string.
export type Prompt = {
  id: string
  label: string
  questions?: Question[]
  approval?: {
    schedule?: ScheduleSpec
    confirmLabel?: string
    command?: string
    cwd?: string
    reason?: string
    networkHost?: string
    grantRoot?: string
  }
}
export type Model = {
  audio?: boolean
  id: string
  label: string
  efforts: string[]
  fastSpeed?: string
  defaultEffort: string
  isDefault?: boolean
}
export type WeeklyQuota = { remaining: number; resetsAt?: number }
export type ApprovalMode = 'ask' | 'review' | 'full'
// UI-only description of the local session policy and active job origin.
export type ApprovalSelection = {
  mode: ApprovalMode
  next?: ApprovalMode
  switching?: boolean
  source?: 'im' | 'peer' | 'schedule'
}
export type ModelChange = 'switching' | 'next'
// Absent on historical Codex sessions. The host fixes this binding at creation.
export type AgentId = 'codex' | 'antigravity'
// A missing field is the pre-provider schema. Never interpret an unfamiliar
// explicit value as permission to send the transcript to another provider.
export function agentOf(t: Pick<Thread, 'agent'>): AgentId {
  return t.agent === undefined ? 'codex' : t.agent
}
export type Thread = {
  agent?: AgentId
  id: string
  name: string
  cwd: string
  project: string
  threadId?: string
  // Local parent and cutoff are for attribution and inherited image access.
  forkedFrom?: { id: string; message: string }
  // Read-only model name from the provider. Never send it as a model ID.
  modelLabel?: string
  model?: string
  effort?: string
  fast?: boolean
  context?: number
  plan?: Array<{ step: string; status: string }>
  resetPlan?: boolean
  goal?: { objective: string; status: string }
  task: string
  // Local lifecycle boundaries for the latest running or finished job.
  // Tool rows remain the sole source of counts. Older sessions lack this field.
  run?: { jobId: string; startedAt: number; durationMs?: number }
  updated: number
  status: Status
  items: Item[]
  prompts: Prompt[]
  schedules?: Schedule[]
}
export type Contact = { device: string; id: string; name: string }
// Only allowlisted categories and HTTP status codes cross the login boundary.
export type LoginFailure =
  | 'network'
  | 'timeout'
  | 'authorization'
  | 'rate'
  | 'upgrade'
  | 'serviceVersion'
  | 'im'
  | 'service'
  | 'invalid'
export type Login = {
  reason?: LoginFailure
  httpStatus?: number
  localAllowed?: boolean
  status: 'offline' | 'pending' | 'scanned' | 'expired' | 'denied' | 'failed'
    | 'recovering' | 'signedOut' | 'sessionExpired'
  png?: string
  code?: string
}
export type CodexPhase = 'checking' | 'required' | 'authorizing' | 'ready' | 'disconnected'
// Display-only MaiChat owner data, never the device account or the Codex identity.
export type OwnerProfile = { nickname?: string; avatar?: string }
// Local presentation state, scoped to one uninterrupted retry episode.
export type RetryStatus = { since: number } & (
  | { phase: 'stream' | 'busy'; attempt: number; limit: number }
  | { phase: 'network'; waits: number }
  | { phase: 'https' | 'unknown' }
)
export type GoogleStatus = {
  phase: 'idle' | 'detecting' | 'checking' | 'downloading' | 'authorizing' | 'ready' | 'unsupported'
  installed: boolean
  progress?: number
  size?: string
  error?: string
}
// Native settings are scoped to a live session. Never restore an old list
// (especially permission choices) from the persisted conversation.
export type SettingKey = 'model' | 'effort' | 'mode'
export type SessionSelect = { current: string; options: { value: string; name: string }[] }
export type SessionSettings = Partial<Record<SettingKey, SessionSelect>> & { context?: number }
export type Snapshot = {
  settings?: Record<string, SessionSettings | undefined>
  google?: GoogleStatus
  fullScreen: boolean
  codexHome?: string
  weekly?: WeeklyQuota
  // Order and eligible target are computed from live jobs, not message dates.
  queues?: Record<string, { message: string; target?: string }[]>
  approvals?: Record<string, ApprovalSelection>
  modelChanges?: Record<string, ModelChange | undefined>
  deviceName: string
  login?: Login
  account?: string
  ownerProfile?: OwnerProfile
  device?: string
  models?: Model[]
  agents?: {
    id: AgentId; audio?: boolean; sessionSettings?: boolean; tipOnly?: boolean
    models: Model[]; fork: boolean; plans: boolean; goals: boolean }[]
  connected?: boolean
  retrying?: Record<string, RetryStatus>
  codex: CodexPhase
  problem?: string
  threads: Thread[]
  contacts: Contact[]
}
export type Action =
  | {
      type:
        | 'qr'
        | 'local'
        | 'logout'
        | 'cancelModelLogin'
        | 'modelLogin'
        | 'googleConnect'
        | 'googleCancel'
        | 'workspace'
        | 'snapshot'
        | 'reconnect'
        | 'openCodexHome'
        | 'refreshQuota'
    }
  | { type: 'openReplyLink'; url: string }
  | { type: 'replyFile'; id: string; message: string; href: string; operation: 'preview' | 'open' | 'share' }
  | { type: 'fork'; id: string; message: string }
  | { type: 'create'; name: string; cwd: string; agent?: AgentId }
  | { type: 'configure'; id: string; model: string; effort: string; fast?: boolean }
  | { type: 'approvalMode'; id: string; mode: ApprovalMode }
  | { type: 'rename'; id: string; name: string }
  | { type: 'input'; id: string; text: string; extras?: Extras }
  | { type: 'schedule'; id: string; request: ScheduleRequest }
  | { type: 'goal'; id: string; objective: string | null }
  | { type: 'saveSkill'; id: string; name: string; description: string; steps: string }
  | { type: 'catalog'; id: string }
  | { type: 'audio'; id: string; message: string; index: number }
  | { type: 'picture'; id: string; message: string; index: number }
  | { type: 'captureWindow'; id: string }
  | { type: 'sharePhone'; id: string }
  | { type: 'sketch'; id: string; message: string }
  | { type: 'reference'; id: string; folder?: boolean }
  | { type: 'agentSetting'; id: string; key?: SettingKey; value?: string }
  | { type: 'prepare'; id: string }
  | { type: 'branch'; id: string }
  | { type: 'queue'; id: string; message: string; operation: 'up' | 'down' | 'steer' | 'cancel'; target?: string }
  | { type: 'stop'; id: string }
  | {
      type: 'reply'; id: string; prompt: string; allow: boolean
      schedule?: ScheduleSpec; answers?: Record<string, string>
    }
  | { type: 'send'; id: string; contact: Contact; text: string }
export interface StudioApi {
  filePath(file: File): string
  invoke(action: Action): Promise<string | undefined>
  watch(listener: (s: Snapshot) => void): () => void
}
