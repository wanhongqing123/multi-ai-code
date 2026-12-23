import { contextBridge, ipcRenderer } from 'electron'
import type { StudioApi, Snapshot } from './types'

// One typed surface for the primary window. Never expose unrestricted IPC.
const api: StudioApi = {
  invoke: (action) => ipcRenderer.invoke('studio:action', action),
  watch(listener) {
    const handler = (_: unknown, s: Snapshot) => listener(s)
    ipcRenderer.on('studio:update', handler)
    return () => ipcRenderer.off('studio:update', handler)
  }
}
contextBridge.exposeInMainWorld('studio', api)
