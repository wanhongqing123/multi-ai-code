import React, { useEffect, useRef, useState } from 'react'
import { FileDirectoryIcon, FileIcon, ImageIcon, XIcon } from '@primer/octicons-react'
import { audioMime } from '../../electron/studio/audio'
import { imageMime, studioMediaLimit } from '../../electron/remote-im/attachment'
import type { Item, Picked } from '../../electron/studio/types'
import './attachments.css'

// Capture File objects synchronously: the browser clears DataTransfer when
// the event returns. Text-only clipboard and drag operations remain native.
export async function transferred(data: DataTransfer) {
  const files = Array.from(data.files)
  const entries = Array.from(data.items).filter((x) => x.kind === 'file')
  const folders = entries.map((x) => x.webkitGetAsEntry?.()?.isDirectory)
  if (!files.length || files.length > 12) throw Error('每次请选择 1 到 12 个附件')
  const result: Picked[] = []
  let total = 0
  for (const [i, file] of files.entries()) {
    const { name, size } = file
    const mime = imageMime(name) || audioMime(name)
    if (folders[i] || !mime) {
      const path = window.studio.filePath(file)
      if (!path) throw Error('请先保存该文件，再通过加号添加')
      result.push({ path, name, kind: folders[i] ? 'folder' : 'file', size })
    } else {
      if ((total += size) > studioMediaLimit) throw Error('图片和语音总大小不能超过 28 MB')
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(Error('无法读取附件'))
        reader.readAsDataURL(file.slice(0, size, mime))
      })
      result.push({ kind: audioMime(name) ? 'audio' : 'image', name, size, url })
    }
  }
  return result
}

function Photo({
  file,
  thread,
  message,
  index
}: {
  file: Picked
  thread: string
  message?: string
  index: number
}) {
  const [src, set] = useState(file.url)
  const [preview, show] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // History may span hundreds of turns. Fetch BLOBs near the viewport only.
  useEffect(() => {
    if (!message) {
      set(file.url)
      return
    }
    let stale = false
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        void window.studio
          .invoke({ type: 'picture', id: thread, message, index })
          .then((url) => {
            if (!stale) set(url || '')
          })
          .catch(() => {
            if (!stale) set('')
          })
      },
      { rootMargin: '300px' }
    )
    observer.observe(button.current!)
    return () => {
      stale = true
      observer.disconnect()
    }
  }, [thread, message, index, file.url])
  return (
    <>
      <button
        className="media-photo"
        title={file.name}
        disabled={!src}
        ref={button}
        onClick={() => show(true)}
      >
        {src === '' ? '图片不可用' : <img alt={file.name} src={src} onError={() => set('')} />}
      </button>
      {preview && (
        <dialog
          className="sketch-preview"
          aria-label={file.name}
          ref={(el) => {
            if (el && !el.open) el.showModal()
          }}
          onCancel={() => show(false)}
        >
          <img src={src} alt={file.name} />
          <button aria-label="关闭" onClick={() => show(false)}>
            <XIcon />
          </button>
        </dialog>
      )}
    </>
  )
}

// Render native controls immediately. History bytes stay in SQLite until
// the clip approaches the viewport, and drafts use their existing URL.
function Clip({
  file,
  thread,
  message,
  index
}: {
  file: Picked
  thread: string
  message?: string
  index: number
}) {
  const player = useRef<HTMLAudioElement>(null)
  // An empty URL records a failed read or decode. Retrying remounts the
  // player and observer, while switching messages cancels late results.
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!message || src !== undefined || !player.current) return
    let stale = false
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || stale) return
        observer.disconnect()
        void window.studio
          .invoke({ type: 'audio', id: thread, message, index })
          .then((url) => {
            if (!stale) setSrc(url || '')
          })
          .catch(() => {
            if (!stale) setSrc('')
          })
      },
      { rootMargin: '300px' }
    )
    observer.observe(player.current)
    return () => {
      stale = true
      observer.disconnect()
    }
  }, [thread, message, index, src])
  if (message && src === '')
    return (
      <button className="media-file" onClick={() => setSrc(undefined)}>
        语音不可用，点击重试
      </button>
    )
  return (
    <audio
      ref={player}
      className="voice-clip"
      controls
      preload="metadata"
      aria-label={file.name}
      src={message ? src : file.url}
      onError={message && src ? () => setSrc('') : undefined}
    />
  )
}

