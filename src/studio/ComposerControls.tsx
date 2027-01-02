import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  CheckIcon,
  ChevronRightIcon,
  SyncIcon,
  ShieldCheckIcon,
  UndoIcon,
  ZapIcon
} from '@primer/octicons-react'
import type { ModelChange, SessionSettings } from '../../electron/studio/types'
import type { Action, ApprovalMode, ApprovalSelection, Model, Thread, WeeklyQuota } from '../../electron/studio/types'

type Run = (a: Action) => Promise<string | undefined>
const modes: Record<ApprovalMode, [string, string]> = {
  ask: ['请求批准', '越出工作区或需要联网时询问'],
  review: ['帮我批准', '由 Codex 审核，必要时再询问'],
  full: ['完全访问权限', '所有来源的任务均可访问工作区外的文件和网络，包括手机、协作和定时任务']
}
const effortNames: Record<string, string> = {
  none: '无',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
  ultra: '极高',
  persistent: '持续'
}
const nameOf = (value: string) => effortNames[value] ?? value
const percent = (value: number) => Math.max(0, Math.min(100, value))

// Keep each menu anchored to its trigger. A click outside dismisses it
// without stealing the textarea draft or triggering a form submission.
export function Popup({
  button,
  children,
  side = 'left',
  title,
  disabled = false,
  openOnHover = false,
  triggerRef,
  onOpen,
  className = ''
}: {
  button: ReactNode
  children: (close: () => void) => ReactNode
  side?: 'left' | 'right'
  title: string
  disabled?: boolean
  openOnHover?: boolean
  triggerRef?: Ref<HTMLButtonElement>
  onOpen?: () => void
  className?: string
}) {
  const [open, set] = useState<boolean | 'hover'>(false)
  const ref = useRef<HTMLDivElement>(null)
  const toggle = () => {
    if (!open) onOpen?.()
    // A mouse click following pointer entry must not immediately hide the card.
    set(open !== true)
  }
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) set(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        set(false)
        if (open !== 'hover' || ref.current?.contains(document.activeElement)) {
          ref.current?.querySelector('button')?.focus()
        }
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  useEffect(() => {
    if (disabled) set(false)
  }, [disabled])
  return (
    <div
      className={'picker ' + className}
      ref={ref}
      onPointerEnter={(e) => {
        if (!openOnHover || disabled || open || e.pointerType !== 'mouse') return
        set('hover')
        onOpen?.()
      }}
      onPointerLeave={(e) => {
        if (openOnHover && e.pointerType === 'mouse') set(false)
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) set(false)
      }}
    >
      <button
        ref={triggerRef}
        aria-expanded={!!open}
        aria-haspopup="dialog"
        title={openOnHover ? undefined : title}
        aria-label={title}
        disabled={disabled}
        onClick={toggle}
      >
        {button}
      </button>
      {open && !disabled && (
        <div role="dialog" aria-label={title} className={'popover ' + side}>
          {children(() => set(false))}
        </div>
      )}
    </div>
  )
}

function Ring({ value }: { value?: number }) {
  return (
    <svg aria-hidden="true" className="usage-ring" viewBox="0 0 24 24" height="22" width="22">
      <circle
        fill="none"
        stroke="#dce1e9"
        strokeWidth="2"
        cx="12"
        cy="12"
        r="9.5"
        strokeDasharray={value == null ? '3 3' : undefined}
      />
      {value != null && (
        <circle
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          cx="12"
          cy="12"
          r="9.5"
          transform="rotate(-90 12 12)"
          pathLength="100"
          strokeDasharray={percent(value) + ' 100'}
        />
      )}
    </svg>
  )
}

