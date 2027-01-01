import { agentOf } from '../../electron/studio/types'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { forkPoints } from '../../electron/studio/fork'
import { ReplyMarkdown } from './ReplyMarkdown'
import {
  AppsIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitBranchIcon,
  KebabHorizontalIcon,
  FileDirectoryIcon,
  FileDirectoryOpenFillIcon,
  SignOutIcon,
  MentionIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  PeopleIcon,
  TerminalIcon,
  FileDiffIcon,
  XIcon,
  CheckIcon
} from '@primer/octicons-react'
import type {
  Action,
  Contact,
  Item,
  Picked,
  Prompt,
  RetryStatus,
  Snapshot,
  Status,
  StudioApi,
  Thread
} from '../../electron/studio/types'
import './studio.css'
import { AgentMark, AgentLink, AgentHub, AgentChoices } from './Agents'
import { WeeklyUsage, ApprovalPicker, ModelPicker, Popup } from './ComposerControls'
import { AddMenu, DraftBar, type DraftTools } from './AddMenu'
import { Voice } from './Voice'
import { Sidebar } from './Sidebar'
import { ComposerResize } from './ComposerResize'
import { Attachments, isFileShare, SharedFiles, Sources, transferred } from './Attachments'
import { studioMediaLimit } from '../../electron/remote-im/attachment'
import { compose, excerpt, QuoteBar, QuoteMenu, type QuoteTarget } from './MessageQuote'
import { MessageRail } from './MessageRail'
import { Schedules, ScheduleCard, ScheduleFields, validDraft } from './Schedules'
import { changedFiles, FileChange, type TranscriptItem } from './FileChange'
import { DeviceIndicator } from './DeviceIndicator'
import { DeliveryStatus, TaskOrigin, TaskQueue } from './TaskQueue'
import { Timeline } from './Activity'
import { replyTime, sameItem, showThinking } from './transcript'
import { LoginPage } from './Login'
import { RetryHint, retryLabel, retryTitle } from './RetryHint'

declare global {
  interface Window {
    studio: StudioApi
  }
}
const labels: Record<Status, string> = {
  idle: '空闲',
  starting: '发送中',
  running: '运行中',
  question: '待回复',
  approval: '待审批',
  completed: '已完成',
  interrupted: '已中断',
  failed: '失败'
}
const active = (t: Thread) => ['starting', 'running', 'approval', 'question'].includes(t.status)
const pending = (t: Thread) => t.prompts.length > 0
const relative = (ts: number) => {
  const m = Math.floor((Date.now() - ts) / 60000)
  return m < 1
    ? '刚刚'
    : m < 60
      ? m + ' 分钟前'
      : m < 1440
        ? Math.floor(m / 60) + ' 小时前'
        : new Date(ts).toLocaleDateString()
}
// Mirror one symbol for the two pane toggles; retain the same target size
// when either pane is collapsed, including macOS native full screen.
function PanelIcon({ right = false }: { right?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <rect x="1.75" y="2.75" width="16.5" height="14.5" rx="3" />
      <path d={right ? 'M13 3v14' : 'M7 3v14'} />
    </svg>
  )
}

function Avatar({ id }: { id: string }) {
  // Stable accents distinguish sessions even after a rename or reorder.
  const hue = [214, 256, 163, 28, 326, 198][Array.from(id).reduce((n, c) => n + c.charCodeAt(0), 0) % 6]
  return (
    <span className="bot" style={{ '--h': hue } as React.CSSProperties}>
      <svg viewBox="0 0 32 32">
        <path stroke="currentColor" strokeWidth="2" d="M16 4v6" />
        <circle cx="16" cy="4" r="2.4" fill="currentColor" />
        <rect x="3" y="8" width="26" height="20" rx="8" fill="currentColor" />
        <rect x="0" y="14" width="32" height="8" rx="3" fill="currentColor" />
        <rect x="6" y="12" width="20" height="12" rx="6" fill="#142249" opacity=".62" />
        <path stroke="white" strokeLinecap="round" strokeWidth="2.5" d="M12 16.6v3m8-3v3" />
      </svg>
    </span>
  )
}
// A missing or broken owner photo falls back to the first visible character.
// This is independent of the robot icons identifying individual sessions.
function AccountAvatar({ name, photo, online }: { name: string; photo?: string; online: boolean }) {
  const [failed, setFailed] = useState(false)
  const initial = Array.from(name.trim())[0]?.toUpperCase() || '?'
  return (
    <span className="account-avatar" aria-hidden="true">
      {photo && !failed ? (
        <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        initial
      )}
      <i className={online ? 'online' : ''} />
    </span>
  )
}
function Modal({ title, close, children, project }: {
  title: string; close: () => void; children: React.ReactNode; project?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog ref={ref} onCancel={close} aria-label={title} className={project ? "new-chat" : undefined}>
      <div className="row">
        {project ? <label htmlFor="project">项目</label> : <h2>{title}</h2>}
        <button className="push" onClick={close} aria-label="关闭">
          <XIcon />
        </button>
      </div>
      {children}
    </dialog>
  )
}
type Run = (a: Action) => Promise<string | undefined>
// Show task status in the header and board. The composer stays clear
// of duplicate status rows, even for sessions with saved timing data.
function StatusView({ t, retry, compact }: { t: Thread; retry?: RetryStatus; compact?: boolean }) {
  const activeRetry = t.status === 'running' && retry
  return (
    <span className={'status ' + t.status} title={activeRetry && compact ? retryTitle(activeRetry) : undefined}>
      <i />
      {!activeRetry ? labels[t.status] : compact ? retryLabel(activeRetry, true) : <RetryHint retry={activeRetry} />}
    </span>
  )
}
// Fetch only the visible session's drawings. Closing a preview must not edit
// the original message or change the draft attached to the composer.
function SentSketch({ id, message }: { id: string; message: string }) {
  const [url, setUrl] = useState<string>()
  const [preview, showPreview] = useState(false)
  useEffect(() => {
    let stale = false
    window.studio
      .invoke({ type: 'sketch', id, message })
      .then((value) => {
        if (!stale) setUrl(value || '')
      })
      .catch(() => {
        if (!stale) setUrl('')
      })
    return () => {
      stale = true
    }
  }, [id, message])
  if (url === '') return <small>草图不可用</small>
  return (
    <>
      <button className="sent-sketch" title="查看草图" disabled={!url} onClick={() => showPreview(true)}>
        <img src={url} alt="草图" />
      </button>
      {preview && (
        <dialog
          className="sketch-preview"
          ref={(el) => {
            if (el && !el.open) el.showModal()
          }}
          aria-label="查看草图"
          onCancel={() => showPreview(false)}
        >
          <img src={url} alt="草图原图" />
          <button aria-label="关闭" onClick={() => showPreview(false)}>
            <XIcon />
          </button>
        </dialog>
      )}
    </>
  )
}
// Only incoming collaboration replies are generated Markdown. Outgoing
// requests and shared file names must keep their literal text and status.
function isPeerReply(item: Item) {
  return item.kind === 'peer' && item.link?.direction !== 'out' && item.source !== 'local'
}

