import { agentOf } from './types'
// Assistant Markdown is untrusted. Only a stored reply in this thread can
// address a file, never an arbitrary path supplied by a renderer or a peer.
import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { normalizeUri } from 'micromark-util-sanitize-uri'
import { imageMime } from '../remote-im/attachment'
import type { Thread } from './types'

function inside(root: string, path: string) {
  const part = relative(root, path)
  return part && !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

// Check both lexical containment and the re-resolved target. In particular,
// reject network paths, alternate streams and links outside this project.
export async function workspaceFile(cwd: string, name: string) {
  const path = name.replace(/\\/g, '/')
  const rest = process.platform === 'win32' ? path.replace(/^[a-z]:\//i, '/') : path
  if (!path || path.length > 4096 || rest.startsWith('//') || /[:\p{Cc}\p{Cf}]/u.test(rest) ||
      rest.split('/').some(part => part === '..' || /^(con|aux|nul|prn|com\d|lpt\d)(\.|$)/i.test(part)))
    throw Error('仅支持项目内的本地文件')
  const target = resolve(cwd, path)
  if (!inside(cwd, target)) throw Error('文件不在当前项目内')
  try {
    const root = await realpath(cwd)
    const actual = await realpath(target)
    if (inside(root, actual) && (await stat(actual)).isFile()) return actual
  } catch {
    // Do not leak OS paths or error details to model tools.
  }
  throw Error('文件不存在或无法在当前项目中访问')
}

// Codex saves a completed image outside the workspace. Match only direct
// raster children of this account's native thread, never the whole profile.
export function generatedImageName(thread: string | undefined, path: unknown, home?: string) {
  if (!home || !thread || !/^[a-z0-9_-]+$/i.test(thread) || typeof path !== 'string') return
  const file = basename(path)
  if (!/^[a-z0-9_-]+\.(?:png|jpe?g|webp|gif)$/i.test(file)) return
  const name = 'generated_images/' + thread + '/' + file
  if (path === name || (isAbsolute(path) && relative(home, path).split(sep).join('/') === name)) return name
}

export async function studioFile(thread: Thread, name: string, home?: string) {
  const image = generatedImageName(thread.threadId, name, home)
  if (image && home) {
    const actual = await workspaceFile(home, image)
    if (actual !== join(await realpath(home), image)) throw Error('生成图片路径无效')
    return actual
  }
  return workspaceFile(thread.cwd, name)
}

export function replyTarget(thread: Thread, message: string, href: string) {
  const item = thread.items.find(x => x.id === message)
  if (item?.kind !== 'assistant' || item.source !== agentOf(thread) || item.status !== 'completed' ||
      typeof href !== 'string' || !href || href.length > 12288) throw Error('回复文件不可用')
  // Match the same encoded destinations ReactMarkdown renders, including
  // Unicode and spaces. Plain text and examples inside code are not links.
  const nodes = [...fromMarkdown(item.text).children]
  while (nodes.length) {
    const node = nodes.pop()!
    if ('children' in node) nodes.push(...node.children)
    if ((node.type === 'image' || node.type === 'link' || node.type === 'definition') &&
        normalizeUri(node.url) === href) {
      try {
        // A local file URI is only another spelling of a workspace
        // path. Never pass it to a browser, shell.openExternal or fetch.
        if (/^file:\/\/\/(?!\/)/i.test(href)) return fileURLToPath(href)
        return decodeURIComponent(href.replace(/#L\d+(?:-L?\d+)?$/, ''))
      } catch {
        break
      }
    }
  }
  throw Error('回复中没有有效的本地文件链接')
}

// Never execute a command, installer or script through a Markdown click.
// For unrecognized types show the selected file in the system file manager.
export function canOpenDocument(path: string) {
  return (basename(path).includes('.') && !!imageMime(basename(path))) ||
    /\.(pdf|txt|md|log|csv|json|docx|xlsx|pptx)$/i.test(path)
}
