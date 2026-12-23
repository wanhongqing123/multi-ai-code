import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CheckIcon,
  DeviceCameraIcon,
  FileDirectoryIcon,
  GoalIcon,
  IssueDraftIcon,
  LightBulbIcon,
  PaperclipIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  StopIcon,
  TrashIcon,
  XIcon
} from '@primer/octicons-react'
import type { Action, CatalogEntry, Extras, Thread } from '../../electron/studio/types'
import { Popup } from './ComposerControls'

export type DraftTools = Extras & { label?: string; recordFrom?: number }
type Props = {
  thread: Thread
  draft: DraftTools
  change: (delta: Partial<DraftTools>) => void
  run: (a: Action) => Promise<string | undefined>
  reference: (folder?: boolean) => void
}
type Form = 'goal' | 'sketch' | 'record' | 'save'
type Catalog = { entries: CatalogEntry[]; partial: boolean }

function Editor({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog className="add-editor" ref={dialog} onCancel={close}>
      <div className="row">
        <h2>{title}</h2>
        <button className="push" aria-label="关闭" onClick={close}>
          <XIcon />
        </button>
      </div>
      {children}
    </dialog>
  )
}

// Draw locally on a white canvas. Attaching only updates the current draft;
// sending it is a separate action.
function Sketch({ attach }: { attach: (image: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [dirty, setDirty] = useState(false)
  function clear() {
    const ctx = canvas.current!.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 960, 600)
    ctx.lineCap = 'round'
    ctx.lineWidth = 5
    ctx.strokeStyle = '#1b3459'
    setDirty(false)
  }
  useEffect(clear, [])
  function draw(e: React.PointerEvent<HTMLCanvasElement>) {
    const el = e.currentTarget
    if (!el.hasPointerCapture(e.pointerId)) return
    const rect = el.getBoundingClientRect(),
      ctx = el.getContext('2d')!
    const x = ((e.clientX - rect.left) * el.width) / rect.width,
      y = ((e.clientY - rect.top) * el.height) / rect.height
    if (e.type === 'pointerdown') {
      ctx.beginPath()
      ctx.moveTo(x, y)
    }
    ctx.lineTo(x + 0.01, y)
    ctx.stroke()
    setDirty(true)
  }
  return (
    <>
      <canvas
        ref={canvas}
        width={960}
        height={600}
        aria-label="草图画布"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          draw(e)
        }}
        onPointerMove={draw}
      />
      <div className="actions">
        <button onClick={clear}>
          <TrashIcon />
          清空
        </button>
        <button className="primary" disabled={!dirty} onClick={() => attach(canvas.current!.toDataURL())}>
          添加草图
        </button>
      </div>
    </>
  )
}

