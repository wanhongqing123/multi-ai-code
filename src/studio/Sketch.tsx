import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  CheckIcon,
  CircleIcon,
  PencilIcon,
  RedoIcon,
  SquareCircleIcon,
  SquareIcon,
  TrashIcon,
  TypographyIcon,
  UndoIcon,
  XIcon
} from '@primer/octicons-react'
import './sketch.css'

const colors = [
  '#000000',
  '#6b7280',
  '#92400e',
  '#dc2626',
  '#f97316',
  '#f59e0b',
  '#16a34a',
  '#0d9488',
  '#06b6d4',
  '#2563eb',
  '#4f46e5',
  '#9333ea',
  '#db2777'
]
const size = 760
type Point = { x: number; y: number }
type Mark = {
  kind: 'pen' | 'text' | 'rect' | 'ellipse'
  color: string
  width: number
  points: Point[]
  text?: string
}
type Tool = Mark['kind'] | 'move' | 'erase'
type Gesture = { id: number; start: Point; marks: Mark[]; index?: number; original?: Mark }

// Use a fixed logical square so resize, Retina export and hit testing all agree.
// Store strokes, not a full bitmap for every pointer event.
function pathOf(mark: Mark) {
  const path = new Path2D()
  const [a, b] = mark.points
  if (mark.kind === 'rect') path.rect(a.x, a.y, b.x - a.x, b.y - a.y)
  else if (mark.kind === 'ellipse') {
    path.ellipse(
      (a.x + b.x) / 2,
      (a.y + b.y) / 2,
      Math.abs(a.x - b.x) / 2,
      Math.abs(a.y - b.y) / 2,
      0,
      0,
      Math.PI * 2
    )
  } else {
    path.moveTo(a.x, a.y)
    for (const p of mark.points) path.lineTo(p.x, p.y)
    if (!b) path.lineTo(a.x + 0.01, a.y)
  }
  return path
}

function paint(canvas: HTMLCanvasElement, marks: Mark[]) {
  const ctx = canvas.getContext('2d')!
  ctx.save()
  const scale = canvas.width / size
  ctx.scale(scale, scale)
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, size, size)
  ctx.lineJoin = ctx.lineCap = 'round'
  for (const mark of marks) {
    ctx.fillStyle = ctx.strokeStyle = mark.color
    ctx.lineWidth = mark.width
    if (mark.kind === 'text') {
      const [p] = mark.points
      ctx.font = '22px sans-serif'
      ctx.textBaseline = 'top'
      ctx.fillText(mark.text!, p.x, p.y, size - p.x)
    } else ctx.stroke(pathOf(mark))
  }
  ctx.restore()
}

// Move and erase operate on whole objects, starting with the topmost match.
function hit(canvas: HTMLCanvasElement, marks: Mark[], p: Point) {
  const ctx = canvas.getContext('2d')!
  ctx.font = '22px sans-serif'
  ctx.lineCap = 'round'
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i]
    if (m.kind === 'text') {
      const [a] = m.points
      if (p.x >= a.x && p.x <= a.x + ctx.measureText(m.text!).width && p.y >= a.y && p.y <= a.y + 26)
        return i
    } else {
      ctx.lineWidth = m.width + 10
      const path = pathOf(m)
      if (ctx.isPointInStroke(path, p.x, p.y) || (m.kind !== 'pen' && ctx.isPointInPath(path, p.x, p.y)))
        return i
    }
  }
  return -1
}

