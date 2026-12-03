import { AgentContext, startAgentConnection } from '../../agent/connection'
import { useEffect, useRef, useState } from 'react'
import { useShortcuts } from '../../hooks/use-shortcuts'
import { EditorContext } from '../../hooks/use-editor'
import { installDevTools } from '../../platform/dev-tools'
import { loadSession, watchPageVisibility, type Session } from '../../platform/persistence'
import Canvas from '../canvas'
import Notices from '../notices'
import PropertiesPanel from '../properties-panel'
import Toolbar from '../toolbar'
import s from './styles.module.css'

// Mounted inside EditorContext so the hook can read the store.
function Shortcuts() {
  useShortcuts()
  return null
}

export default function App({ takeLaunchLink }: { takeLaunchLink: () => string | undefined }) {
  const [agent, setAgent] = useState<ReturnType<typeof startAgentConnection> | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const shellRef = useRef<HTMLElement>(null)
  const booting = useRef<Promise<Session> | null>(null)

  useEffect(() => {
    // StrictMode runs effects twice; the ref keeps a single load in flight. `live` guards the state update.
    booting.current ??= loadSession()
    let live = true
    void booting.current.then((next) => {
      if (live) setSession(next)
    })
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (!session) return
    if (import.meta.env.DEV) installDevTools(session.store)
    return watchPageVisibility(session)
  }, [session])

  useEffect(() => {
    if (!session) return
    let live = true
    let connection: ReturnType<typeof startAgentConnection> | undefined
    // Skip StrictMode's throwaway setup before taking the one-time link or
    // opening a bridge (whose disconnect would also clear the resume lease).
    queueMicrotask(() => {
      if (!live) return
      connection = startAgentConnection(session.store, takeLaunchLink())
      setAgent(connection)
    })
    return () => {
      live = false
      connection?.dispose()
    }
  }, [session, takeLaunchLink])

  if (!session) return null

  return (
    <EditorContext value={session.store}>
      <AgentContext value={agent}>
        <Shortcuts />
        <main ref={shellRef} className={s.appShell}>
          <Toolbar session={session} />
          <div className={s.workspace}>
            <Canvas shellRef={shellRef} />
            <PropertiesPanel />
          </div>
          <Notices />
        </main>
      </AgentContext>
    </EditorContext>
  )
}
