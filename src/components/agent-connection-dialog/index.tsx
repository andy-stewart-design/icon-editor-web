import { useRef } from 'react'
import {
  AgentConnectionDialog as DesignerAgentConnectionDialog,
  type AgentConnectionHandle,
  type AgentConnectionState,
} from 'designer-ui'
import { useAgentConnection } from '../../agent/connection'
import s from './styles.module.css'

const statusText = {
  disconnected: 'Not connected',
  connecting: 'Connecting…',
  connected: 'Connected',
  error: 'Needs attention',
}

export default function AgentConnectionDialog() {
  const { agent, state } = useAgentConnection()
  const dialog = useRef<AgentConnectionHandle>(null)
  const boundary = useRef<HTMLDivElement>(null)
  const openedDialog = useRef<HTMLDialogElement | null>(null)

  const status = statusText[state.status]
  const dotMode =
    state.status === 'connected' ? 'success' : state.status === 'error' ? 'alert' : undefined
  // The bridge already replaces transport errors with user-facing recovery guidance.
  const dialogState: AgentConnectionState =
    state.status === 'error' ? { status: 'error', guidance: state.error.message } : state

  return (
    <>
      <button
        type="button"
        className={s.trigger}
        onClick={(event) => {
          if (openedDialog.current?.open) return
          event.currentTarget.focus()
          openedDialog.current = boundary.current?.querySelector('dialog') ?? null
          dialog.current?.showModal()
        }}
        data-mode="surface"
        aria-label={`Agent: ${status}`}
        aria-haspopup="dialog"
        title={status}
      >
        <span className={s.statusDot} data-mode={dotMode} aria-hidden="true" />
        Agent
      </button>
      {/* Keep modal keystrokes out of the editor's window-level shortcuts. */}
      <div ref={boundary} onKeyDown={(event) => event.stopPropagation()}>
        <DesignerAgentConnectionDialog
          ref={dialog}
          state={dialogState}
          enabled={agent !== null}
          connect={async (link) => agent?.connect(link)}
          disconnect={() => agent?.disconnect()}
        />
      </div>
    </>
  )
}
