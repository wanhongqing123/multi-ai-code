import { deliveryLog } from './deliveryLog'
// Only the main process loads the in-tree Node-API bridge. SDK handles and
// the short-lived workstation grant never cross IPC. Files remain host-owned.
import type { WorkstationEvents } from './workstation'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { MaiGrant } from './auth'
import type { Json } from './codex'
import { mediaStore } from './maiimFiles'
import { DeliveryRejected, type Address } from './protocol'
import { MaiImSession, sessionOptions, type SessionBinding, type SessionEvent, type StudioReply } from './maiimSession'

interface Binding extends SessionBinding {
  create(config: string): object
  call(handle: object, action: string): string
  close(handle: object): void
}
// The epoch is the destination grant supplied by the authenticated roster.
// The native core resolves this address and creates the v1 input frame.
export type SessionRoute = { to: Address & { epoch: string }; source_session: string }
export type Request = (url: string, init: RequestInit) => Promise<Response>
const requireNode = createRequire(import.meta.url)
function binding(): Binding {
  // Never load native code from the working directory of a packaged app.
  const app = process.type === 'browser' ? requireNode('electron').app : undefined
  const location = app?.isPackaged
    ? join(process.resourcesPath, 'maiim')
    : join(
        app?.getAppPath() ?? process.cwd(),
        '.cache/maistudio/maiim-sdk',
        process.platform + '-' + process.arch
      )
  return requireNode(join(location, 'maiim.node'))
}

// Execute only the platform requests issued by this instance. A ticket is
// completed exactly once even on a failed transfer. The SDK drives all
// multi-step operations (including signed uploads and downloads).
export function openMaiIM(
  origin: string,
  device: string,
  im: MaiGrant,
  request: Request,
  expire: () => void,
  notify: (event: SessionEvent) => void,
  readCommand?: WorkstationEvents['readCommand']
) {
  const sdk = binding()
  const settings = sessionOptions(origin, url => requireNode('electron').session.defaultSession.resolveProxy(url))
  const session = settings ? new MaiImSession(sdk, settings, im.token, notify) : undefined
  const url = new URL(origin)
  const loopback_port = url.protocol === 'http:' ? Number(url.port) : undefined
  const { self, human, peers, expires, grant_id, grants } = im
  const handle = sdk.create(
    JSON.stringify({ device, self, human, peers, expires, loopback_port, grant_id, grants })
  )
  const controller = new AbortController()
  const signal = controller.signal
  const media = mediaStore(origin, signal, request)
  function call(op: Json, packet?: Json, stage?: string): Json {
    if (signal.aborted) throw Error('MaiIM 已关闭')
    let reply: Json
    try { reply = JSON.parse(sdk.call(handle, JSON.stringify(op))) }
    catch (error) {
      deliveryLog('bridge_failed', { op: stage ?? op.op, packet: packet ?? op.message?.frame ?? op.frame })
      throw error
    }
    if (!reply.ok) deliveryLog('sdk_failed', {
      op: stage ?? op.op, packet: packet ?? op.message?.frame ?? op.frame, code: reply.error,
      unknown: reply.outcome_unknown, status: op.status
    })
    // A roster for a different grant is rejected by the shared SDK. Stop
    // the old instance just as for a 401 response, without reusing its tickets.
    if (!reply.ok && reply.error === 'expired') expire()
    if (!reply.ok && reply.error === 'refresh_roster') throw new DeliveryRejected('目标授权已变更')
    if (!reply.ok) throw Error('MaiIM 操作失败')
    return reply
  }
  // A production connection never falls back to the workstation HTTP API.
  // Only the isolated loopback simulator can omit the native gateway.
  async function post(path: string, body: Json): Promise<StudioReply> {
    if (session) return session.post(path, body)
    const res = await request(origin + '/v1/auth/studio/maiim/' + path, {
      method: 'POST', credentials: 'omit', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + im.token },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(path === 'detail-reply' ? 6000 : 15000)])
    })
    return { status: res.status, body: res.ok ? await res.json() : undefined }
  }

  // Detail requests ride the existing poll. They are never passed to
  // mailbox dispatch, and their response cannot start a model turn.
  async function answer(query: Json) {
    if (!readCommand || !im.grant_id || query.grant !== im.grant_id || query.device !== device ||
        typeof query.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(query.requestId) ||
        ![query.session, query.turn, query.item].every(x => typeof x === 'string' && x.length <= 96)) return
    const value = readCommand({
      device, grant: im.grant_id, session: query.session, turn: query.turn, item: query.item
    })
    const reply = await post('detail-reply', { requestId: query.requestId, detail: value ?? null })
    if (reply.status === 401 && !signal.aborted) expire()
  }
  async function run(op: Json, bytes?: Buffer) {
    let step = call(op)
    let received: Buffer | undefined
    while (step.request) {
      const { method, path, url, headers, body } = step.request
      const start = performance.now()
      const packet = op.message?.frame ?? body?.frame
      let status = 0,
        size: number | undefined,
        response: Json | undefined
      try {
        if (method === 'POST' && /^(roster|poll|ack|defer|send|upload|download)$/.test(path)) {
          const result = await post(path, path === 'poll' && readCommand ? { ...body, detail_version: 1 } : body ?? {})
          status = result.status
          response = result.body
          if (path === 'poll' && response?.detail_request && !signal.aborted) {
            const query = response.detail_request
            delete response.detail_request
            void answer(query).catch(() => deliveryLog('detail_failed')) // a detail timeout cannot delay normal ACKs
          }
        } else if (method === 'PUT' && bytes) {
          await media.put({ upload_url: url, upload_headers: headers }, bytes)
          size = bytes.length
          status = 200
        } else if (method === 'GET' && op.op === 'download') {
          received = await media.get(url, op.message.attachment)
          size = received.length
          status = 200
        }
      } catch {
        // Do not propagate URLs, header contents or lower-level diagnostics.
        status = 0
      }
      try {
        if (status !== 200 || (path !== 'roster' && path !== 'poll')) deliveryLog('completion', {
          packet, op: path ?? method, status, receipt: response?.id, ms: Math.round(performance.now() - start)
        })
        step = call({ op: 'complete', ticket: step.ticket, status, body: response, size }, packet, path ?? method)
      } catch (error) {
        if (method === 'POST' && status === 401) expire()
        if ((path === 'send' || path === 'upload') && [400, 403, 404, 409, 410, 413, 422].includes(status))
          throw new DeliveryRejected('消息未获接收')
        throw error
      }
    }
    return { result: step.result as Json, received }
  }
  return {
    run,
    session,
    createText(sessionRoute: SessionRoute, id: string, text: string) {
      return call({ op: 'create', sessionRoute, id, text }).message as Json
    },
    create(frame: Json, attachment?: Json) {
      return call({ op: 'create', frame, attachment }).message as Json
    },
    close() {
      if (signal.aborted) return
      controller.abort()
      session?.close()
      sdk.close(handle)
    }
  }
}
