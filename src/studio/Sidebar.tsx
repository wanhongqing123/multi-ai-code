import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

const preference = 'maistudio.sidebar.width'
const minimum = 224
const chatMinimum = 500

function readWidth() {
  try {
    const value = Number(localStorage.getItem(preference))
    if (Number.isSafeInteger(value) && value >= minimum) return value
  } catch {
    // Storage may be disabled. The handle still works in the open window.
  }
}

// Isolate pointer updates from the transcript. The visible width may shrink
// temporarily without overwriting the user's preferred width on a large screen.
export function Sidebar({ children, hasRail }: { children: ReactNode; hasRail: boolean }) {
  const [width, resize] = useState(readWidth)
  const [layout, setLayout] = useState({ viewport: window.innerWidth, reserved: 0 })
  const drag = useRef<{ pointer: number; start: number; size: number; previous?: number }>()
  useLayoutEffect(() => {
    // Narrow windows overlay the inspector rather than allocating it a column.
    const rail = hasRail ? document.querySelector<HTMLElement>('.pane > .rail') : null
    function measure() {
      const reserved = rail && getComputedStyle(rail).position !== 'absolute' ? rail.offsetWidth : 0
      setLayout({ viewport: window.innerWidth, reserved })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [hasRail])

  const available = layout.viewport - layout.reserved - chatMinimum
  const maximum = Math.max(minimum, Math.min(Math.floor(layout.viewport / 2), available))
  const bounded = (n: number) => Math.min(maximum, Math.max(minimum, Math.round(n)))
  const visible = bounded(width ?? (layout.viewport <= 1120 ? 237 : 265))

  function commit(value?: number) {
    resize(value)
    try {
      if (value == null) localStorage.removeItem(preference)
      else localStorage.setItem(preference, String(value))
    } catch {
      // Keep resizing available even if a preference cannot be saved.
    }
  }

  return (
    <aside style={{ width: visible }}>
      {children}
      <div
        className="sidebar-resize"
        title="左右拖动调整侧栏宽度，双击恢复默认"
        role="separator"
        aria-label="侧栏宽度"
        aria-orientation="vertical"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={visible}
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary || drag.current) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { pointer: e.pointerId, start: e.clientX, size: visible, previous: width }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d?.pointer === e.pointerId) resize(bounded(d.size + e.clientX - d.start))
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (d?.pointer !== e.pointerId) return
          drag.current = undefined
          const next = bounded(d.size + e.clientX - d.start)
          if (next === d.size) resize(d.previous)
          else commit(next)
        }}
        onLostPointerCapture={(e) => {
          if (drag.current?.pointer !== e.pointerId) return
          resize(drag.current.previous)
          drag.current = undefined
        }}
        onDoubleClick={() => commit()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') commit(bounded(visible - 16))
          else if (e.key === 'ArrowRight') commit(bounded(visible + 16))
          else if (e.key === 'Home') commit(minimum)
          else if (e.key === 'End') commit(maximum)
          else if (e.key === 'Enter') commit()
          else return
          e.preventDefault()
        }}
      />
    </aside>
  )
}
