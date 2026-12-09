import { useRef, useState, type SubmitEvent } from 'react'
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
  const dialog = useRef<HTMLDialogElement>(null)
  const [message, setMessage] = useState('')
  const status = statusText[state.status]
  const connecting = state.status === 'connecting'
  const connected = state.status === 'connected'
  const dotMode = connected ? 'success' : state.status === 'error' ? 'alert' : undefined

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const link = String(new FormData(form).get('pairingLink') ?? '').trim()
    if (!link) {
      setMessage('Paste a pairing link before connecting.')
      return
    }
    form.reset()
    setMessage('')
    void agent?.connect(link)
  }

  return (
    <>
      <button
        type="button"
        className={s.trigger}
        onClick={() => dialog.current?.showModal()}
        data-mode="surface"
        aria-label={`Agent: ${status}`}
        title={status}
      >
        <span className={s.statusDot} data-mode={dotMode} aria-hidden="true" />
        Agent
      </button>
      <dialog
        ref={dialog}
        className={s.dialog}
        data-mode="overlay"
        aria-labelledby="agent-dialog-title"
        onKeyDown={(event) => event.stopPropagation()}
        onClose={() => {
          dialog.current?.querySelector('form')?.reset()
          setMessage('')
        }}
      >
        <header className={s.header}>
          <h2 id="agent-dialog-title">Agent</h2>
          <button type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        <p role="status">{status}</p>
        {!connected && (
          <form className={s.form} onSubmit={submit}>
            <label htmlFor="agent-pairing-link">Pairing link</label>
            <div className={s.controls}>
              <input
                id="agent-pairing-link"
                name="pairingLink"
                type="text"
                autoComplete="off"
                spellCheck={false}
                disabled={!agent || connecting}
              />
              <button disabled={!agent || connecting}>Connect</button>
            </div>
          </form>
        )}
        {(connected || connecting) && (
          <button type="button" onClick={() => agent?.disconnect()}>
            Disconnect
          </button>
        )}
        {(message || state.status === 'error') && (
          <p role="alert" data-mode="alert" className={s.error}>
            {message || (state.status === 'error' && state.error.message)}
          </p>
        )}
      </dialog>
    </>
  )
}