// Fork eligibility can change after a turn ends. Keep the timestamp visible
// independently and avoid reformatting old replies on each workspace update.
const ReplyFooter = React.memo(function ReplyFooter({ message, timestamp, busy, fork }: {
  message: string
  timestamp?: number
  busy: boolean
  fork?: (message: string) => void
}) {
  const time = replyTime(timestamp)
  if (!time && !fork) return null
  return (
    <div className="reply-footer">
      {fork && <ReplyActions message={message} busy={busy} fork={fork} />}
      {time && <time dateTime={time.iso} title={time.title}>{time.label}</time>}
    </div>
  )
})

// Open below the action to keep the selected reply visible, unless
// there is too little space left at the bottom of the conversation.
function ReplyActions({ message, busy, fork }: {
  message: string
  busy: boolean
  fork: (message: string) => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [below, setBelow] = useState(false)
  return (
    <Popup
      title="更多回复操作"
      className={'reply-actions' + (below ? ' below' : '')}
      button={busy ? <i className="spinner" aria-label="正在创建分支" /> : <KebabHorizontalIcon size={16} />}
      disabled={busy}
      triggerRef={ref}
      onOpen={() => {
        const trigger = ref.current
        if (trigger) {
          const bottom = trigger.closest('.stream')?.getBoundingClientRect().bottom ?? window.innerHeight
          setBelow(bottom - trigger.getBoundingClientRect().bottom >= 60)
        }
      }}
    >
      {dismiss => (
        <button onClick={() => { dismiss(); fork(message) }}>
          <GitBranchIcon size={16} />分支到新聊天
        </button>
      )}
    </Popup>
  )
}

const Transcript = React.memo(function Transcript({ item, thread, connected = false, run, position }: {
  position?: number
  item: TranscriptItem
  connected?: boolean
  thread?: string
  run: Run
}) {
  // Incoming inputs have a position in our queue. Outgoing peer receipts
  // describe delivery to another host, not a position on this one.
  const feedback = item.status === '排队中' || item.status === '提交中' ? undefined : item.status
  if (item.kind === 'assistant') {
    const source = thread && (item.source === 'codex' || item.source === 'antigravity')
      && item.status === 'completed'
      ? { id: thread, message: item.id, connected, generated: item.generated } : undefined
    return <ReplyMarkdown text={item.text} run={run} source={source} />
  }
  if (item.kind === 'user')
    return (
      <div
        id={'input-' + item.id}
        title={item.title}
        className={item.sketch || item.attachments?.length ? 'bubble with-sketch' : 'bubble'}
      >
        {thread && <Attachments files={item.attachments} thread={thread} message={item.id} />}
        {item.sketch && thread && <SentSketch id={thread} message={item.id} />}
        {!!item.labels?.length && <span className="sent-tools">{item.labels.join(' · ')}</span>}
        {item.text &&
          (item.sketch || item.attachments?.length ? (
            <span className="caption">{item.text}</span>
          ) : (
            item.text
          ))}
        <DeliveryStatus status={item.status} position={position} />
      </div>
    )
  if (thread && isFileShare(item)) return <SharedFiles item={item} thread={thread} />
  if (item.kind === 'diff' && item.file) return <FileChange item={item} />
  if (item.kind === 'diff' || item.kind === 'plan') {
    // Start collapsed in both views. Native details retains the reader's
    // choice when a new snapshot updates the same message.
    return (
      <details className={item.kind === 'diff' ? 'activity patch' : 'activity'}>
        <summary>
          {item.kind === 'diff' ? <FileDiffIcon /> : <TerminalIcon />}{' '}
          <span className="cut">{item.title}</span>
          {item.status === 'inProgress' ? (
            <i className="spinner" />
          ) : item.status === 'interrupted' ? (
            '结果未确认'
          ) : item.status === 'failed' ? (
            '失败'
          ) : (
            <ChevronRightIcon />
          )}
        </summary>
        {item.kind === 'diff' ? (
          <pre>
            {item.text.split('\n').map((l, i) => (
              <span key={i} className={l.startsWith('+') ? 'added' : l.startsWith('-') ? 'removed' : ''}>
                {l + '\n'}
              </span>
            ))}
          </pre>
        ) : (
          <pre>{item.text || '暂无输出'}</pre>
        )}
      </details>
    )
  }
  return (
    <div className={'note ' + item.kind}>
      {item.title && <b>{item.title}　</b>}
      {isPeerReply(item) ? <ReplyMarkdown text={item.text} run={run} /> : item.text}
      {feedback && <small>{feedback}</small>}
    </div>
  )
}, (a, b) => a.thread === b.thread && a.connected === b.connected && a.run === b.run &&
  a.position === b.position && sameItem(a.item, b.item))

function PromptView({ prompt: p, t, run }: { prompt: Prompt; t: Thread; run: Run }) {
  const [answers, set] = useState<Record<string, string>>({})
  const [editing, edit] = useState(false)
  const [draft, setDraft] = useState(p.approval?.schedule)
  const reply = (allow: boolean) => run({
    type: 'reply', id: t.id, prompt: p.id, allow, answers,
    schedule: allow && editing ? draft : undefined
  })
  // The model's reason is explanatory text, separate from the exact host command.
  if (p.approval) {
    const { command, cwd, reason, networkHost, grantRoot } = p.approval
    return (
      <section className="approval-card" aria-label={p.label}>
        <div className="row approval-title">
          <ShieldCheckIcon size={16} />
          <b>{p.label}</b>
        </div>
        {editing && draft ? (
          <div className="schedule-editor schedule-proposal">
            <ScheduleFields draft={draft} set={setDraft} />
          </div>
        ) : reason && <p>{reason}</p>}
        {draft && <small>仅在当前会话中执行，需保持 MaiStudio 运行并登录。</small>}
        {command && <pre aria-label="待审批命令">{command}</pre>}
        {networkHost && <div>网络目标　{networkHost}</div>}
        {grantRoot && <div>写入范围　{grantRoot}</div>}
        <div className="row approval-actions">
          {cwd && (
            <details className="approval-directory">
              <summary title={cwd}>
                <FileDirectoryIcon size={14} />
                <span className="cut">{cwd.split(/[\\/]/).filter(Boolean).pop() || cwd}</span>
                <ChevronDownIcon size={13} />
              </summary>
              <div>{cwd}</div>
            </details>
          )}
          {draft && <button onClick={() => {
            if (editing) setDraft(p.approval?.schedule)
            edit(!editing)
          }}>{editing ? '撤销编辑' : '编辑任务'}</button>}
          <button className="push" onClick={() => reply(false)}>
            拒绝
          </button>
          <button
            className="approve-once"
            disabled={editing && !!draft && !validDraft(draft)}
            onClick={() => reply(true)}
          >
            {p.approval.confirmLabel || '允许一次'}
          </button>
        </div>
      </section>
    )
  }
  return (
    <div className="prompt">
      <b>{p.label}</b>
      {p.questions?.map((q) => (
        <label key={q.id}>
          {q.question}
          {q.options?.map((o) => (
            <button
              className={answers[q.id] === o.label ? 'selected' : ''}
              key={o.label}
              onClick={() => set({ ...answers, [q.id]: o.label })}
              title={o.description}
            >
              {o.label}
            </button>
          ))}
          <input
            type={q.isSecret ? 'password' : 'text'}
            value={answers[q.id] || ''}
            placeholder="输入回答"
            onChange={(e) => set({ ...answers, [q.id]: e.target.value })}
          />
        </label>
      ))}
      <div className="actions">
        <button onClick={() => reply(false)}>{p.questions ? '取消' : '拒绝'}</button>
        <button
          className="primary"
          disabled={p.questions?.some((q) => !answers[q.id]?.trim())}
          onClick={() => reply(true)}
        >
          {p.questions ? '提交回答' : '允许一次'}
        </button>
      </div>
    </div>
  )
}
function Workspace({ s, run }: { s: Snapshot; run: Run }) {
  // Restore only a local selection in the same account. A new account
  // starts on the workbench even if another profile has active sessions.
  const last = 'studio:last:' + s.account
  const [id, select] = useState(() => {
    const previous = localStorage.getItem(last)
    return s.threads.find(x => x.id === previous)?.id ?? ''
  })
  const [hub, setHub] = useState(() => !id && !s.agents?.length)
  const previous = useRef('')
  const manage = () => {
    if (id) previous.current = id
    select('')
    setHub(true)
  }
  const online = s.agents ?? []
  const [modal, show] = useState(''),
    [query, filter] = useState('')
  const [agent, setAgent] = useState<Thread['agent']>()
  const explicitlyChosen = useRef(false)
  const [name, setName] = useState(''),
    [cwd, setCwd] = useState(''),
    [left, toggle] = useState(true),
    [right, rail] = useState(() => window.innerWidth > 970)
  // Fold the floating inspector when crossing into a narrow window so it
  // cannot cover the input controls. Users can reopen it explicitly.
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 970px)')
    const resized = () => {
      if (narrow.matches) rail(false)
    }
    narrow.addEventListener('change', resized)
    return () => narrow.removeEventListener('change', resized)
  }, [])
  // Attachments and recording boundaries follow the session, just like its draft text.
  const [tools, setTools] = useState<Record<string, DraftTools>>({})
  const draft = tools[id] ?? {}
  const change = (delta: Partial<DraftTools>) =>
    setTools((old) => ({ ...old, [id]: { ...old[id], ...delta } }))
  const [drafts, setDrafts] = useState<Record<string, { text?: string; quote?: string }>>({})
  const [menu, setMenu] = useState<QuoteTarget>()
  const [fold, setFold] = useState<string[]>([])
  const [targets, setTargets] = useState<Record<string, Contact | undefined>>({})
  const [sending, setSending] = useState<Record<string, boolean>>({})
  const peerTrigger = useRef<HTMLButtonElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [editing, edit] = useState('')
  const [schedule, selectSchedule] = useState<string>()
  const stream = useRef<HTMLDivElement>(null)
  const threads = s.threads
  const ownerName = s.ownerProfile?.nickname || s.account || '本地工作区'
  const t = threads.find((r) => r.id === id)
  const currentReady = !!t && online.some(a => a.id === agentOf(t))
  // Never silently switch an explicit choice if a provider disconnects
  // while a project is being selected or its name is being edited.
  const selectedAgent = agent ? online.find(a => a.id === agent)?.id : online[0]?.id
  // Resume just the selected history while the user reads or types. A
  // failure leaves history usable and the next send retries preparation.
  useEffect(() => {
    if (currentReady) void window.studio.invoke({ type: 'prepare', id }).catch(() => {})
  }, [id, currentReady])
  const [branch, setBranch] = useState('')
  useEffect(() => {
    let stale = false
    setBranch('')
    if (currentReady)
      void window.studio
        .invoke({ type: 'branch', id })
        .then((value) => {
          if (!stale) setBranch(value || '')
        })
        .catch(() => {})
    return () => {
      stale = true
    }
  }, [id, t?.status, currentReady])
  const projects = Array.from(new Set(threads.map((x) => x.cwd)))
  const count = threads.filter(pending).length
  const [forking, setForking] = useState<string>()
  // Creating a branch may be slow on a long thread. Do not navigate
  // away from another session that the user opened in the meantime.
  const currentSession = useRef(id)
  currentSession.current = id
  const open = React.useCallback((next: string) => {
    selectSchedule(undefined)
    setHub(false)
    previous.current = ''
    localStorage.setItem(last, next)
    select(next)
    show('')
  }, [last])
  const close = () => show('')
  const pickProject = (dir: string) => {
    setCwd(dir)
    const recent = threads.filter(x => x.cwd === dir).sort((a, b) => b.updated - a.updated)[0]
    if (!explicitlyChosen.current && recent && online.some(a => a.id === agentOf(recent)))
      setAgent(agentOf(recent))
  }
  const create = (dir = '') => {
    setName('')
    explicitlyChosen.current = false
    setAgent(online[0]?.id)
    pickProject(dir)
    show('create')
  }
  const rename = (x: Thread) => {
    setName(x.name)
    edit(x.id)
    show('rename')
  }
  const search = () => {
    filter('')
    show('search')
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || document.querySelector('dialog')) return
      if (e.key === 'k') {
        e.preventDefault()
        search()
      }
      if (e.key === 'n') {
        e.preventDefault()
        create()
      }
    }

    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [id, s.agents, threads])
  const stick = useRef(true)
  useEffect(() => {
    stick.current = true
  }, [id])
  useEffect(() => {
    if (stick.current && stream.current) stream.current.scrollTop = stream.current.scrollHeight
  }, [id, t?.items.length, t?.items.at(-1)?.text, t?.prompts.length])
  // Lazy reply images change layout after the message snapshot. Follow
  // that growth only while the reader is already at the bottom.
  useEffect(() => {
    const panel = stream.current
    const article = panel?.querySelector('article')
    if (!panel || !article) return
    const observer = new ResizeObserver(() => {
      if (stick.current) panel.scrollTop = panel.scrollHeight
    })
    observer.observe(article)
    return () => observer.disconnect()
  }, [id])
  // An absent provider field denotes an existing Codex session. Never borrow
  // the first available catalog when a bound assistant goes offline.
  const bound = t ? agentOf(t) : 'codex'
  const provider = s.agents?.find(a => a.id === bound)
  const ready = s.agents ? !!provider : bound === 'codex' && s.codex === 'ready'
  const models = s.agents ? provider?.models : s.models
  const currentModel = models?.find((m) => (t?.model ? m.id === t.model : m.isDefault))
  // A peer draft belongs to both endpoints. Never redirect an unsent message
  // to the local model if a remote contact goes offline or a session changes.
  const contacts = s.contacts.filter((c) => c.device !== s.device || c.id !== id)
  const target = targets[id]
  const matches = (c: Contact) => c.device === target?.device && c.id === target?.id
  const contact = contacts.find(matches)
  const recipient = contact ?? target
  const draftKey = target ? JSON.stringify([id, target.device, target.id]) : id
  const { text = '', quote } = drafts[draftKey] ?? {}
  const setText = (value: string) =>
    setDrafts(prev => ({ ...prev, [draftKey]: { ...prev[draftKey], text: value } }))
  function setQuote(value?: string) {
    if (sending[id]) return
    setMenu(undefined)
    setDrafts(prev => ({ ...prev, [draftKey]: { ...prev[draftKey], quote: value } }))
    editor.current?.focus()
  }
  // A popup belongs to the session and recipient that opened it.
  useEffect(() => setMenu(undefined), [draftKey])
  const choosePeer = (peer?: Contact) => {
    mediaError((v) => ({ ...v, [id]: '' }))
    setTargets((prev) => ({ ...prev, [id]: peer }))
    editor.current?.focus()
  }
  const [dragging, drag] = useState(false)
  const [reading, read] = useState<Record<string, boolean>>({})
  const [mediaErrors, mediaError] = useState<Record<string, string>>({})
  const [recording, record] = useState<string>()
  const isRecording = recording === id
  const canSend = target ? !!contact && !!text.trim() : !!(text.trim() || draft.sketch || draft.files?.length)
  const canStop = !!t && !target && active(t) && !canSend
  async function send() {
    if (isRecording || !canSend || !ready || sending[id] || reading[id]) return
    const body = compose(text.trim() ? text : '', quote)
    const clearDraft = () => setDrafts(prev => {
      if (prev[draftKey] !== drafts[draftKey]) return prev
      const next = { ...prev }
      delete next[draftKey]
      return next
    })
    setMenu(undefined)
    if (target) {
      if (!contact) return
      setSending((prev) => ({ ...prev, [id]: true }))
      stick.current = true
      if (await run({ type: 'send', contact, text: body, id })) {
        clearDraft()
        setTargets((prev) => ({ ...prev, [id]: undefined }))
      }
      setSending((prev) => ({ ...prev, [id]: false }))
      return
    }
    const extras =
      draft.plan || draft.selection || draft.sketch || draft.files?.length
        ? {
            plan: draft.plan,
            selection: draft.selection,
            files: draft.files,
            sketch: draft.sketch
          }
        : undefined
    stick.current = true
    setSending((prev) => ({ ...prev, [id]: true }))
    mediaError((prev) => ({ ...prev, [id]: '' }))
    // Keep the read-only draft and its quote together until acceptance.
    if ((await run({ type: 'input', id, text: body, extras })) !== undefined) {
      clearDraft()
      if (extras) setTools(prev => prev[id] === draft ? { ...prev, [id]: { recordFrom: draft.recordFrom } } : prev)
    }
    setSending((prev) => ({ ...prev, [id]: false }))
  }
  const row = (x: Thread) => (
    <button
      key={x.id}
      title={x.name}
      className={'session ' + (x.id === id ? 'selected' : '')}
      onClick={() => open(x.id)}
    >
      <AgentMark id={agentOf(x)} />
      <span className="cut">{x.name}</span>
      {/* The open conversation already has a labeled status in the header. */}
      {x.id !== id && (
        <span
          className={'push status ' + x.status}
          title={x.status === 'running' && s.retrying?.[x.id] ? retryTitle(s.retrying[x.id]) : labels[x.status]}
        >
          <i />
        </span>
      )}
    </button>
  )
  const choose = async () => {
    const path = await run({ type: 'workspace' })
    if (path) pickProject(path)
  }
  // Capture the initiating session across native dialogs and FileReader callbacks.
  function addFiles(added: Picked[]) {
    if (!added.length) return
    const files = [...(draft.files ?? []), ...added]
    if (files.length > 12) throw Error('每条消息最多添加 12 个附件')
    const size = files.reduce((n, f) => n + (f.kind === 'image' || f.kind === 'audio' ? f.size || 0 : 0), 0)
    if (size > studioMediaLimit) throw Error('图片和语音总大小不能超过 28 MB')
    change({ files })
  }
  const attach = async (data?: DataTransfer, folder = false, capture = false) => {
    if (isRecording || sending[id] || reading[id]) return
    read((v) => ({ ...v, [id]: true }))
    mediaError((v) => ({ ...v, [id]: '' }))
    try {
      if (target) throw Error('会话协作仅支持文字，请先取消协作对象')
      const added: Picked[] = data
        ? await transferred(data)
        : JSON.parse(
            (await run(capture ? { type: 'captureWindow', id } : { type: 'reference', id, folder })) || '[]'
          )
      addFiles(added)
    } catch (e) {
      mediaError((v) => ({ ...v, [id]: e instanceof Error ? e.message : '读取附件失败' }))
    } finally {
      read((v) => ({ ...v, [id]: false }))
    }
  }
  function addRecording(file: Picked) {
    try {
      addFiles([file])
    } catch (e) {
      mediaError((v) => ({ ...v, [id]: e instanceof Error ? e.message : '录音失败' }))
    }
  }
  const confirm = async () => {
    if (modal === 'create') {
      if (!selectedAgent) return
      const next = await run({ type: 'create', name, cwd, agent: selectedAgent })
      if (next) {
        setFold(fold.filter((x) => x !== cwd))
        open(next)
      }
    } else if (await run({ type: 'rename', id: editing, name })) close()
  }
  const changes = React.useMemo(() => changedFiles(t?.items ?? []), [t?.items])
  const waiting = s.queues?.[id] ?? []
  const folder = t?.cwd
  const fork = React.useCallback(async (message: string) => {
    if (!folder || forking) return
    setForking(message)
    try {
      const next = await run({ type: 'fork', id, message })
      if (next && currentSession.current === id) {
        setFold(old => old.filter(dir => dir !== folder))
        open(next)
        requestAnimationFrame(() => editor.current?.focus())
      }
    } finally {
      setForking(undefined)
    }
  }, [id, folder, forking, run, open])
  // Draft edits, selection and drag events must not rebuild the conversation.
  // All model data (including queue positions and retry state) belongs to s.
  const history = React.useMemo(() => {
    if (!t) return null
    const points = !s.agents || provider?.fork ? forkPoints(t) : new Set<string>()
    const positions = new Map(s.queues?.[id]?.map((job, i) => [job.message, i + 1]))
    return (
      <div className="scroll-wrap">
        <MessageRail items={t.items} stream={stream} />
        <div
          ref={stream}
          className="scroll stream"
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72
          }}
        >
          <article onContextMenu={e => {
            if (sending[id]) return
            const node = e.target as Element
            if (node.closest('a, button, input, textarea, video, audio')) return
            const row = node.closest<HTMLElement>('[data-quote-id]')
            const item = row && t.items.find(x => x.id === row.dataset.quoteId)
            if (!item) return
            const quote = excerpt(item)
            if (!quote) return
            e.preventDefault()
            const selected = window.getSelection()
            const copy = selected?.anchorNode && row.contains(selected.anchorNode) && selected.toString() || item.text
            setMenu({ key: draftKey, quote, copy, x: e.clientX, y: e.clientY })
          }}>
            {t.items.length === 0 && (
              <div className="empty">
                <Avatar id={id} />
                <h2>{t.name}</h2>
                <small title={t.cwd}>{t.project}</small>
              </div>
            )}
            <Timeline
              items={t.items}
              render={(item) =>
                item.kind === 'schedule' ? (
                  <ScheduleCard
                    key={item.id}
                    item={item}
                    task={t.schedules?.find((x) => x.id === item.scheduleId)}
                    open={() => {
                      rail(true)
                      selectSchedule(item.scheduleId)
                    }}
                  />
                ) : (
                  <React.Fragment key={item.id}>
                    <div className="quote-source" data-quote-id={item.id}>
                      <Transcript
                        item={item} thread={id} connected={s.connected} run={run}
                        position={positions.get(item.id)}
                      />
                    </div>
                    {item.kind === 'assistant' && item.status === 'completed' &&
                      (!item.phase || item.phase === 'final_answer') && (
                        <ReplyFooter
                          message={item.id}
                          timestamp={item.timestamp}
                          busy={forking === item.id}
                          fork={points.has(item.id) ? fork : undefined}
                        />
                      )}
                  </React.Fragment>
                )
              }
            />
            {showThinking(t, !!s.retrying?.[id]) && (
              <div className="thinking" role="status">正在思考</div>
            )}
            {t.prompts
              .filter((p) => !p.approval)
              .map((p) => (
                <PromptView key={p.id} prompt={p} t={t} run={run} />
              ))}
          </article>
        </div>
      </div>
    )
  }, [s, t, id, run, forking, fork, draftKey, sending])
  const peers = () => {
    // The header opens the same contact picker as the composer’s @ button.
    peerTrigger.current?.focus()
    peerTrigger.current?.click()
  }
  return (
    <>
      {menu?.key === draftKey && !sending[id] && (
        <QuoteMenu target={menu} close={() => setMenu(undefined)} choose={() => setQuote(menu.quote)} />
      )}
      {left && (
        <Sidebar hasRail={!!t && right}>
          <div className="brand">
            MaiStudio
            <button
              className="push pane-toggle"
              onClick={() => toggle(false)}
              title="收起侧栏"
              aria-label="收起侧栏"
            >
              <PanelIcon />
            </button>
          </div>
          <nav>
            {/* The global entry and shortcut deliberately leave the project
                unset. Only the project-row plus preselects a directory. */}
            <button onClick={() => create()} aria-keyshortcuts="Meta+N Control+N">
              <PlusIcon />
              新建会话
            </button>
            <button className={!t ? 'selected' : ''} onClick={() => open('')}>
              <AppsIcon />
              工作台
              {count > 0 && <small className="push">{count}</small>}
            </button>
            <button onClick={search}>
              <SearchIcon />
              搜索会话
            </button>
          </nav>
          <div className="scroll projects">
            {projects.map((dir) => {
              const sessions = threads.filter((x) => x.cwd === dir)
              return (
                <section key={dir}>
                  <div className="folder row">
                    <button
                      className="cut"
                      title={dir}
                      onClick={() =>
                        setFold(fold.includes(dir) ? fold.filter((x) => x !== dir) : [...fold, dir])
                      }
                    >
                      {fold.includes(dir) ? <ChevronRightIcon /> : <ChevronDownIcon />}
                      <FileDirectoryIcon />
                      <span className="cut">{sessions[0].project}</span>
                    </button>
                    <button title="在此项目新建会话" className="push" onClick={() => create(dir)}>
                      <PlusIcon />
                    </button>
                  </div>
                  {!fold.includes(dir) && sessions.map(row)}
                </section>
              )
            })}
          </div>
          <AgentLink count={online.length} manage={manage} />
          <div className="account row">
            {/* Both actions belong to this profile. Keep its full path available on hover. */}
            <Popup
              className="account-profile"
              title={ownerName + (s.connected ? ' · 在线' : ' · 未连接')}
              button={
                <>
                  <AccountAvatar
                    key={s.ownerProfile?.avatar}
                    name={ownerName}
                    photo={s.ownerProfile?.avatar}
                    online={!!s.connected}
                  />
                  <span className="cut">{ownerName}</span>
                </>
              }
            >
              {(dismiss) => (
                <>
                  <div className="account-info">
                    <b className="cut" title={s.account}>
                      {s.account || ownerName}
                    </b>
                    <small className="cut" title={s.deviceName}>
                      {s.deviceName}
                    </small>
                  </div>
                  {s.codexHome && (
                    <button
                      title={s.codexHome}
                      onClick={() => {
                        dismiss()
                        void run({ type: 'openCodexHome' })
                      }}
                    >
                      <FileDirectoryIcon />
                      打开 Codex 目录
                    </button>
                  )}
                  <button
                    onClick={() => {
                      dismiss()
                      void run({ type: 'logout' })
                    }}
                  >
                    <SignOutIcon />
                    退出登录
                  </button>
                </>
              )}
            </Popup>
            <WeeklyUsage weekly={s.weekly} run={run} />
          </div>
        </Sidebar>
      )}
      <main>
        <header>
          {!left && (
            <button className="expand pane-toggle" title="展开侧栏" onClick={() => toggle(true)}>
              <PanelIcon />
            </button>
          )}
          {/* The sidebar names the session. Keep the project and branch on one line here. */}
          {t ? (
            <h1 className="row session-heading" title={t.cwd} aria-label={t.name}>
              <AgentMark id={bound} />
              <span className="cut">{t.project}</span>
              {branch && (
                <>
                  <GitBranchIcon size={14} />
                  <span className="cut">{branch}</span>
                </>
              )}
            </h1>
          ) : (
            <h1 className="row"><AppsIcon />工作台</h1>
          )}
          {t && (
            <button onClick={() => rename(t)} title="重命名">
              <PencilIcon size={14} />
            </button>
          )}
          {t && (
            <div className="push row">
              {active(t) && <TaskOrigin thread={t} />}
              <StatusView t={t} retry={s.retrying?.[t.id]} />
              <TaskQueue key={id} thread={t} waiting={waiting} run={run} />
              <i className="separator" />
              <button className="pane-toggle" onClick={peers} title="协作会话">
                <PeopleIcon />
              </button>
              <button
                className="pane-toggle"
                onClick={() => rail(!right)}
                title={right ? '收起工作区' : '展开工作区'}
              >
                <PanelIcon right />
              </button>
            </div>
          )}
        </header>
        {!t && (hub || !threads.length) ? (
          <AgentHub s={s} run={run} create={() => create()}
            back={previous.current ? () => open(previous.current) : undefined} />
        ) : !t ? (
          <div className="board scroll">
            <div className="entry heading">
              <span>会话名称</span>
              <span>账号 / 项目</span>
              <span>当前任务</span>
              <span>状态</span>
              <span>最近更新</span>
            </div>
            {[...threads]
              .sort((a, b) => Number(pending(b)) - Number(pending(a)) || b.updated - a.updated)
              .map((x) => (
                <div className="entry" key={x.id}>
                  <div className="row">
                    <button className="cut" onClick={() => open(x.id)}>
                      <AgentMark id={agentOf(x)} />
                      <b className="cut">{x.name}</b>
                    </button>
                    <button className="edit" title="重命名" onClick={() => rename(x)}>
                      <PencilIcon size={13} />
                    </button>
                  </div>
                  <div className="cut">
                    {s.account}
                    <small title={x.cwd}>{x.project}</small>
                  </div>
                  <button className="cut" onClick={() => open(x.id)}>
                    <span className="cut">{x.task || '—'}</span>
                  </button>
                  <button onClick={() => open(x.id)}>
                    <StatusView t={x} retry={s.retrying?.[x.id]} compact />
                  </button>
                  <time>{relative(x.updated)}</time>
                </div>
              ))}
          </div>
        ) : (
          <div className="pane">
            <div className="chat" key={id}>
              {history}
              <footer>
                {/* Decisions stay reachable even with the transcript folded or scrolled up. */}
                {t.prompts.some((p) => p.approval) && (
                  <div className="approvals scroll">
                    {t.prompts
                      .filter((p) => p.approval)
                      .map((p) => (
                        <PromptView key={p.id} prompt={p} t={t} run={run} />
                      ))}
                  </div>
                )}
                <div
                  className={'composer' + (dragging ? ' dragging' : '')}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files')) {
                      e.preventDefault()
                      drag(true)
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) drag(false)
                  }}
                  onDrop={(e) => {
                    drag(false)
                    if (e.dataTransfer.files.length) {
                      e.preventDefault()
                      void attach(e.dataTransfer)
                    }
                  }}
                  onPaste={(e) => {
                    if (e.clipboardData.files.length) {
                      e.preventDefault()
                      void attach(e.clipboardData)
                    }
                  }}
                >
                  {!recipient && (
                    <Attachments
                      files={draft.files}
                      thread={id}
                      remove={
                        isRecording || reading[id] || sending[id]
                          ? undefined
                          : (n) => {
                              change({ files: draft.files?.filter((_, i) => i !== n) })
                              mediaError((v) => ({ ...v, [id]: '' }))
                            }
                      }
                    />
                  )}
                  {!recipient && !currentModel?.audio && draft.files?.some((f) => f.kind === 'audio') && (
                    <div role="status" className="media-notice">
                      请选择支持音频的模型后再发送语音
                    </div>
                  )}
                  {(mediaErrors[id] || reading[id]) && (
                    <div role="status" className="media-notice">
                      {reading[id] ? '正在读取附件…' : mediaErrors[id]}
                    </div>
                  )}
                  {recipient ? (
                    <div className="draft-badges row">
                      <button
                        className="peer-target"
                        title="取消协作对象"
                        disabled={sending[id]}
                        onClick={() => choosePeer()}
                      >
                        <Avatar id={recipient.id} />
                        <strong className="cut">@{recipient.name}</strong>
                        <DeviceIndicator
                          device={recipient.device}
                          localDevice={s.device}
                          unavailable={!contact}
                        />
                        <XIcon size={13} />
                      </button>
                    </div>
                  ) : (
                    <DraftBar thread={t} draft={draft} change={change} />
                  )}
                  {quote && <QuoteBar quote={quote} disabled={sending[id]} cancel={() => setQuote()} />}
                  <textarea
                    ref={editor}
                    readOnly={sending[id]}
                    value={text}
                    placeholder={target ? '发送协作任务…' : active(t) ? '追加消息…' : '输入消息…'}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                  <ComposerResize editor={editor} stream={stream} stick={stick} />
                  <div className="toolbar row">
                    {/* Peer messages are text-only. Leave the local tool draft intact. */}
                    {target ? (
                      <button disabled title="协作消息仅支持文字" aria-label="添加">
                        <PlusIcon size={18} />
                      </button>
                    ) : (
                      <AddMenu
                        plans={provider?.plans}
                        goals={provider?.goals}
                        thread={t}
                        draft={draft}
                        run={run}
                        change={change}
                        reference={(folder) => void attach(undefined, folder)}
                        capture={() => void attach(undefined, false, true)}
                        share={s.connected ? () => void run({ type: 'sharePhone', id }) : undefined}
                      />
                    )}
                    {!target && currentModel?.audio && (
                      <Voice
                        key={id}
                        disabled={sending[id] || reading[id] || !ready}
                        busy={(value) => record((old) => (value ? id : old === id ? undefined : old))}
                        add={addRecording}
                        error={(message) => mediaError((v) => ({ ...v, [id]: message }))}
                      />
                    )}
                    <Popup
                      className="peer-picker"
                      title="联系其他会话"
                      triggerRef={peerTrigger}
                      button={<MentionIcon />}
                      disabled={sending[id]}
                    >
                      {(dismiss) => (
                        <>
                          <div className="picker-label">会话协作</div>
                          {contacts.map((c) => (
                            <button
                              className="session"
                              key={JSON.stringify([c.device, c.id])}
                              aria-pressed={matches(c)}
                              onClick={() => {
                                dismiss()
                                choosePeer(c)
                              }}
                            >
                              <Avatar id={c.id} />
                              <span className="cut">{c.name}</span>
                              <DeviceIndicator device={c.device} localDevice={s.device} />
                              {matches(c) && <CheckIcon size={14} />}
                            </button>
                          ))}
                          {!contacts.length && <div className="empty-plugin">暂无其他会话</div>}
                        </>
                      )}
                    </Popup>
                    {!target && (
                      <>
                        {bound === 'codex' && ready && (
                          <ApprovalPicker id={id} selection={s.approvals?.[id]} run={run} running={active(t)} />
                        )}
                        {(!ready || bound !== 'codex' || (s.agents?.length ?? 0) > 1) && (
                          <button onClick={manage}>
                            {bound === 'codex' ? 'Codex' : 'Antigravity'}{!ready && ' · 去连接'}
                          </button>
                        )}
                        {bound === 'codex' && ready && <ModelPicker
                          models={models}
                          model={currentModel}
                          thread={t}
                          running={active(t)}
                          change={s.modelChanges?.[id]}
                          run={run}
                        />}
                      </>
                    )}
                    <button
                      className={target ? 'primary round peer-send' : 'primary round'}
                      title={canStop ? '停止' : '发送'}
                      disabled={
                        isRecording ||
                        !ready ||
                        sending[id] ||
                        reading[id] ||
                        (!canSend && !canStop)
                      }
                      onClick={() => (canStop ? run({ type: 'stop', id }) : send())}
                    >
                      {canStop ? <span className="stop" /> : <ArrowUpIcon />}
                    </button>
                  </div>
                </div>
              </footer>
            </div>
            {right && (
              <div className="rail scroll">
                <div className="rail-title row">
                  <h3>工作区</h3>
                  <button className="push pane-toggle" onClick={() => rail(false)} title="关闭工作区">
                    <PanelIcon right />
                  </button>
                </div>
                <Sources key={t.id} items={t.items} />
                <Schedules thread={t} selected={schedule} select={selectSchedule} run={run} />
                {!!t.plan?.length && (
                  <section>
                    <h3 className="row">
                      任务进度{' '}
                      <small className="push">
                        {t.plan.filter((step) => step.status === 'completed').length} / {t.plan.length}
                      </small>
                    </h3>
                    {t.plan.map((step, i) => (
                      <p className="row" key={i}>
                        {step.status === 'completed' ? (
                          <CheckIcon />
                        ) : step.status === 'inProgress' ? (
                          <i className="spinner" />
                        ) : step.status === 'interrupted' ? (
                          <small>已中断</small>
                        ) : null}
                        {step.step}
                      </p>
                    ))}
                  </section>
                )}
                <section>
                  <h3>
                    文件变更 <span className="pill">{changes.size}</span>
                  </h3>
                  {Array.from(changes, ([path, m]) => (
                    <Transcript run={run} key={JSON.stringify([t.id, path])} item={m} />
                  ))}
                </section>
              </div>
            )}
          </div>
        )}
      </main>
      {(modal === 'create' || modal === 'rename') && (
        <Modal project={modal === 'create'} title={modal === 'create' ? '新建会话' : '重命名'} close={close}>
          {modal === 'create' && (
            <>
              <div className="row project-choice">
                <div className="row">
                  <FileDirectoryIcon />
                  <span className="cut" aria-hidden="true">{cwd.split(/[\\/]/).pop() || cwd || '选择项目'}</span>
                  <select id="project" value={cwd} title={cwd} onChange={e => pickProject(e.target.value)}>
                    <option value="">选择项目</option>
                    {Array.from(new Set([...projects, ...(cwd ? [cwd] : [])])).map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
                <button className="outline" aria-label="选择文件夹" title="选择文件夹" onClick={choose}>
                  <FileDirectoryOpenFillIcon size={19} />
                </button>
              </div>
              <h3>编程助手</h3>
              <AgentChoices s={s} run={run} agent={selectedAgent ?? agent ?? 'codex'} choose={choice => {
                explicitlyChosen.current = true
                setAgent(choice)
              }} />
            </>
          )}
          <label>
            会话名称
            <input
              autoFocus
              maxLength={64}
              value={name}
              placeholder="例如，消息队列修复"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  name.trim() &&
                  (cwd || modal === 'rename')
                )
                  void confirm()
              }}
            />
          </label>
          <div className="actions">
            <button onClick={close}>取消</button>
            <button
              className="primary"
              disabled={!name.trim() || ((!cwd || !selectedAgent) && modal === 'create')}
              onClick={confirm}
            >
              {modal === 'create' ? '创建会话' : '保存'}
            </button>
          </div>
        </Modal>
      )}
      {modal === 'search' && (
        <Modal title="搜索会话" close={close}>
          <input autoFocus value={query} onChange={(e) => filter(e.target.value)} />
          {threads
            .filter((x) => [x.name, x.cwd, x.task].some((v) => v.toLowerCase().includes(query.toLowerCase())))
            .map(row)}
        </Modal>
      )}
    </>
  )
}
function App() {
  const [snapshot, set] = useState<Snapshot>()
  const [err, warn] = useState('')
  const run = React.useCallback<Run>(async (a) => {
    try {
      warn('')
      return (
        (await window.studio.invoke(a)) ??
        (a.type === 'workspace' || a.type === 'reference' || a.type === 'captureWindow' ? undefined : 'ok')
      )
    } catch (e) {
      warn(String(e))
      return undefined
    }
  }, [])
  useEffect(() => {
    const stop = window.studio.watch(set)
    void run({ type: 'snapshot' })
    return stop
  }, [])
  useEffect(() => {
    document.body.classList.toggle('fullscreen', !!snapshot?.fullScreen)
  }, [snapshot?.fullScreen])
  if (!snapshot) return null
  return (
    <>
      {snapshot.login ? (
        <LoginPage login={snapshot.login} deviceName={snapshot.deviceName} run={run} />
      ) : (
        <Workspace key={snapshot.account} s={snapshot} run={run} />
      )}
      {err && (
        <button className="toast" onClick={() => warn('')}>
          {err}
          <XIcon />
        </button>
      )}
    </>
  )
}
if (navigator.platform.startsWith('Mac')) document.body.classList.add('mac')
createRoot(document.getElementById('root')!).render(<App />)