const mac = navigator.platform.startsWith('Mac')
export function AddMenu({ thread: t, draft, change, run, reference }: Props) {
  const [form, setForm] = useState<Form>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [objective, setObjective] = useState('')
  const [name, setName] = useState(''),
    [description, setDescription] = useState(''),
    [steps, setSteps] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const request = useRef(0)
  const recording = draft.recordFrom !== undefined
  const close = () => {
    setForm(undefined)
    setError('')
  }
  function goal() {
    setObjective(t.goal?.objective || '')
    setForm('goal')
  }
  function record() {
    if (!recording) {
      setForm('record')
      return
    }
    // Never record model output, IM messages, tool results or other sessions.
    const local = t.items.slice(draft.recordFrom).filter((x) => x.kind === 'user' && !x.title)
    setSteps(local.map((x, i) => i + 1 + '. ' + x.text).join('\n\n'))
    setName('')
    setDescription('')
    setForm('save')
  }
  const load = async () => {
    const n = ++request.current
    setCatalog(undefined)
    try {
      const raw = await window.studio.invoke({ type: 'catalog', id: t.id })
      if (n === request.current && raw) setCatalog(JSON.parse(raw))
    } catch {
      if (n === request.current) setCatalog({ entries: [], partial: true })
    }
  }
  async function save(action: Action) {
    setBusy(true)
    try {
      await window.studio.invoke(action)
      if (action.type === 'saveSkill') change({ recordFrom: undefined })
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (mac ? e.metaKey : e.ctrlKey) &&
        e.key.toLowerCase() === 'u' &&
        !e.altKey &&
        !e.shiftKey &&
        !document.querySelector('dialog')
      ) {
        e.preventDefault()
        reference()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [reference])
  return (
    <>
      <Popup button={<PlusIcon size={18} />} title="添加" className="add-picker" onOpen={() => void load()}>
        {(dismiss) => {
          const act = (fn: () => void) => () => {
            dismiss()
            fn()
          }
          return (
            <>
              <div className="picker-label">添加</div>
              <button onClick={act(() => reference())}>
                <PaperclipIcon />
                {mac ? '文件和文件夹' : '文件'}
                <kbd className="push">{mac ? '⌘U' : 'Ctrl+U'}</kbd>
              </button>
              {!mac && (
                <button onClick={act(() => reference(true))}>
                  <FileDirectoryIcon />
                  文件夹
                </button>
              )}
              <button disabled title="暂不支持应用快照">
                <DeviceCameraIcon />
                附加应用快照
              </button>
              <button onClick={act(goal)}>
                <GoalIcon />
                目标 <small>{t.goal ? '管理当前目标' : '设置持续目标'}</small>
              </button>
              <button aria-pressed={!!draft.plan} onClick={act(() => change({ plan: !draft.plan }))}>
                <LightBulbIcon />
                计划<small>先制定计划</small>
                {draft.plan && <CheckIcon className="push" />}
              </button>
              <button onClick={act(record)}>
                {recording ? <StopIcon /> : <IssueDraftIcon />}
                {recording ? '结束录制' : '录制技能'}
              </button>
              <button onClick={act(() => setForm('sketch'))}>
                <PencilIcon />
                绘图 <small>绘制草图</small>
              </button>
              {['plugin', 'skill'].map((kind) => {
                const entries = catalog?.entries.filter((x) => x.key.startsWith(kind + ':'))
                if (kind === 'skill' && !entries?.length) return null
                return (
                  <div key={kind}>
                    <div className="picker-label">{kind === 'plugin' ? '插件' : '技能'}</div>
                    {entries?.map((entry) => (
                      <button
                        key={entry.key}
                        onClick={act(() => change({ selection: entry.key, label: entry.label }))}
                      >
                        <PlugIcon />
                        <span className="cut">{entry.label}</span>
                        <small className="cut">{entry.description}</small>
                      </button>
                    ))}
                    {!entries?.length && (
                      <div className="empty-plugin">
                        {!catalog ? '正在读取…' : catalog.partial ? '暂时无法获取' : '暂无可用插件'}
                      </div>
                    )}
                  </div>
                )
              })}
            </>
          )
        }}
      </Popup>
      {form && (
        <Editor
          title={{ goal: '会话目标', record: '录制技能', save: '保存技能', sketch: '绘图' }[form]}
          close={close}
        >
          {form === 'goal' && (
            <>
              <textarea
                aria-label="目标内容"
                placeholder="希望 Codex 持续完成什么？"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
              />
              <small>开始后，Codex 可以连续执行多轮任务。</small>
              <div className="actions">
                {t.goal && (
                  <button disabled={busy} onClick={() => save({ type: 'goal', id: t.id, objective: null })}>
                    清除目标
                  </button>
                )}
                <button
                  className="primary"
                  disabled={busy || !objective.trim()}
                  onClick={() => save({ type: 'goal', id: t.id, objective: objective.trim() })}
                >
                  设置并开始
                </button>
              </div>
            </>
          )}
          {form === 'record' && (
            <>
              <p>只记录你接下来在本会话发送的文字，结束后可编辑保存。</p>
              <div className="actions">
                <button onClick={close}>取消</button>
                <button
                  className="primary"
                  onClick={() => {
                    change({ recordFrom: t.items.length })
                    close()
                  }}
                >
                  开始录制
                </button>
              </div>
            </>
          )}
          {form === 'save' && (
            <>
              <input
                placeholder="技能名，例如 check-build"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <input
                placeholder="何时使用这个技能"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <textarea
                aria-label="技能步骤"
                placeholder="录制步骤"
                value={steps}
                onChange={(e) => setSteps(e.target.value)}
              />
              <small>将保存到当前账号的 Codex 技能目录，请先移除敏感信息。</small>
              <div className="actions">
                <button
                  onClick={() => {
                    change({ recordFrom: undefined })
                    close()
                  }}
                >
                  放弃录制
                </button>
                <button
                  className="primary"
                  disabled={busy || !steps.trim() || !name.trim() || !description.trim()}
                  onClick={() => save({ type: 'saveSkill', id: t.id, name, description, steps })}
                >
                  保存
                </button>
              </div>
            </>
          )}
          {form === 'sketch' && (
            <Sketch
              attach={(image) => {
                change({ sketch: image })
                close()
              }}
            />
          )}
          {error && <p role="alert">{error}</p>}
        </Editor>
      )}
    </>
  )
}

export function DraftBar({ thread: t, draft, change }: Pick<Props, 'thread' | 'draft' | 'change'>) {
  if (!t.goal && !draft.plan && !draft.selection && !draft.sketch && draft.recordFrom === undefined)
    return null
  return (
    <div className="draft-badges row">
      {t.goal && (
        <span className="cut" title={t.goal.objective}>
          <GoalIcon /> {t.goal.objective}
        </span>
      )}
      {draft.recordFrom !== undefined && <span className="recording">录制中</span>}
      {draft.plan && (
        <button onClick={() => change({ plan: false })}>
          计划
          <XIcon size={12} />
        </button>
      )}
      {draft.selection && (
        <button onClick={() => change({ selection: undefined, label: undefined })}>
          {draft.label}
          <XIcon size={12} />
        </button>
      )}
      {draft.sketch && (
        <button onClick={() => change({ sketch: undefined })}>
          <img width={42} src={draft.sketch} alt="草图" />
          <XIcon size={12} />
        </button>
      )}
    </div>
  )
}
