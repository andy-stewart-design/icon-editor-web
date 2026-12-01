import { newId } from '../core/ids'
import type { EditorStore } from '../core/store'

export type AgentSession = symbol

export type WriteGuard = {
  session: AgentSession
  signal: AbortSignal
  // Creation has neither a target nor an expected revision. Duplication checks its source
  // without requiring a grant; editing an existing board always checks its grant and revision.
  operation: { kind: 'create' } | { kind: 'duplicate' | 'edit'; boardId: string; revision: string }
}

export function createAgentController(store: EditorStore) {
  const revisionScope = newId()
  let session: AgentSession | undefined
  let disposed = false
  let workspace = store.getState().committed.workspace
  // Board IDs are allocated once by the board commands, and history preserves those IDs.
  const grants = new Set<string>()

  const syncWorkspace = (committed = store.getState().committed) => {
    // Also reconcile on demand: a store listener registered before us may read synchronously.
    if (committed.workspace !== workspace) {
      workspace = committed.workspace
      grants.clear()
    }
  }
  const snapshot = () => {
    const { committed, activeBoardId } = store.getState()
    syncWorkspace(committed)
    return {
      doc: committed.doc,
      activeBoardId,
      revision: `${revisionScope}:${committed.version}`,
    }
  }
  const unsubscribe = store.subscribeCommitted(() => syncWorkspace())
  const disconnect = (token: AgentSession) => {
    if (session !== token) return
    session = undefined
    grants.clear()
  }

  return {
    snapshot,
    connect(): AgentSession {
      if (disposed) throw new Error('Agent controller is disposed')
      grants.clear()
      return (session = Symbol('agent session'))
    },
    disconnect,
    dispose() {
      disposed = true
      if (session) disconnect(session)
      unsubscribe()
    },
    canEdit(token: AgentSession, boardId: string): boolean {
      const { doc } = snapshot()
      return session === token && grants.has(boardId) && doc.boards.some((b) => b.id === boardId)
    },
    setGrant(token: AgentSession, boardId: string, allowed: boolean): boolean {
      const { doc } = snapshot()
      if (session !== token || !doc.boards.some((b) => b.id === boardId)) return false
      if (allowed) grants.add(boardId)
      else grants.delete(boardId)
      return true
    },
    guardWrite({ session: token, signal, operation }: WriteGuard) {
      if (session !== token) return 'stale-session'
      if (signal.aborted) return 'canceled'
      const { doc, revision } = snapshot()
      if (operation.kind !== 'create') {
        if (!doc.boards.some((b) => b.id === operation.boardId)) return 'missing-board'
        if (operation.kind === 'edit' && !grants.has(operation.boardId)) return 'forbidden'
        if (revision !== operation.revision) return 'stale-revision'
      }
      if (store.isArtworkBusy()) return 'busy'
      return 'ok'
    },
  }
}