export function Attachments({
  files,
  thread,
  message,
  remove
}: {
  files?: Picked[]
  thread: string
  message?: string
  remove?: (i: number) => void
}) {
  if (!files?.length) return null
  let photo = 0,
    clip = 0
  return (
    <div className={message ? 'media-list sent-media' : 'media-list draft-media'}>
      {files.map((f, i) => (
        <div key={i} className="media-entry">
          {f.kind === 'audio' ? (
            <Clip
              key={thread + ':' + (message ?? '') + ':' + i}
              thread={thread}
              file={f}
              message={message}
              index={clip++}
            />
          ) : f.kind === 'image' ? (
            <Photo thread={thread} file={f} message={message} index={photo++} />
          ) : (
            <div className="media-file" title={f.path}>
              {f.kind === 'folder' ? <FileDirectoryIcon size={19} /> : <FileIcon size={19} />}
              <div>
                <strong className="cut">{f.name}</strong>
                <small>
                  {f.kind === 'folder'
                    ? '文件夹'
                    : f.size == null
                      ? '文件'
                      : f.size < 1048576
                        ? Math.ceil(f.size / 1024) + ' KB'
                        : (f.size / 1048576).toFixed(1) + ' MB'}
                </small>
              </div>
            </div>
          )}
          {remove && (
            <button className="media-remove" aria-label={'移除 ' + f.name} onClick={() => remove(i)}>
              <XIcon size={12} />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

// Manual and model-initiated shares use the same delivery record. A
// filename alone (including legacy HTML reports) proves neither a share
// nor a change. Leave text-only peer history and media previews alone.
export function isFileShare(item: Item) {
  return item.kind === 'peer' && !!item.attachments?.length && item.attachments.every(f => f.kind === 'file')
}

export function SharedFiles({ item, thread }: { item: Item; thread: string }) {
  const files = item.attachments
  // Mailbox stores the filename as fallback text. Keep a genuine caption,
  // but don't repeat that fallback next to the attachment.
  const caption = files?.length === 1 && item.text === files[0].name ? '' : item.text
  return (
    <div id={'input-' + item.id} className="note peer file-share">
      <b>{item.title}</b>
      {item.status && <small>{item.status}</small>}
      <Attachments files={files} thread={thread} message={item.id} />
      {caption}
    </div>
  )
}

// Source links return to the exact input. Never execute an attachment or
// reinterpret a path from model output as a local link.
export const Sources = React.memo(function Sources({ items }: { items: Item[] }) {
  const [all, expand] = useState(false)
  const sources = items
    .flatMap((item) => {
      const files: Picked[] = [...(item.attachments ?? [])]
      if (item.sketch) files.push({ kind: 'image', name: '草图' })
      return files.map((file, index) => ({ file, index, id: item.id }))
    })
    .reverse()
  if (!sources.length) return null
  return (
    <section className="media-sources">
      <h3>
        来源 <span className="pill">{sources.length}</span>
      </h3>
      {(all ? sources : sources.slice(0, 4)).map(({ file, index, id }) => (
        <button
          key={id + ':' + index}
          title={file.path || file.name}
          onClick={() => {
            document.getElementById('input-' + id)?.scrollIntoView({ block: 'center' })
          }}
        >
          {file.kind === 'image' ? (
            <ImageIcon />
          ) : file.kind === 'folder' ? (
            <FileDirectoryIcon />
          ) : (
            <FileIcon />
          )}
          <span className="cut">{file.name}</span>
        </button>
      ))}
      {sources.length > 4 && <button onClick={() => expand(!all)}>{all ? '收起' : '查看全部'}</button>}
    </section>
  )
})
