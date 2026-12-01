import { describe, expect, it } from 'vitest'
import { addArtboard } from '../core/commands/artboards'
import { createDefaultDoc } from '../core/model'
import { createEditorStore } from '../core/store'
import { artboardWorkspace } from '../core/test-fixtures/artboard-workspace'
import { createAgentController } from './controller'

function setup(doc = createDefaultDoc()) {
  const store = createEditorStore(doc)
  const controller = createAgentController(store)
  const session = controller.connect()
  const boardId = doc.boards[0].id
  const request = new AbortController()
  const guard = (revision = controller.snapshot().revision) =>
    controller.guardWrite({
      session,
      signal: request.signal,
      operation: { kind: 'edit', boardId, revision },
    })
  return { store, doc, controller, session, boardId, request, guard }
}

describe('agent controller', () => {
  it('reads only commits and never reuses a revision across undo or redo', () => {
    const { store, doc, controller, session, boardId, guard } = setup(artboardWorkspace)
    const initial = controller.snapshot().revision
    controller.setGrant(session, boardId, true)
    store.setSelection({ shapeIds: [doc.boards[0].shapes[0].id], nodes: [] })
    store.setUi({ viewport: { zoom: 2, panX: 1, panY: 1 } })
    expect(guard(initial)).toBe('ok')

    const firstNodeX = () => store.getState().doc.boards[0].shapes[0].subpaths[0].nodes[0].p.x
    store.begin('Move node')
    store.update((board) => {
      board.shapes[0].subpaths[0].nodes[0].p.x = 50
    })
    expect(firstNodeX()).toBe(50)
    expect(controller.snapshot()).toMatchObject({ doc, revision: initial })
    expect(controller.snapshot().doc).toBe(doc)
    expect(guard(initial)).toBe('busy')
    store.commit()
    const committed = controller.snapshot().revision
    expect(controller.snapshot().doc.boards[0].shapes[0].subpaths[0].nodes[0].p.x).toBe(50)
    expect(guard(initial)).toBe('stale-revision')
    store.undo()
    const undone = controller.snapshot().revision
    expect(controller.snapshot().doc).toBe(doc)
    expect(guard(committed)).toBe('stale-revision')
    store.redo()
    expect(new Set([initial, committed, undone, controller.snapshot().revision]).size).toBe(4)
  })

  it('scopes grants to board identity, session, and explicit replacement', () => {
    const { store, controller, session, boardId, guard } = setup()
    expect(guard()).toBe('forbidden')
    store.dispatch(addArtboard(store.getState().doc, boardId))
    const added = store.getState().activeBoardId
    controller.setGrant(session, added, true)
    store.undo()
    expect(controller.canEdit(session, added)).toBe(false)
    store.redo()
    expect(controller.canEdit(session, added)).toBe(true)
    const beforeSwitch = controller.snapshot().revision
    store.activateBoard(boardId)
    expect(controller.snapshot()).toMatchObject({ activeBoardId: boardId, revision: beforeSwitch })
    expect(guard()).toBe('forbidden')
    controller.setGrant(session, boardId, true)
    store.replaceDocument(store.getState().doc) // Even the same reference starts a new workspace.
    expect(controller.snapshot().revision).not.toBe(beforeSwitch)
    expect(guard()).toBe('forbidden')
    expect(controller.canEdit(session, added)).toBe(false)

    controller.setGrant(session, boardId, true)
    const next = controller.connect()
    controller.disconnect(session) // Late teardown must not affect the new session.
    expect(guard()).toBe('stale-session')
    expect(controller.canEdit(next, boardId)).toBe(false)
    expect(controller.setGrant(next, boardId, true)).toBe(true)
    controller.disconnect(next)
    expect(controller.canEdit(next, boardId)).toBe(false)
    expect(controller.canEdit(controller.connect(), boardId)).toBe(false)
  })

  it('rechecks live activity, revocation, and cancellation without touching history', () => {
    const { store, controller, session, boardId, request, guard } = setup()
    controller.setGrant(session, boardId, true)
    let active = true
    const unbind = store.bindArtworkActivity(() => active)
    expect(store.getState().tx).toBeNull()
    expect(guard()).toBe('busy')
    active = false
    expect(guard()).toBe('ok')
    active = true
    unbind()
    expect(guard()).toBe('ok')
    const revision = controller.snapshot().revision
    controller.setGrant(session, boardId, false)
    expect(guard(revision)).toBe('forbidden')
    controller.setGrant(session, boardId, true)
    request.abort()
    expect(guard(revision)).toBe('canceled')
    expect(controller.snapshot().revision).toBe(revision)
    expect(store.canUndo()).toBe(false)
  })
})
