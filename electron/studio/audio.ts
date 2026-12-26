// Studio sends inline recordings only. A file path or a remote URL is never
// an audio prompt. Keep the same formats as the bundled Codex audio reader.
export function audioMime(name: string) {
  const ext = name.toLowerCase().split('.').pop()
  switch (ext) {
    case 'wav':
      return 'audio/wav'
    case 'mp3':
      return 'audio/mpeg'
    case 'm4a':
      return 'audio/mp4'
    case 'webm':
      return 'audio/webm'
    case 'ogg':
      return 'audio/ogg'
  }
}

export class InvalidAudio extends Error {
  constructor() {
    super('语音格式或大小无效，请重新录制或选择有效的音频文件')
  }
}
