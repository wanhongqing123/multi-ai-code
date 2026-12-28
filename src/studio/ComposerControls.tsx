import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  CheckIcon,
  ChevronRightIcon,
  SyncIcon,
  ShieldCheckIcon,
  UndoIcon,
  ZapIcon
} from '@primer/octicons-react'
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

export function ApprovalPicker({
  id,
  selection,
  run,
  disabled
}: {
  id: string
  selection?: ApprovalSelection
  run: Run
  disabled: boolean
}) {
  // Keep the local preference intact while the running task owns the label.
  const { mode = 'ask', source } = selection ?? {}
  const origin = source && { im: '手机', peer: '协作', schedule: '定时' }[source]
  return (
    <Popup
      title="审批方式"
      disabled={disabled}
      className={'permissions ' + mode}
      button={
        <>
          <ShieldCheckIcon size={15} />
          {origin && origin + ' · '}
          {mode === 'full' ? '完全访问' : modes[mode][0]}
        </>
      }
    >
      {(close) => (
        <>
          <div className="picker-label">当前会话权限</div>
          {(Object.keys(modes) as ApprovalMode[]).map((key) => (
            <button
              key={key}
              className={'option ' + key}
              aria-pressed={mode === key}
              onClick={() => {
                close()
                if (key !== mode) void run({ type: 'approvalMode', id, mode: key })
              }}
            >
              <span>
                <b>{modes[key][0]}</b>
                <small>{modes[key][1]}</small>
              </span>
              {mode === key && <CheckIcon className="push" />}
            </button>
          ))}
        </>
      )}
    </Popup>
  )
}

function ModelMenu({
  model,
  models,
  thread,
  run,
  close
}: {
  model?: Model
  models: Model[]
  thread: Thread
  run: Run
  close: () => void
}) {
  const [list, show] = useState(!model)
  const selected = thread.effort || model?.defaultEffort || ''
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
  const choose = async (m: Model, effort: string, finish = true, speed = m.id === model?.id && fast) => {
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
        <button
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
        </button>
        <b>{nameOf(preview) || '默认'}</b>
        <button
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
        </button>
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
  models = [],
  model,
  thread,
  disabled,
  run
}: {
  models?: Model[]
  model?: Model
  thread: Thread
  disabled: boolean
  run: Run
}) {
  const effort = thread.effort || model?.defaultEffort
  return (
    <div className="model-group push row">
      {thread.context != null && (
        <span className="context" title={'上下文已用 ' + thread.context + '%'}>
          <Ring value={thread.context} />
        </span>
      )}
      <Popup
        title="模型和推理强度"
        side="right"
        disabled={!models.length || disabled}
        className="model-picker"
        button={
          <>
            {thread.fast && model?.fastSpeed && <ZapIcon size={14} />}
            <span className="cut">{model?.label || thread.model || 'Codex'}</span>
            {effort && <span className="muted">{nameOf(effort)}</span>}
          </>
        }
      >
        {(close) => <ModelMenu model={model} models={models} thread={thread} run={run} close={close} />}
      </Popup>
    </div>
  )
}