export function WeeklyUsage({ weekly, run }: { weekly?: WeeklyQuota; run: Run }) {
  const [now, setNow] = useState(Date.now)
  const lastRefresh = useRef(0)
  useEffect(() => {
    if (!weekly?.resetsAt) return
    const delay = weekly.resetsAt - Date.now()
    const timer = setTimeout(
      () => {
        setNow(Date.now())
        void run({ type: 'refreshQuota' })
      },
      Math.max(delay, 0) + 100
    )
    return () => clearTimeout(timer)
  }, [weekly?.resetsAt])
  const fresh = weekly && (!weekly.resetsAt || weekly.resetsAt > now) ? weekly : undefined
  const label = fresh ? '每周额度剩余 ' + Number(fresh.remaining.toFixed(1)) + '%' : '每周额度暂不可用'
  return (
    <Popup
      className="weekly push"
      title={label}
      openOnHover
      onOpen={() => {
        const time = Date.now()
        setNow(time)
        // Reuse the latest snapshot on repeated flyovers. Manual refresh stays immediate.
        if (time - lastRefresh.current >= 30000) {
          lastRefresh.current = time
          void run({ type: 'refreshQuota' })
        }
      }}
      button={
        <>
          <Ring value={fresh?.remaining} />
          <span className="diamond" />
        </>
      }
    >
      {() => (
        <div className="week-details">
          <div className="row">
            <b>每周额度</b>
            <button className="push" title="刷新额度" onClick={() => run({ type: 'refreshQuota' })}>
              <SyncIcon size={14} />
            </button>
          </div>
          {fresh ? (
            <>
              <div className="meter">
                <span style={{ width: percent(fresh.remaining) + '%' }} />
              </div>
              <div>剩余 {Number(fresh.remaining.toFixed(1))}%</div>
              {fresh.resetsAt != null && (
                <small>
                  重置时间{' '}
                  {new Date(fresh.resetsAt).toLocaleString('zh-CN', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </small>
              )}
            </>
          ) : (
            <small>暂不可用</small>
          )}
        </div>
      )}
    </Popup>
  )
}

// A native mode is a per-session policy, distinct from a Codex host grant.
// Show only choices issued by this session, including persistent plan mode.
const nativeModes: Record<string, [string, string]> = {
  default: ['请求批准', '按助手权限设置，在编辑文件或执行命令前询问'],
  'accept-edits': ['允许编辑', '自动允许修改工作区内的文件'],
  auto: ['自动批准', '自动允许编辑和安全命令，不可逆操作仍需确认'],
  plan: ['计划模式', '先制定计划，切换模式后再执行']
}

export function SessionPermissions({ id, settings, running, run }: {
  id: string; settings?: SessionSettings; running: boolean; run: Run
}) {
  const mode = settings?.mode
  return (
    <Popup
      title={running ? '本轮结束后可切换审批方式' : '审批方式'}
      className="permissions"
      disabled={running || (!!settings && !mode)}
      onOpen={() => { if (!settings) void run({ type: 'agentSetting', id }) }}
      button={<><ShieldCheckIcon size={15} />{mode ? nativeModes[mode.current][0] : '访问权限'}</>}
    >
      {(close) => (
        <>
          <div className="picker-label">
            {!settings ? '正在读取权限…' : mode ? '当前会话权限' : '助手未提供权限选项'}
          </div>
          {mode?.options.map(({ value }) => (
            <button
              key={value}
              className="option"
              aria-pressed={mode.current === value}
              onClick={() => {
                close()
                if (mode.current !== value) void run({ type: 'agentSetting', id, key: 'mode', value })
              }}
            >
              <span><b>{nativeModes[value][0]}</b><small>{nativeModes[value][1]}</small></span>
              {mode.current === value && <CheckIcon className="push" />}
            </button>
          ))}
        </>
      )}
    </Popup>
  )
}

export function ApprovalPicker({
  id,
  selection,
  run,
  running
}: {
  id: string
  selection?: ApprovalSelection
  run: Run
  running: boolean
}) {
  // Keep the button focused on the current mode. Describe any deferred
  // change only inside the menu, next to the saved choice.
  const { mode = 'ask', next, switching } = selection ?? {}
  const selected = next ?? mode
  const label = (key: ApprovalMode) => key === 'full' ? '完全访问' : modes[key][0]
  return (
    <Popup
      title="审批方式"
      className={'permissions ' + mode}
      button={
        <>
          <ShieldCheckIcon size={15} />
          {label(mode)}
        </>
      }
    >
      {(close) => (
        <>
          <div className="picker-label">
            {!running
              ? '当前会话权限'
              : next
                ? '本轮使用' + label(mode) + (switching ? '，正在切换' : '，下轮使用' + label(next))
                : '切换到完全访问会中断当前任务，关闭完全访问在下轮生效'}
          </div>
          {(Object.keys(modes) as ApprovalMode[]).map((key) => (
            <button
              key={key}
              className={'option ' + key}
              aria-pressed={selected === key}
              onClick={() => {
                close()
                // Reopening a deferred full grant lets the owner choose
                // to stop and continue without toggling the preference first.
                if (key !== selected || (key === 'full' && next === 'full'))
                  void run({ type: 'approvalMode', id, mode: key })
              }}
            >
              <span>
                <b>{modes[key][0]}</b>
                <small>{modes[key][1]}</small>
              </span>
              {selected === key && <CheckIcon className="push" />}
            </button>
          ))}
        </>
      )}
    </Popup>
  )
}

function ModelMenu({
  native,
  model,
  models,
  thread,
  run,
  close
}: {
  native: boolean
  model?: Model
  models: Model[]
  thread: Thread
  run: Run
  close: () => void
}) {
  const [list, show] = useState(!model)
  const selected = (!native && thread.effort) || model?.defaultEffort || ''
  const [preview, set] = useState(selected)
  // Delegation and persistence are separate behaviors, not steps beyond max.
  // Keep a saved special mode visible in the last slot until the user changes it.
  const available = model?.efforts ?? []
  const levels = available.filter((level) => level !== 'ultra' && level !== 'persistent')
  const efforts = levels.length ? levels : available
  if (levels.length && available.includes(preview) && !levels.includes(preview)) {
    efforts[efforts.length - 1] = preview
  }
  const fast = !!(model?.fastSpeed && thread.fast)
  // Native models own their effort catalogs. Coalesce drag events while
  // a selection is in flight, so older acknowledgements cannot win.
  const pending = useRef<string | undefined>(undefined)
  const changing = useRef(false)
  const switchEffort = async (value: string) => {
    pending.current = value
    if (changing.current) return
    changing.current = true
    let confirmed = selected
    while (pending.current) {
      const next: string = pending.current
      pending.current = undefined
      if (await run({ type: 'agentSetting', id: thread.id, key: 'effort', value: next })) confirmed = next
      else if (!pending.current) set(confirmed)
    }
    changing.current = false
  }
  const choose = async (m: Model, effort: string, finish = true, speed = m.id === model?.id && fast) => {
    if (native) {
      if (m.id === model?.id) await switchEffort(effort)
      else if (await run({ type: 'agentSetting', id: thread.id, key: 'model', value: m.id })) close()
      return
    }
    if (await run({ type: 'configure', id: thread.id, model: m.id, effort, fast: speed })) {
      if (finish) close()
    } else set(selected)
  }
  if (list || !model)
    return (
      <div className="model-list scroll">
        {models.map((m) => (
          <button
            key={m.id}
            className="option"
            onClick={() => (m.id === model?.id ? show(false) : choose(m, m.defaultEffort || ''))}
          >
            <span className="cut">{m.label}</span>
            {m.id === model?.id && <CheckIcon className="push" />}
          </button>
        ))}
      </div>
    )
  return (
    <div className="model-menu">
      <div className="effort-heading">
        {!native && <button
          className="speed-toggle"
          aria-label="快速模式"
          aria-pressed={fast}
          aria-disabled={!model.fastSpeed}
          onClick={() => {
            if (model.fastSpeed) void choose(model, preview, false, !fast)
          }}
        >
          <ZapIcon size={16} />
          <span role="tooltip">
            {model.fastSpeed || '当前模型不支持快速模式'}
            {model.fastSpeed && <span>用量更多</span>}
          </span>
        </button>}
        {(!native || preview) && <b>{nameOf(preview) || '默认'}</b>}
        {!native && <button
          className="reset-effort"
          aria-label="重置为默认"
          onClick={() => {
            const value = model.defaultEffort || ''
            set(value)
            void choose(model, value, false, false)
          }}
        >
          <UndoIcon size={15} />
          <span role="tooltip">重置为默认</span>
        </button>}
      </div>
      <button className="change-model" title="切换模型" onClick={() => show(true)}>
        <span className="cut">{model.label}</span>
        <ChevronRightIcon size={13} />
      </button>
      {efforts.length > 1 && (
        <div className="effort-track">
          <div
            className="track"
            style={{
              background:
                'linear-gradient(to right,var(--blue) ' +
                (100 * Math.max(0, efforts.indexOf(preview))) / (efforts.length - 1) +
                '%,#e9ebf0 0)'
            }}
          >
            {efforts.map((e) => (
              <i key={e} />
            ))}
          </div>
          <input
            aria-valuetext={nameOf(preview)}
            aria-label="推理强度"
            type="range"
            min={0}
            max={efforts.length - 1}
            step={1}
            value={Math.max(0, efforts.indexOf(preview))}
            onChange={(e) => {
              const value = efforts[Number(e.currentTarget.value)]
              set(value)
              void choose(model, value, false)
            }}
          />
        </div>
      )}
    </div>
  )
}

export function ModelPicker({
  native = false,
  settings,
  models = [],
  model,
  thread,
  running,
  change,
  run
}: {
  native?: boolean
  settings?: SessionSettings
  models?: Model[]
  model?: Model
  thread: Thread
  running: boolean
  change?: ModelChange
  run: Run
}) {
  // Use the same picker and slider for both catalogs. Only the selected
  // native model has a known set of effort levels until the next reply.
  if (native) {
    models = settings?.model?.options.map(({ value, name }) => ({
      id: value, label: name, defaultEffort: settings.effort?.current || '',
      efforts: settings.effort?.options.map(x => x.value) ?? []
    })) ?? []
    model = models.find(m => m.id === settings?.model?.current)
  }
  const context = native ? settings?.context : thread.context
  const effort = (!native && thread.effort) || model?.defaultEffort
  return (
    <div className="model-group row">
      {context != null && (
        <span className="context" title={'上下文已用 ' + context + '%'}>
          <Ring value={context} />
        </span>
      )}
      <Popup
        title={native && running ? '本轮结束后可切换模型和推理强度' : '模型和推理强度'}
        onOpen={() => { if (native && !settings) void run({ type: 'agentSetting', id: thread.id }) }}
        side="right"
        disabled={native ? running || (!!settings && !models.length) : !models.length}
        className="model-picker"
        button={
          <>
            {thread.fast && model?.fastSpeed && <ZapIcon size={14} />}
            <span className="cut">
              {model?.label || (native ? thread.modelLabel || '默认模型' : thread.model || 'Codex')}
            </span>
            {effort && <span className="muted">{nameOf(effort)}</span>}
            {change && <small className="setting-state">{change === 'next' ? '下轮生效' : '切换中'}</small>}
          </>
        }
      >
        {(close) => (
          <>
            {running && (
              <div className="picker-label">
                {change === 'next' ? '本轮未确认切换，已保存为下轮设置' : '从下一次模型请求开始使用新设置'}
              </div>
            )}
            {native && !model ? (
              <div className="picker-label">{settings ? '助手未提供模型选项' : '正在读取模型…'}</div>
            ) : (
              <ModelMenu native={native} model={model} models={models} thread={thread} run={run} close={close} />
            )}
          </>
        )}
      </Popup>
    </div>
  )
}
