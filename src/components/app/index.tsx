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
  const loader = loadSession
  const [agent, setAgent] = useState<ReturnType<typeof startAgentConnection> | null>(null)
  const [loaded, setLoaded] = useState<{ loader: typeof loader; session: Session } | null>(null)
  const session = loaded?.loader === loader ? loaded.session : null
  const shellRef = useRef<HTMLElement>(null)
  const booting = useRef<
    { loader: typeof loader; promise: Promise<Session> } | Promise<Session> | null
  >(null)

  useEffect(() => {
    // Reuse the load across StrictMode, not across Fast Refresh changes to the session factory.
    const previous = booting.current
    const boot =
      previous && 'loader' in previous && previous.loader === loader
        ? previous
        : {
            loader,
            promise: previous
              ? ('promise' in previous ? previous.promise : previous)
                  .then((old) => old.flush())
                  .then(loader)
              : loader(),
          }
    booting.current = boot
    let live = true
    void boot.promise.then((next) => {
      if (live) setLoaded({ loader, session: next })
    })
    return () => {
      live = false
    }
  }, [loader])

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
