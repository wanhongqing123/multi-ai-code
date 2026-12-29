// Business code gets an authenticated directory, never a provider credential.
// The opaque transport key is persisted with each queued frame to prevent
// silent cross-provider retries after a restart.
import type { IncomingFile, OutgoingFile } from './phoneFiles'
import type { Packet } from './protocol'
import type { OwnerProfile } from './types'

export interface WorkstationDirectory {
  self: string
  human: string
  peers: Record<string, string>
  expires: number
  transport: string
  grant_id?: string
  grants?: Record<string, string>
}

export interface WorkstationIdentity {
  owner: string
  device: string
  im?: WorkstationDirectory
}

export interface WorkstationEvents {
  // Commands and edits share the same grant-scoped, read-only request.
  readDetail?(target: import('./commandDetails').CommandTarget): import('./commandDetails').ToolDetail | undefined
  online(ready: boolean): void
  expired(): void
  roster(peers: Record<string, string>, grants?: Record<string, string>): void
  profile(value: OwnerProfile): void
  // Resolve after storage to ACK this item. Reject to defer just this item
  // when supported. Native push providers do not synthesize server ACKs.
  receive(sender: string, wire: string, file?: IncomingFile): void | Promise<void>
}

export interface WorkstationSubscription {
  // The same v1 frames carry list/end, input, receipts, progress and results.
  send(user: string, data: string): Promise<void>
  sendText?(packet: Packet, epoch: string): Promise<void>
  sendFile?(file: OutgoingFile): Promise<void>
  close(): void
}

export interface WorkstationChannel {
  readonly identity: WorkstationIdentity
  subscribe(events: WorkstationEvents): WorkstationSubscription
}
