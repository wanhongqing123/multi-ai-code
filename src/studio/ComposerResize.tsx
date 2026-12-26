import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const preference = 'maistudio.composer.height'
const initial = 49
const minimum = 32

function readHeight() {
  try {
    const n = Number(localStorage.getItem(preference))
    if (Number.isSafeInteger(n) && n >= minimum) return n
  } catch {
    // Restricted storage still permits resizing the open composer.
  }
  return initial
}

// Keep pointer traffic local to the handle, without rerendering the transcript.
// Each session remounts the editor and uses the same desktop layout preference.
export function ComposerResize({
  editor,
  stream,
  stick
}: {
  editor: RefObject<HTMLTextAreaElement>
  stream: RefObject<HTMLDivElement>
  stick: RefObject<boolean>
}) {
  const [height, resize] = useState(readHeight)
  const [limit, setLimit] = useState(initial)
  const drag = useRef<{ pointer: number; start: number; size: number; previous: number }>()
  const visible = Math.min(height, limit)

  useLayoutEffect(() => {
    const field = editor.current!
    const footer = field.closest('footer')!
    const chat = footer.closest('.chat')!
    // Measure the other controls too: approval cards, files and draft badges
    // can appear while typing. A temporary clamp must not erase the preference.
    function measure() {
      const available = chat.clientHeight
      const controls = footer.offsetHeight - field.offsetHeight
      setLimit(Math.max(minimum, Math.min(Math.floor(available * 0.6), available - controls - 100)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(chat)
    observer.observe(footer)
    return () => observer.disconnect()
  }, [editor])

  useLayoutEffect(() => {
    editor.current!.style.height = visible + 'px'
    const list = stream.current
    if (list && stick.current) list.scrollTop = list.scrollHeight
  }, [editor, stream, stick, visible])

  function commit(next: number) {
    resize(next)
    try {
      if (next === initial) localStorage.removeItem(preference)
      else localStorage.setItem(preference, String(next))
    } catch {
      // The resize remains usable for this session.
    }
  }

  function bounded(n: number) {
    return Math.max(minimum, Math.min(Math.round(n), limit))
  }

  return (
    <div
      className="composer-resize"
      title="上下拖动调整输入框高度，双击恢复默认"
      role="separator"
      aria-label="输入框高度"
      aria-orientation="horizontal"
      aria-valuemin={minimum}
      aria-valuemax={limit}
      aria-valuenow={visible}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || drag.current) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { pointer: e.pointerId, start: e.clientY, size: visible, previous: height }
      }}
      onPointerMove={(e) => {
        const active = drag.current
        if (active?.pointer === e.pointerId) resize(bounded(active.size + active.start - e.clientY))
      }}
      onPointerUp={(e) => {
        const active = drag.current
        if (active?.pointer !== e.pointerId) return
        drag.current = undefined
        const next = bounded(active.size + active.start - e.clientY)
        if (next === active.size) resize(active.previous)
        else commit(next)
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.pointer === e.pointerId) {
          resize(drag.current.previous)
          drag.current = undefined
        }
      }}
      onDoubleClick={() => commit(initial)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') commit(bounded(visible + 24))
        else if (e.key === 'ArrowDown') commit(bounded(visible - 24))
        else if (e.key === 'Home') commit(minimum)
        else if (e.key === 'End') commit(limit)
        else if (e.key === 'Enter') commit(initial)
        else return
        e.preventDefault()
      }}
    />
  )
}