export function Sketch({ close, attach }: { close: () => void; attach: (image: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Gesture>()
  const [history, setHistory] = useState<Mark[][]>([[]])
  const [index, setIndex] = useState(0)
  const marks = history[index]
  const [color, setColor] = useState(colors[0])
  const [width, setWidth] = useState(3)
  const [tool, setTool] = useState<Tool>('pen')
  const [shapes, setShapes] = useState(false)
  const [typing, setTyping] = useState<Point>()
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    dialog.current!.showModal()
  }, [])
  useLayoutEffect(() => {
    paint(canvas.current!, marks)
  }, [marks])
  function commit(next: Mark[]) {
    if (next === marks) return
    const stack = [...history.slice(0, index + 1), next].slice(-81)
    setHistory(stack)
    setIndex(stack.length - 1)
    setError('')
  }
  function point(e: PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    const limit = (n: number) => Math.min(size, Math.max(0, n))
    return {
      x: limit(((e.clientX - r.left) * size) / r.width),
      y: limit(((e.clientY - r.top) * size) / r.height)
    }
  }
  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (gesture.current || e.button !== 0 || !e.isPrimary) return
    setShapes(false)
    const p = point(e)
    if (typing) return
    if (tool === 'text') {
      // Prevent the canvas mousedown from immediately blurring the new text field.
      e.preventDefault()
      setTyping({ x: Math.min(p.x, size - 90), y: Math.min(p.y, size - 35) })
      return
    }
    const g: Gesture = { id: e.pointerId, start: p, marks }
    if (tool === 'move') {
      const i = hit(e.currentTarget, marks, p)
      if (i < 0) return
      g.index = i
      g.original = marks[i]
    } else if (tool !== 'erase') {
      g.marks = [...marks, { kind: tool, color, width, points: tool === 'pen' ? [p] : [p, p] }]
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = g
    if (tool === 'erase' || tool === 'pen') drag(e)
  }
  function drag(e: PointerEvent<HTMLCanvasElement>) {
    const g = gesture.current
    if (!g || e.pointerId !== g.id) return
    const p = point(e)
    if (tool === 'erase') {
      const i = hit(e.currentTarget, g.marks, p)
      if (i >= 0) g.marks = g.marks.filter((_, n) => n !== i)
    } else if (g.original && g.index !== undefined) {
      g.marks = marks.slice()
      g.marks[g.index] = {
        ...g.original,
        points: g.original.points.map((a) => ({
          x: a.x + p.x - g.start.x,
          y: a.y + p.y - g.start.y
        }))
      }
    } else {
      // Only the newly allocated mark is mutable during this gesture.
      const m = g.marks[g.marks.length - 1]
      if (m.kind === 'pen') m.points.push(p)
      else m.points[1] = p
    }
    paint(e.currentTarget, g.marks)
  }
  function finish(e: PointerEvent<HTMLCanvasElement>) {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    if (e.type === 'pointerup' && tool !== 'erase') drag(e)
    gesture.current = undefined
    const last = g.marks.at(-1)
    const emptyShape =
      (tool === 'rect' || tool === 'ellipse') &&
      last &&
      (last.points[0].x === last.points[1].x || last.points[0].y === last.points[1].y)
    if (e.type === 'pointerup' && !emptyShape) commit(g.marks)
    else paint(e.currentTarget, marks)
  }
  function choose(next: Tool) {
    setTool(next)
    setShapes(false)
  }
  function done() {
    if (!marks.length) return
    const url = canvas.current!.toDataURL('image/png')
    if (url.length > 1500000) return setError('草图过大，请减少笔画后再试')
    attach(url)
  }
  const shape = tool === 'rect' || tool === 'ellipse'
  return (
    <dialog
      className="sketch"
      ref={dialog}
      aria-label="绘图"
      onCancel={close}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || gesture.current) return
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault()
          setIndex(Math.min(history.length - 1, Math.max(0, index + (e.shiftKey ? 1 : -1))))
        }
      }}
    >
      <canvas
        ref={canvas}
        width={size * 2}
        height={size * 2}
        aria-label="草图画布"
        data-tool={tool}
        onPointerDown={begin}
        onPointerMove={drag}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
      />
      {typing && (
        <input
          autoFocus
          className="sketch-text"
          aria-label="草图文字"
          maxLength={120}
          style={{
            left: (typing.x / size) * 100 + '%',
            top: (typing.y / size) * 100 + '%',
            maxWidth: ((size - typing.x) / size) * 100 + '%',
            color
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.preventDefault()
              e.currentTarget.value = ''
              setTyping(undefined)
            }
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={(e) => {
            const text = e.currentTarget.value.trim()
            if (text) commit([...marks, { kind: 'text', points: [typing], text, color, width }])
            setTyping(undefined)
          }}
        />
      )}
      <button className="sketch-close" title="关闭" onClick={close}>
        <XIcon />
      </button>
      <div className="sketch-tools" role="group" aria-label="绘图工具">
        <button title="选择并移动" aria-pressed={tool === 'move'} onClick={() => choose('move')}>
          <svg
            viewBox="0 0 20 20"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d="M3 3 17 8 10 11 7 17Z" strokeLinejoin="round" />
          </svg>
        </button>
        <button title="画笔" aria-pressed={tool === 'pen'} onClick={() => choose('pen')}>
          <PencilIcon />
        </button>
        <button title="文字" aria-pressed={tool === 'text'} onClick={() => choose('text')}>
          <TypographyIcon />
        </button>
        <button title="形状" aria-pressed={shape} aria-expanded={shapes} onClick={() => setShapes(!shapes)}>
          <SquareCircleIcon />
        </button>
        <button title="橡皮擦" aria-pressed={tool === 'erase'} onClick={() => choose('erase')}>
          <svg
            viewBox="0 0 20 20"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M7 17 2 12 12 2 18 8 9 17H7ZM6 8l6 6m-3 3h8" strokeLinejoin="round" />
          </svg>
        </button>
        {shapes && (
          <div className="sketch-shapes">
            <button title="矩形" onClick={() => choose('rect')}>
              <SquareIcon />
            </button>
            <button title="椭圆" onClick={() => choose('ellipse')}>
              <CircleIcon />
            </button>
          </div>
        )}
      </div>
      <div className="sketch-history">
        <button title="清空" disabled={!marks.length} onClick={() => commit([])}>
          <TrashIcon />
        </button>
        <button title="撤销" disabled={!index} onClick={() => setIndex(index - 1)}>
          <UndoIcon />
        </button>
        <button title="重做" disabled={index === history.length - 1} onClick={() => setIndex(index + 1)}>
          <RedoIcon />
        </button>
      </div>
      <input
        type="range"
        aria-label="笔画粗细"
        value={width}
        min={1}
        max={16}
        onChange={(e) => setWidth(Number(e.target.value))}
      />
      <div className="sketch-colors">
        <input
          type="color"
          aria-label="自定义颜色"
          value={color}
          onChange={(e) => setColor(e.target.value)}
        />
        {colors.map((c) => (
          <button
            key={c}
            title={c}
            style={{ background: c }}
            aria-pressed={color === c}
            onClick={() => setColor(c)}
          />
        ))}
      </div>
      {error && <div role="alert">{error}</div>}
      <button
        className="sketch-done"
        title="添加草图"
        aria-label="添加草图"
        disabled={!marks.length && !typing}
        onClick={done}
      >
        <CheckIcon size={18} />
      </button>
    </dialog>
  )
}
