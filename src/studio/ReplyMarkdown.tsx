import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DeviceMobileIcon, XIcon } from '@primer/octicons-react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { replyWebUrl } from '../../electron/util/externalUrl'
import type { Action, Item } from '../../electron/studio/types'
import './replyFiles.css'

type Run = (a: Action) => Promise<string | undefined>
type Source = { id: string; message: string; connected: boolean; generated?: Item['generated'] }
const LocalReply = createContext<(Source & { run: Run }) | undefined>(undefined)

// Preserve local absolute paths through Markdown's transform, but never emit a
// local destination into a DOM href/src. The host resolves the actual file.
const localAbsolute = /^(?:[a-z]:(?:\/|%5c)|file:\/\/\/(?!\/))/i
function local(href: string | undefined): href is string {
  return !!href && !/^(?:[/\\]{2}|#|\?)/.test(href) && (!href.includes(':') || localAbsolute.test(href))
}

// An image may be a Markdown link rather than an embedded picture.
// Both open the same viewer without navigating away from the conversation.
function Zoom({ src, alt, close }: { src: string; alt: string; close: () => void }) {
  return createPortal(
    <dialog className="sketch-preview reply-zoom" aria-label={alt}
      ref={el => { if (el && !el.open) el.showModal() }} onCancel={close}>
      <img src={src} alt={alt} />
      <button aria-label="关闭" onClick={close}><XIcon /></button>
    </dialog>, document.body
  )
}

function Preview({ action, alt }: {
  action: Pick<Extract<Action, { type: 'replyFile' }>, 'id' | 'message' | 'href'>
  alt: string
}) {
  const [src, set] = useState<string>()
  const [zoom, show] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const { id, message, href } = action
  // Only read images near the viewport. Scrolling through saved history
  // must not upload anything or load a remote resource.
  useEffect(() => {
    let stale = false
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      void window.studio.invoke({ type: 'replyFile', id, message, href, operation: 'preview' })
        .then(url => { if (!stale) set(url || '') })
        .catch(() => { if (!stale) set('') })
    }, { rootMargin: '300px' })
    observer.observe(ref.current!)
    return () => { stale = true; observer.disconnect() }
  }, [id, message, href])
  return <>
    <button ref={ref} className="reply-photo" title="查看原图" disabled={!src} onClick={() => show(true)}>
      {src ? <img src={src} alt={alt} onError={() => set('')} /> :
        <span>{alt} · {src === '' ? '图片不可用' : '正在载入'}</span>}
    </button>
    {zoom && src && <Zoom src={src} alt={alt} close={() => show(false)} />}
  </>
}

function LocalFile({ href, alt, children }: { href: string; alt?: string; children?: React.ReactNode }) {
  const source = useContext(LocalReply)
  const [sending, busy] = useState(false)
  const [image, setImage] = useState<string>()
  if (!source) return <span>{alt ?? children}</span>
  const { id, message, run, connected } = source
  const sync = source.generated?.delivery
  const action = { type: 'replyFile' as const, id, message, href }
  const open = async () => {
    if (/\.(png|jpe?g|gif|webp)$/i.test(href)) {
      const url = await run({ ...action, operation: 'preview' })
      if (url?.startsWith('data:image/')) setImage(url)
    } else await run({ ...action, operation: 'open' })
  }
  return (
    <span className={alt ? 'reply-local image' : 'reply-local'}>
      {alt ? <Preview action={action} alt={alt} /> :
        <button className="reply-document" title={href} onClick={open}>
          {children}
        </button>}
      {image && <Zoom src={image} alt="查看原图" close={() => setImage(undefined)} />}
      {sync && <span role="status" className="reply-delivery">
        {sync === 'accepted' ? '已同步至 MaiChat' : sync === 'queued' ? '等待同步至 MaiChat' : '图片同步失败'}
      </span>}
      {connected && sync !== 'queued' && sync !== 'accepted' && (
        <button className="reply-share" title="发送到 MaiChat 手机" aria-label="发送到 MaiChat 手机"
          disabled={sending} onClick={async event => {
            if (!event.isTrusted) return
            busy(true)
            try { await run({ ...action, operation: 'share' }) } finally { busy(false) }
          }}>
          <DeviceMobileIcon size={15} />{alt && (sending ? '处理中…' : '发送到手机')}
        </button>
      )}
    </span>
  )
}

// Stable components preserve keyboard focus across snapshots. A linked
// image handles its own click, avoiding nested interactive elements.
const components: Components = {
  img: ({ src, alt }) => local(src)
    ? <LocalFile key={src} href={src} alt={alt || '图片'} />
    : <span>{alt}</span>,
  a: ({ children, href, node }) => {
    if (node?.children.some(c => c.type === 'element' && c.tagName === 'img' && local(String(c.properties.src || ''))))
      return <>{children}</>
    const url = replyWebUrl(href)
    if (url) return <a href={url} title={url}>{children}</a>
    return local(href) ? <LocalFile key={href} href={href}>{children}</LocalFile> : <span>{children}</span>
  }
}

// IPC snapshots clone every item, even when only one tool changes.
// Cache parsing by text while keeping link permissions and delivery state live
// through LocalReply context. The cache is released with the mounted reply.
const MarkdownBody = React.memo(function MarkdownBody({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}
      urlTransform={url => localAbsolute.test(url) ? url : defaultUrlTransform(url)}>
      {text}
    </ReactMarkdown>
  )
})

export function ReplyMarkdown({ text, run, source }: { text: string; run: Run; source?: Source }) {
  // Peer replies never receive access to this machine's workspace.
  const open = (event: React.MouseEvent<HTMLDivElement>) => {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link) return
    event.preventDefault()
    if (event.isTrusted && (event.button === 0 || event.button === 1))
      void run({ type: 'openReplyLink', url: link.href })
  }
  return (
    <LocalReply.Provider value={source && { ...source, run }}>
      <div className="prose" onClick={open} onAuxClick={open}>
        <MarkdownBody text={text} />
      </div>
    </LocalReply.Provider>
  )
}
