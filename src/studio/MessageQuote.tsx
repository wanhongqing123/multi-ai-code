import { useEffect, useLayoutEffect, useRef } from 'react'
import { CopyIcon, QuoteIcon, XIcon } from '@primer/octicons-react'
import type { Item } from '../../electron/studio/types'
import './messageQuote.css'

// Use the same plain Markdown envelope as the MaiChat workstation composer.
// Never include rendering metadata, paths from attachments, or tool arguments.
export function excerpt(item: Item) {
  if (item.kind !== 'user' && item.kind !== 'assistant' && item.kind !== 'peer') return ''
  const text = item.text.replace(/\r\n?/g, '\n').trim()
  if (!text) {
    const kind = item.attachments?.[0]?.kind
    if (kind === 'image' || item.sketch) return '[图片]'
    return kind === 'audio' ? '[语音]' : kind ? '[文件]' : ''
  }
  if (text.length <= 600) return text
  const end = /[\uD800-\uDBFF]/.test(text[599]) ? 599 : 600
  return text.slice(0, end) + '…'
}

export function compose(text: string, quote?: string) {
  return quote ? '> ' + quote.replace(/\n/g, '\n> ') + '\n\n' + text : text
}

export function QuoteBar({ quote, cancel, disabled }: { quote: string; cancel: () => void; disabled?: boolean }) {
  return (
    <div className="quote-bar row">
      <QuoteIcon size={16} />
      <span className="cut" title={quote}>{quote}</span>
      <button aria-label="取消引用" title="取消引用" disabled={disabled} onClick={cancel}>
        <XIcon size={16} />
      </button>
    </div>
  )
}

export type QuoteTarget = { key: string; quote: string; copy: string; x: number; y: number }

export function QuoteMenu({ target, close, choose }: {
  target: QuoteTarget
  close: () => void
  choose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = ref.current!
    menu.style.left = Math.max(6, Math.min(target.x, innerWidth - menu.offsetWidth - 6)) + 'px'
    menu.style.top = Math.max(6, Math.min(target.y, innerHeight - menu.offsetHeight - 6)) + 'px'
    menu.querySelector('button')?.focus({ preventScroll: true })
  }, [target])
  useEffect(() => {
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [close])
  return (
    <div ref={ref} role="menu" className="popover quote-menu" onKeyDown={(e) => {
      if (e.key === 'Escape' || e.key === 'Tab') close()
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
        buttons.find(b => b !== document.activeElement)?.focus()
      }
    }}>
      <button role="menuitem" onClick={choose}><QuoteIcon />引用</button>
      {target.copy && (
        <button role="menuitem" onClick={() => {
          void navigator.clipboard.writeText(target.copy)
          close()
        }}><CopyIcon />复制</button>
      )}
    </div>
  )
}
