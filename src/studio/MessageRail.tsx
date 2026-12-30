import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { Item } from '../../electron/studio/types'

// One stop per user input, independent of how many tool items each turn emits.
// Track the current viewport instead of assuming that all messages are equal height.
export function MessageRail({ items, stream }: { items: Item[]; stream: RefObject<HTMLDivElement> }) {
  const [index, setIndex] = useState(0)
  const [height, setHeight] = useState(0)
  const [hover, setHover] = useState<number>()
  const messages = useMemo(() => items.filter((m) => m.kind === 'user'), [items])
  useEffect(() => {
    const el = stream.current
    if (!el || messages.length < 2) return
    // The live collection follows keyed replacements. Bubble order is
    // monotonic even when images load or a collapsed tool changes height.
    const anchors = el.getElementsByClassName('bubble')
    const measure = () => {
      const { clientHeight, scrollHeight, scrollTop } = el
      setHeight(scrollHeight > clientHeight + 2 ? clientHeight : 0)
      if (scrollTop + clientHeight >= scrollHeight - 2) {
        setIndex(Math.max(0, anchors.length - 1))
        return
      }
      // Read only the positions needed to find the last visible stop above
      // the one-third line. Never scan the full transcript on every scroll.
      const line = el.getBoundingClientRect().top + clientHeight * 0.33
      let lo = 0, hi = anchors.length
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2)
        if (anchors[mid].getBoundingClientRect().top <= line) lo = mid + 1
        else hi = mid
      }
      setIndex(Math.max(0, lo - 1))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const article = el.querySelector('article')
    if (article) observer.observe(article)
    el.addEventListener('scroll', measure, { passive: true })
    measure()
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [stream, messages.length])
  if (!height || messages.length < 2) return null
  const max = Math.max(2, Math.floor((height - 64) / 11))
  const start = Math.max(0, Math.min(index - Math.floor(max / 2), messages.length - max))
  return (
    <div className="message-rail" aria-label="消息导航" role="navigation">
      {messages.slice(start, start + max).map((m, i) => {
        const n = start + i
        return (
          <button
            type="button"
            key={m.id}
            aria-label={'跳到第 ' + (n + 1) + ' 条消息'}
            aria-current={n === index}
            onMouseEnter={() => setHover(n)}
            onMouseLeave={() => setHover(undefined)}
            onFocus={() => setHover(n)}
            onBlur={() => setHover(undefined)}
            onClick={() => {
              const el = stream.current,
                anchor = el?.getElementsByClassName('bubble')[n]
              if (!el || !anchor) return
              el.scrollTo({
                top: el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - 18,
                behavior: 'smooth'
              })
            }}
          >
            {hover === n && (
              <span>{m.text.slice(0, 100) || m.attachments?.[0]?.name || (m.sketch && '草图')}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
