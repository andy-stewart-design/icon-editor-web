import { connectAgentBridge, consumePairingLink, type BridgeConnectionState } from 'app-mcp/browser'
import { createContext, useContext, useSyncExternalStore } from 'react'
import type { EditorStore } from '../core/store'
import { createAgentController, type AgentSession } from './controller'
import { createAgentTools } from './tools'

export function intakeAgentLaunch() {
  let link = consumePairingLink()
  // Strip partial credentials too, preserving unrelated fragment parameters.
  const url = new URL(window.location.href)
  const fragment = new URLSearchParams(url.hash.slice(1))
  if (fragment.has('bridgePort') || fragment.has('bridgeToken')) {
    fragment.delete('bridgePort')
    fragment.delete('bridgeToken')
    url.hash = fragment.toString()
    window.history.replaceState(window.history.state, '', url)
  }
  return () => {
    const pending = link
    link = undefined
    return pending
  }
}

const idle = { status: 'disconnected' } as const
const attention = {
  status: 'error',
  error: {
    code: 'connection',
    message: 'Could not connect. Check the pairing link or request a fresh one.',
  },
} as const

export function startAgentConnection(store: EditorStore, launchLink?: string) {
  const controller = createAgentController(store)
  let state: BridgeConnectionState = idle
  let pinned: { id: string; token: AgentSession; ready: boolean } | undefined
  let disposed = false
  const listeners = new Set<() => void>()
  const publish = (next: BridgeConnectionState) => {
    state = next
    for (const listener of listeners) listener()
  }
  const invalidate = () => {
    if (pinned) controller.disconnect(pinned.token)
    pinned = undefined
  }
  const bridge = connectAgentBridge({
    tools: [],
    onStateChange(next) {
      if (disposed) return
      if (next.status !== 'connected') {
        invalidate()
        publish(next.status === 'error' ? attention : next)
        return
      }
      if (pinned?.id === next.sessionId) {
        if (next.catalogVersion > 1) {
          pinned.ready = true
          publish(next)
        }
        return
      }
      invalidate()
      // app-mcp may initially advertise the previous catalog on resume. Its
      // handlers keep their old tokens and cannot act for the new transport.
      const pin = { id: next.sessionId, token: controller.connect(), ready: false }
      pinned = pin
      publish({ status: 'connecting' })
      const tools = createAgentTools(controller, pin.token).map((tool) => ({
        ...tool,
        handler: (...args: Parameters<typeof tool.handler>) => {
          if (pinned !== pin || !pin.ready) return { status: 'stale-session' }
          return tool.handler(...args)
        },
      }))
      void bridge.updateTools(tools).catch(() => {
        if (pinned !== pin) return
        invalidate()
        bridge.disconnect()
        publish(attention)
      })
    },
  })
  const connect = async (link: string) => {
    if (disposed || state.status === 'connecting' || state.status === 'connected') return
    try {
      await bridge.connect(link)
    } catch {
      // The bridge publishes transport and parsing errors itself.
    }
  }
  const onPageHide = () => {
    invalidate()
    publish(idle)
  }
  window.addEventListener('pagehide', onPageHide, { capture: true })
  if (launchLink) void connect(launchLink)
  return {
    connect,
    disconnect() {
      invalidate()
      bridge.disconnect()
    },
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getToken: () => (pinned?.ready ? pinned.token : undefined),
    canEdit: controller.canEdit,
    setGrant: controller.setGrant,
    subscribeGrants: controller.subscribeGrants,
    dispose() {
      disposed = true
      window.removeEventListener('pagehide', onPageHide, { capture: true })
      invalidate()
      controller.dispose()
      bridge.disconnect()
    },
  }
}

export const AgentContext = createContext<ReturnType<typeof startAgentConnection> | null>(null)
const noopSubscribe = () => () => {}
const getIdle = () => idle
export function useAgentConnection() {
  const agent = useContext(AgentContext)
  const state = useSyncExternalStore(agent?.subscribe ?? noopSubscribe, agent?.getState ?? getIdle)
  return { agent, state }
}
