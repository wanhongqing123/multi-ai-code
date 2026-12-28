/// <reference types="vite/client" />
import { WebContentsView, type BrowserWindow } from 'electron'
import markup from './fullAccess.html?raw'

// Only the host can create this surface. The workspace cannot access its DOM,
// send an approval result over IPC or drive the decision via an IM or tool.
let pending: (() => void) | undefined
export function dismissFullAccess() {
  pending?.()
}

export async function confirmFullAccess(win: BrowserWindow, name: string, effect: 'confirm' | 'resume' | 'interrupt') {
  if (pending || win.isDestroyed()) return false
  // Bind the single affirmative button to the action selected by the host.
  // The dialog must describe whether a follow-up will be sent.
  const hint = effect === 'confirm' ? '' : effect === 'resume'
    ? '将中断当前任务，再以完全访问发送一次“继续，先核对执行结果”。已完成的操作不会撤销。'
    : '将中断当前任务并启用完全访问。当前任务不会自动重试，已完成的操作不会撤销。'
  const view = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false }
  })
  const page = view.webContents
  const owner = win.webContents
  const fit = () => {
    const [width, height] = win.getContentSize()
    view.setBounds({ x: 0, y: 0, width, height })
  }
  let cancel!: () => void
  const cancelled = new Promise<false>((resolve) => {
    cancel = () => resolve(false)
  })
  pending = cancel
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  page.on('will-navigate', (event) => event.preventDefault())
  page.once('render-process-gone', cancel)
  page.once('destroyed', cancel)
  owner.once('did-start-loading', cancel)
  owner.once('render-process-gone', cancel)
  win.once('closed', cancel)
  win.on('resize', fit)
  async function decide() {
    view.setBackgroundColor('#00000000')
    fit()
    win.contentView.addChildView(view)
    await page.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(markup))
    page.focus()
    // No preload or external scripts. Interpolate only a JSON string into
    // textContent. Escape, backdrop clicks and synthetic clicks never grant.
    return await page.executeJavaScript(`new Promise(resolve=>{
      const dialog=document.querySelector('dialog')
      const get=id=>document.getElementById(id)
      get('name').textContent=${JSON.stringify(name)}
      get('more').onclick=()=>{
        const help=get('help')
        help.hidden=!help.hidden
        get('more').setAttribute('aria-expanded',String(!help.hidden))
        get('more').textContent=help.hidden?'了解更多':'收起'
      }
      get('cancel').onclick=()=>resolve(false)
      get('allow').onclick=e=>{if(e.isTrusted) resolve(true)}
      const hint = ${JSON.stringify(hint)}
      if (hint) {
        get('allowLabel').textContent='中断生效'
        get('interruptHint').textContent=hint
        get('interruptHint').hidden=false
        dialog.setAttribute('aria-describedby','scope risk interruptHint')
      }
      dialog.oncancel=()=>resolve(false)
      dialog.onclick=e=>{
        const r=dialog.getBoundingClientRect()
        if(e.target===dialog && (e.clientX<r.left || e.clientX>r.right ||
            e.clientY<r.top || e.clientY>r.bottom)) resolve(false)
      }
      dialog.showModal()
    })`)
  }
  try {
    const result = await Promise.race([cancelled, decide()])
    if (win.isDestroyed() || page.isDestroyed()) return false
    return result === true
  } catch {
    return false
  } finally {
    pending = undefined
    win.off('closed', cancel)
    win.off('resize', fit)
    owner.off('did-start-loading', cancel)
    owner.off('render-process-gone', cancel)
    if (!win.isDestroyed()) win.contentView.removeChildView(view)
    if (!page.isDestroyed()) page.close()
    if (!owner.isDestroyed()) owner.focus()
  }
}
