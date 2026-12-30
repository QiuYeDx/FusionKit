import type { AppUpdateState } from '@/app-update/contract'

type Reply = { kind: 'state'; state: AppUpdateState } | { kind: 'superseded' } | { kind: 'failure'; error: unknown }

/** A pushed state is newer than a reply to a command sent before it. Only the newest command owns its UI. */
export class UpdateRequests {
  private sequence = 0
  private pushed?: AppUpdateState

  observe(state: AppUpdateState) { this.pushed = state }
  invalidate() { this.sequence++; this.pushed = undefined }

  async request(send: () => Promise<AppUpdateState>): Promise<Reply> {
    const id = ++this.sequence
    this.pushed = undefined
    try {
      const reply = await send()
      if (id !== this.sequence) return { kind: 'superseded' }
      // The IPC acknowledgement can already carry a final state while its last event is still in transit.
      const observed = this.pushed as AppUpdateState | undefined
      const progressed = observed?.phase === 'checking' && reply.phase !== 'idle' && reply.phase !== 'checking'
        || observed?.phase === 'downloading' && (reply.phase === 'downloaded' || reply.phase === 'error')
        || observed?.phase === 'installing' && reply.phase === 'error'
      return { kind: 'state', state: progressed ? reply : observed ?? reply }
    } catch (error) {
      if (id !== this.sequence) return { kind: 'superseded' }
      return { kind: 'failure', error }
    }
  }
}
