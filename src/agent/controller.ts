import type { Command } from '../core/commands'
import { prepareArtboardCopy, prepareArtboardInsertion } from '../core/commands/artboards'
import { newId } from '../core/ids'
import type { Artboard } from '../core/model'
import type { EditorStore } from '../core/store'
import { applyEditsInput, createArtboardInput, duplicateArtboardInput, prepareEdits } from './edits'

export type AgentSession = symbol

type WriteRequest = {
  session: AgentSession
  signal: AbortSignal
}

export type WriteGuard = WriteRequest & {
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
  const grantListeners = new Set<() => void>()
  const grantsChanged = () => {
    for (const listener of grantListeners) listener()
  }

  const syncWorkspace = (committed = store.getState().committed) => {
    // Also reconcile on demand: a store listener registered before us may read synchronously.
    if (committed.workspace !== workspace) {
      workspace = committed.workspace
      grants.clear()
    }
  }
  const revisionFor = (version: number) => `${revisionScope}:${version}`
  const snapshot = () => {
    const { committed, activeBoardId } = store.getState()
    syncWorkspace(committed)
    return {
      doc: committed.doc,
      activeBoardId,
      revision: revisionFor(committed.version),
    }
  }
  const unsubscribe = store.subscribeCommitted(() => {
    syncWorkspace()
    grantsChanged()
  })
  const disconnect = (token: AgentSession) => {
    if (session !== token) return
    session = undefined
    grants.clear()
  }

  const guardWrite = ({ session: token, signal, operation }: WriteGuard) => {
    if (session !== token) return 'stale-session'
    if (signal.aborted) return 'canceled'
    // Activity providers run synchronously; sample them before the final state checks.
    const busy = store.isArtworkBusy()
    if (session !== token) return 'stale-session'
    if (signal.aborted) return 'canceled'
    const { doc, revision } = snapshot()
    if (operation.kind !== 'create') {
      if (!doc.boards.some((b) => b.id === operation.boardId)) return 'missing-board'
      if (operation.kind === 'edit' && !grants.has(operation.boardId)) return 'forbidden'
      if (revision !== operation.revision) return 'stale-revision'
    }
    if (busy || store.getState().tx) return 'busy'
    return 'ok'
  }

  const commit = (guard: WriteGuard, revision: string, command: Command) => {
    const status = guardWrite(guard)
    if (status !== 'ok') return { status } as const
    const { committed } = store.getState()
    // Creation has no client revision but must still use the workspace it was prepared against.
    if (revisionFor(committed.version) !== revision) return { status: 'stale-revision' } as const
    store.dispatch(command)
    // A synchronous subscriber may already have made a subsequent commit.
    return {
      status: 'ok',
      revision: revisionFor(committed.version + 1),
      workspace: committed.workspace,
    } as const
  }

  const insert = (
    guard: WriteGuard,
    revision: string,
    { board, command }: { board: Artboard; command: Command },
  ) => {
    const result = commit(guard, revision, command)
    if (result.status !== 'ok') return result
    const { committed } = store.getState()
    syncWorkspace(committed)
    if (
      session === guard.session &&
      workspace === result.workspace &&
      committed.doc.boards.some(({ id }) => id === board.id)
    ) {
      grants.add(board.id)
      grantsChanged()
    }
    return { status: 'ok', boardId: board.id, revision: result.revision } as const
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
    subscribeGrants(listener: () => void) {
      grantListeners.add(listener)
      return () => {
        grantListeners.delete(listener)
      }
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
      grantsChanged()
      return true
    },
    guardWrite,
    createArtboard(request: WriteRequest, input: unknown) {
      const parsed = createArtboardInput.safeParse(input)
      if (!parsed.success) return { status: 'invalid-input' } as const
      const guard: WriteGuard = { ...request, operation: { kind: 'create' } }
      const status = guardWrite(guard)
      if (status !== 'ok') return { status } as const
      const { doc, activeBoardId, revision } = snapshot()
      const { name, size } = parsed.data
      return insert(
        guard,
        revision,
        prepareArtboardInsertion(doc, activeBoardId, name, size, [], 'Add artboard'),
      )
    },
    duplicateArtboard(request: WriteRequest, input: unknown) {
      const parsed = duplicateArtboardInput.safeParse(input)
      if (!parsed.success) return { status: 'invalid-input' } as const
      const { boardId, revision, name } = parsed.data
      const guard: WriteGuard = { ...request, operation: { kind: 'duplicate', boardId, revision } }
      const status = guardWrite(guard)
      if (status !== 'ok') return { status } as const
      const { doc } = snapshot()
      const source = doc.boards.find(({ id }) => id === boardId)
      if (!source) return { status: 'missing-board' } as const
      return insert(guard, revision, prepareArtboardCopy(doc, source, name))
    },
    applyEdits(request: WriteRequest, input: unknown) {
      const parsed = applyEditsInput.safeParse(input)
      if (!parsed.success) return { status: 'invalid-input' } as const
      const { boardId, revision, edits } = parsed.data
      const guard: WriteGuard = { ...request, operation: { kind: 'edit', boardId, revision } }
      const status = guardWrite(guard)
      if (status !== 'ok') return { status } as const
      const board = snapshot().doc.boards.find(({ id }) => id === boardId)
      if (!board) return { status: 'missing-board' } as const
      const prepared = prepareEdits(board, edits)
      if (prepared.status === 'missing-path') return prepared
      if (prepared.status === 'unchanged') {
        const status = guardWrite(guard)
        return status === 'ok' ? { status, revision, shapeIds: [] } : ({ status } as const)
      }
      const result = commit(guard, revision, prepared.command)
      return result.status === 'ok'
        ? ({ status: 'ok', revision: result.revision, shapeIds: prepared.added } as const)
        : result
    },
  }
}
