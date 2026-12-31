// Receipts observe the existing durable outbox. Never serialize callbacks or
// infer a phone read from an IM acknowledgement. A multipart send succeeds
// only after its last frame, and any permanent rejection fails the batch.
export class MessageDelivery {
  private status: 'queued' | 'accepted' | 'failed' = 'queued'
  private listeners = new Set<() => void>()
  explicit = false

  constructor(readonly messageId: string) {}

  update(id: string, outcome: 'queued' | 'accepted' | 'failed') {
    if (outcome === 'accepted' && id !== this.messageId) return
    if (this.status === 'queued') this.status = outcome
    for (const notify of this.listeners) notify()
  }

  async report(connected: boolean, duplicate: boolean) {
    // Never block a turn behind an offline device, a slow upload or a lost
    // receipt. Retrying identical text in this turn returns the current state.
    if (connected && this.status === 'queued') {
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer)
          this.listeners.delete(finish)
          resolve()
        }
        const timer = setTimeout(finish, 2000)
        this.listeners.add(finish)
      })
    }
    return { messageId: this.messageId, status: this.status, duplicate }
  }
}
