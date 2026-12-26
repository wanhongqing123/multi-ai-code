// Main-process composition only. Both QR negotiation and provider selection
// use the same immutable startup choice. No second delivery on failure.
import { randomUUID } from 'node:crypto'
import type { Identity } from './auth'
import { connectMaiIm } from './maiim'
import { connectTencent } from './relay'
import type { WorkstationChannel, WorkstationDirectory } from './workstation'

export type WorkstationRoute = 'maiim' | 'tencent'

export function startupRoute(value?: string): WorkstationRoute {
  if (!value || value === 'maiim') return 'maiim'
  if (value === 'tencent') return value
  throw Error('MAISTUDIO_IM_TRANSPORT 仅支持 maiim 或 tencent')
}

export function workstation(
  route: WorkstationRoute,
  origin: string,
  { device, owner, im }: Identity,
  root: string,
  request: (url: string, init: RequestInit) => Promise<Response>
): WorkstationChannel {
  if (!im || im.transport !== route || im.expires <= Date.now()) throw Error('工作站授权不匹配')
  const { self, human, peers, expires, grant_id, grants, transport } = im
  const directory: WorkstationDirectory = { self, human, peers, expires, grant_id, grants, transport }
  // Legacy claims have no public grant ID. A local epoch prevents replay
  // of unsent work after a new scan. It never goes on the wire.
  if (transport === 'tencent') directory.grant_id = randomUUID()
  return {
    identity: { owner, device, im: directory },
    subscribe(events) {
      if (im.transport === 'tencent') return connectTencent(im, root, events)
      return connectMaiIm(
        origin,
        device,
        im,
        root,
        {
          ...events,
          roster(peers) {
            // A roster callback may synchronously request a newly listed catalog.
            im.peers = peers
            events.roster(peers, im.grants)
          }
        },
        request
      )
    }
  }
}
