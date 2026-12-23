import { useEffect, useState, type RefObject } from 'react'
import type { Item } from '../../electron/studio/types'

// One stop per user input, independent of how many tool items each turn emits.
// Track the current viewport instead of assuming that all messages are equal height.
export function MessageRail({ items, stream }: { items: Item[]; stream: RefObject<HTMLDivElement> }) {
  const [index, setIndex] = useState(0)
  const [height, setHeight] = useState(0)
  const [hover, setHover] = useState<number>()
  const messages = items.filter((m) => m.kind === 'user')
  useEffect(() => {
    const el = stream.current
    if (!el || messages.length < 2) return
    const measure = () => {
      const anchors = el.querySelectorAll<HTMLElement>('article .bubble')
      const top = el.getBoundingClientRect().top
      let active = 0
      anchors.forEach((a, i) => {
        if (a.getBoundingClientRect().top <= top + el.clientHeight * 0.33) active = i
      })
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) active = anchors.length - 1
      setHeight(el.scrollHeight > el.clientHeight + 2 ? el.clientHeight : 0)
      setIndex(active)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const article = el.querySelector('article')
    if (article) observer.observe(article)
    el.addEventListener('scroll', measure)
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
                anchor = el?.querySelectorAll<HTMLElement>('article .bubble')[n]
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
