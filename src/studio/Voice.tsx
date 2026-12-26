import { useEffect, useRef, useState } from 'react'
import { XIcon } from '@primer/octicons-react'
import type { Picked } from '../../electron/studio/types'

// The parent keys this component by session. Discard a pending permission
// request or recorder on unmount, including during logout and peer selection.
export function Voice({
  disabled,
  add,
  busy,
  error
}: {
  disabled: boolean
  add: (file: Picked) => void
  busy: (value: boolean) => void
  error: (message: string) => void
}) {
  const [phase, set] = useState<'idle' | 'pending' | 'recording' | 'saving'>('idle')
  const [seconds, elapsed] = useState(0)
  const current = useRef<{ cancel: () => void; finish: () => void }>()
  useEffect(() => () => current.current?.cancel(), [])

  async function start() {
    if (current.current || disabled) return
    let stream: MediaStream | undefined
    let recorder: MediaRecorder | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    const chunks: Blob[] = []
    function release() {
      clearInterval(timer)
      stream?.getTracks().forEach((track) => track.stop())
    }
    function cancel() {
      if (current.current !== session) return
      current.current = undefined
      release()
      busy(false)
      set('idle')
    }
    function fail(reason: string) {
      if (current.current !== session) return
      cancel()
      error(reason)
    }
    function finish() {
      if (recorder?.state !== 'recording') return
      set('saving')
      recorder.stop()
      release()
    }
    const session = { cancel, finish }
    current.current = session
    set('pending')
    busy(true)
    error('')
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      if (current.current !== session) return release()
      recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 64000 })
      recorder.ondataavailable = ({ data }) => {
        if (data.size) chunks.push(data)
      }
      recorder.onerror = () => fail('录音失败，请重试')
      recorder.onstop = () => {
        if (current.current !== session) return
        release()
        const clip = new Blob(chunks, { type: 'audio/webm' })
        if (!clip.size) return fail('没有录到声音，请重试')
        const reader = new FileReader()
        reader.onerror = () => fail('无法读取录音')
        reader.onload = () => {
          if (current.current !== session) return
          cancel()
          add({ kind: 'audio', name: '语音.webm', size: clip.size, url: String(reader.result) })
        }
        reader.readAsDataURL(clip)
      }
      recorder.start()
      set('recording')
      elapsed(0)
      const began = performance.now()
      // Bound a forgotten recording, but never auto-send it.
      timer = setInterval(() => {
        const time = Math.floor((performance.now() - began) / 1000)
        elapsed(time)
        if (time >= 1200) finish()
      }, 500)
    } catch {
      fail('无法录音，请检查麦克风和系统权限')
    }
  }

  if (phase === 'idle')
    return (
      <button type="button" title="录制语音" aria-label="录制语音" disabled={disabled} onClick={start}>
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <rect x="9" y="2" width="6" height="13" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" />
        </svg>
      </button>
    )
  return (
    <div className="voice-record row">
      <button
        type="button"
        title="停止录音并试听"
        disabled={phase !== 'recording'}
        onClick={() => current.current?.finish()}
      >
        {phase === 'pending'
          ? '正在准备'
          : phase === 'saving'
            ? '读取中'
            : '停止 ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')}
      </button>
      <button type="button" title="取消录音" onClick={() => current.current?.cancel()}>
        <XIcon />
      </button>
    </div>
  )
}
