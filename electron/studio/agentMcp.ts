import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AgentEvent } from './agent'
import type { Json } from './codex'
import { communicationTools } from './protocol'

// Only the transport differs from native dynamic tools. The host supplies
// the current turn, never accepting routing information from MCP metadata.
type Turn = { events: AgentEvent; threadId: string; turnId: string }
export type ToolSession = { turn?: Turn }
const catalog = communicationTools.map(({ name, description, inputSchema }) => ({
  name, inputSchema, description: name === 'studio_send_file'
    ? 'Send a workspace file or image to the owner’s MaiChat on explicit request. Use a workspace-relative name.'
    : description
}))
const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const failure = (text: string) => ({ isError: true, content: [{ type: 'text', text }] })

async function invoke(turn: Turn | undefined, params: Json) {
  if (!turn) return failure('当前没有可用的任务')
  const tool = catalog.find(x => x.name === params?.name)
  const args = params?.arguments ?? {}
  // The portable catalog currently has only required string inputs.
  // Do not forward arbitrary envelope fields or additional recipients.
  if (!tool || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(k => !Object.hasOwn(tool.inputSchema.properties, k)) ||
      tool.inputSchema.required?.some(k => typeof args[k] !== 'string')) return failure('无效的通信工具或参数')
  const { threadId, turnId, events } = turn
  return new Promise(resolve => {
    events('item/tool/call', { threadId, turnId, tool: tool.name, arguments: args }, (value, unsupported) => {
      const result = value as Json
      if (unsupported || !result?.contentItems) return resolve(failure('当前任务已失效'))
      resolve({ isError: !result.success, content: result.contentItems.map((item: Json) =>
        ({ type: 'text', text: item.text })) })
    }, randomUUID())
  })
}

// Stateless Streamable HTTP for ACP and other MCP-capable agents. One
// loopback listener per runtime, with a private header per native session.
// No credentials in paths, persisted config, chat text or tool results.
export class AgentMcp {
  private sessions = new Map<string, ToolSession>()
  private server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void this.respond(req, res).catch(() => res.destroy())
  })
  private ready?: Promise<void>
  private host = ''
  private closed = false

  private async listen() {
    this.server.listen(0, '127.0.0.1')
    await once(this.server, 'listening')
    const address = this.server.address()
    if (this.closed || !address || typeof address === 'string') {
      this.server.close()
      throw Error('通信服务已关闭')
    }
    this.host = '127.0.0.1:' + address.port
    this.server.unref()
  }

  async register() {
    if (this.closed) throw Error('通信服务已关闭')
    await (this.ready ??= this.listen())
    if (this.closed) throw Error('通信服务已关闭')
    const value = 'Bearer ' + randomUUID()
    const session: ToolSession = {}
    this.sessions.set(value, session)
    const config = { type: 'http', name: 'maistudio', url: 'http://' + this.host + '/mcp',
      headers: [{ name: 'Authorization', value }] }
    return { config, session, revoke: () => this.sessions.delete(value) }
  }

  close() {
    this.closed = true
    this.sessions.clear()
    this.server.close()
    this.server.closeAllConnections()
  }

  private async respond(req: IncomingMessage, res: ServerResponse) {
    const key = req.headers.authorization ?? ''
    const session = this.sessions.get(key)
    if (!session || req.headers.host !== this.host || req.headers.origin != null || req.url !== '/mcp')
      return res.writeHead(403).end()
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return res.writeHead(415).end()
    const turn = session.turn
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > 3 * 1024 * 1024) return res.writeHead(413).end()
      chunks.push(chunk)
    }
    let msg: Json
    try { msg = JSON.parse(Buffer.concat(chunks).toString()) } catch { return res.writeHead(400).end() }
    if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return res.writeHead(400).end()
    const { method, id, params } = msg
    if (id == null && method.startsWith('notifications/')) return res.writeHead(202).end()
    if (typeof id !== 'string' && typeof id !== 'number') return res.writeHead(400).end()
    const send = (data: Json) => res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, ...data }))
    if (method === 'initialize') return send({ result: {
      protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'maistudio', version: '1.0.0' }
    } })
    if (method === 'ping') return send({ result: {} })
    if (method === 'tools/list') return send({ result: { tools: catalog } })
    if (method !== 'tools/call') return send({ error: { code: -32601, message: 'Method not found' } })
    // A slow upload may span cancellation, logout or a subsequent turn.
    const current = this.sessions.get(key) === session && turn === session.turn && !res.destroyed
    return send({ result: await invoke(current ? turn : undefined, params) })
  }
}
