import { createRequire } from 'node:module'

export type ChatSdk = typeof import('@tencentcloud/lite-chat').default

// Electron 33 runs Node 20. The SDK's import entry is an ES module with a
// .js extension in a CommonJS package. Use its supported Node require entry
// lazily, so offline workspaces never initialize a Tencent client.
const requireNode = createRequire(import.meta.url)
export function tencentSdk(): ChatSdk {
  return requireNode('@tencentcloud/lite-chat')
}
