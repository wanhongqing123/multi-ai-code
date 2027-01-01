import { CheckIcon, ChevronRightIcon } from '@primer/octicons-react'
import type { Action, AgentId, Snapshot } from '../../electron/studio/types'
import logo from '../../build/icon.svg'
import codex from './codex.svg'
import google from './antigravity.svg'
import './agents.css'

const providers = ['codex', 'antigravity'] as const
const labels = { codex: 'Codex', antigravity: 'Antigravity' }

export function AgentMark({ id }: { id: AgentId }) {
  return (
    <span className={'agent-mark ' + id} title={labels[id]}>
      <img src={id === 'codex' ? codex : google} alt="" />
    </span>
  )
}

export function AgentLink({ count, manage }: { count: number; manage(): void }) {
  return (
    <button className="agent-link" onClick={manage}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="4" y="7" width="16" height="13" rx="4" />
        <path d="M12 4v3M8.5 12v3m7-3v3M1.5 11v5m21-5v5" />
        <circle cx="12" cy="3" r="1" />
      </svg>
      编程助手
      <small className={'push agent-state' + (count ? ' online' : '')}>{count ? count + ' 个在线' : '未连接'}</small>
      <ChevronRightIcon />
    </button>
  )
}

type Props = { s: Snapshot; run(action: Action): Promise<string | undefined> }

// The same status drives both surfaces. Opening a disconnected card starts
// its own login, without closing the dialog or changing a running session.
function card(s: Snapshot, id: AgentId, run: Props['run']) {
  const g = id === 'antigravity'
  const phase = g ? s.google?.phase : s.codex
  const online = !!s.agents?.some(a => a.id === id)
  const downloading = phase === 'downloading'
  const cancel = phase === 'authorizing' || downloading || (g && phase === 'checking')
  // Discovery is read-only. Do not offer installation until it completes.
  const detecting = phase === 'detecting'
  const disabled = detecting || phase === 'unsupported' || (!g && phase === 'checking')
  const install = g && !s.google?.installed
  const error = online ? undefined : g ? s.google?.error : s.problem
  const action = detecting ? '检测中…' : cancel ? '取消' : disabled ?
    (g ? '暂不支持' : '连接中…') : install ? '安装并连接' : '连接'
  const hint = phase === 'authorizing' ? '浏览器登录中' : downloading ? '下载中' : ''
  const vendor = g ? 'Google' + (install && s.google?.size ? ' · ' + s.google.size : '') : 'OpenAI'
  const progress = downloading ? s.google?.progress : undefined
  const subtitle = phase === 'authorizing' ? '请在浏览器中登录' : phase === 'checking' ? '正在连接…' :
    downloading ? '下载中' + (progress == null ? '…' : ' ' + progress + '%') : error || vendor
  const connect = () => {
    if (g) return run({ type: cancel ? 'googleCancel' : 'googleConnect' })
    return run({ type: cancel ? 'cancelModelLogin' : phase === 'disconnected' ? 'reconnect' : 'modelLogin' })
  }
  return { online, disabled, connect, action, subtitle, downloading, progress, error, hint, cancel }
}

export function AgentHub({ s, run, back }: Props & { back?: () => void }) {
  const connected = !!s.agents?.length
  return (
    <section className="agent-hub scroll">
      <div>
        <img width={56} height={56} src={logo} alt="" />
        <h2>{connected ? '编程助手' : '连接编程助手'}</h2>
        {providers.map(id => {
          const c = card(s, id, run)
          return (
            <div key={id} className="agent-tile row">
              <AgentMark id={id} />
              <div aria-live="polite">
                <b>{labels[id]}</b>
                <small className={c.error ? 'warning' : ''}>{c.subtitle}</small>
                {c.downloading && <progress value={c.progress} max={100} />}
              </div>
              {c.online ? <span className="push row"><CheckIcon />已连接</span> :
                <button className="push" disabled={c.disabled} onClick={c.connect}>{c.action}</button>}
            </div>
          )
        })}
        {back && <div className="agent-return row"><button onClick={back}>返回会话</button></div>}
      </div>
    </section>
  )
}

export function AgentChoices({ s, run, agent, choose }: Props & { agent: AgentId; choose(id: AgentId): void }) {
  return (
    <div className="agent-choices" role="group" aria-label="编程助手">
      {providers.map(id => {
        const c = card(s, id, run)
        const selected = c.online && agent === id
        return (
          <button key={id} type="button" aria-pressed={selected} disabled={c.disabled}
            title={c.subtitle} onClick={() => {
              // Continue with the requested provider once it finishes login.
              if (!c.cancel) choose(id)
              if (!c.online) void c.connect()
            }}>
            <AgentMark id={id} />
            <span>
              <b>{labels[id]}</b>
              {c.online ? <small className="agent-state online">已连接</small> :
                <small>
                  {c.error ? '失败 · 重试' : c.hint ? (c.progress == null ? c.hint : c.progress + '%') + ' · ' : ''}
                  {!c.error && c.action}
                </small>}
            </span>
            {c.online && <span className="choice-tick push">{selected && <CheckIcon />}</span>}
          </button>
        )
      })}
    </div>
  )
}
