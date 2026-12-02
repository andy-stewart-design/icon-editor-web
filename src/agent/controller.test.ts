import { describe, expect, it } from 'vitest'
import { addArtboard } from '../core/commands/artboards'
import { boardContent, createDefaultDoc } from '../core/model'
import { serializeSvg } from '../core/serialize'
import { createEditorStore } from '../core/store'
import { artboardWorkspace } from '../core/test-fixtures/artboard-workspace'
import { createAgentController } from './controller'
import { createAgentTools } from './tools'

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
  it('inspects properties of blank boards and boards with fully overridden strokes', async () => {
    const doc = structuredClone(artboardWorkspace)
    const [blank, overridden] = doc.boards
    const blankProperties = {
      strokeWidth: 3,
      linecap: 'square',
      linejoin: 'bevel',
      scaleOnResize: true,
    } as const
    const overriddenProperties = {
      strokeWidth: 4,
      linecap: 'round',
      linejoin: 'round',
      scaleOnResize: false,
    } as const
    const strokeOverride = { strokeWidth: 2, linecap: 'butt', linejoin: 'miter' } as const
    Object.assign(blank, blankProperties, { shapes: [] })
    Object.assign(overridden, overriddenProperties)
    overridden.shapes[0].style = strokeOverride

    const { controller, session, request } = setup(doc)
    const inspect = createAgentTools(controller, session).find(
      ({ name }) => name === 'inspect_workspace',
    )!
    const context = { signal: request.signal }
    const boards = [
      { boardId: blank.id, ...blankProperties },
      { boardId: overridden.id, ...overriddenProperties },
    ]

    expect(await inspect.handler({}, context)).toMatchObject({ status: 'ok', boards })
    expect(await inspect.handler({ boardId: overridden.id }, context)).toMatchObject({
      status: 'ok',
      boards,
      board: { boardId: overridden.id, shapes: [{ effectiveStroke: strokeOverride }] },
    })
  })

  it('exports only the requested committed board during a draft', async () => {
    const { store, doc, controller, session, request } = setup(artboardWorkspace)
    const [active, inactive] = doc.boards
    const { revision } = controller.snapshot()
    const tools = createAgentTools(controller, session)
    const exportSvg = tools.find(({ name }) => name === 'export_svg')!
    const context = { signal: request.signal }
    store.begin('Move node')
    store.update((board) => {
      board.shapes[0].subpaths[0].nodes[0].p.x = 50
    })
    for (const board of [active, inactive]) {
      expect(await exportSvg.handler({ boardId: board.id }, context)).toEqual({
        status: 'ok',
        boardId: board.id,
        revision,
        svg: serializeSvg(boardContent(board)),
      })
    }
    expect(await exportSvg.handler({ boardId: 'missing' }, context)).toEqual({
      status: 'missing-board',
    })
    expect(store.getState().activeBoardId).toBe(active.id)
  })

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

const line = { kind: 'line', from: { x: 1, y: 2 }, to: { x: 10, y: 12 } }

function writeSetup() {
  const state = setup(artboardWorkspace)
  const { controller, session, request, boardId } = state
  const auth = { session, signal: request.signal }
  const revision = () => controller.snapshot().revision
  const apply = (edits: unknown[], target = boardId, expected = revision()) =>
    controller.applyEdits(auth, { boardId: target, revision: expected, edits })
  return { ...state, auth, revision, apply, source: state.doc.boards[1] }
}

describe('agent writes', () => {
  it('creates independent variants without taking focus; each operation is undoable', () => {
    const { store, doc, controller, session, boardId, auth, revision, apply, source } = writeSetup()
    const selection = { shapeIds: [doc.boards[0].shapes[0].id], nodes: [] }
    store.setSelection(selection)
    expect(
      controller.duplicateArtboard(auth, { boardId: 'unknown', revision: revision() }),
    ).toEqual({ status: 'missing-board' })
    expect(
      controller.createArtboard(auth, { name: 'Blank', size: 16, origin: { x: 1, y: 1 } }),
    ).toEqual({ status: 'invalid-input' })
    const copy = controller.duplicateArtboard(auth, { boardId: source.id, revision: revision() })
    const blank = controller.createArtboard(auth, { name: '  Blank  ', size: 16 })
    if (copy.status !== 'ok' || blank.status !== 'ok') throw new Error('Expected both boards')
    expect(blank.revision).toBe(revision())
    const [, , copied, created] = controller.snapshot().doc.boards
    expect(copied).toMatchObject({
      id: copy.boardId,
      name: 'Large copy',
      size: 32,
      origin: { x: source.origin.x + 40, y: source.origin.y },
    })
    expect(created).toMatchObject({ id: blank.boardId, name: 'Blank', size: 16, shapes: [] })
    expect(created.origin.x).toBeGreaterThanOrEqual(copied.origin.x + copied.size + 8)
    const original = source.shapes[0]
    const cloned = copied.shapes[0]
    expect(cloned.id).not.toBe(original.id)
    expect(cloned.subpaths[0].id).not.toBe(original.subpaths[0].id)
    expect(cloned.subpaths[0].nodes[0].id).not.toBe(original.subpaths[0].nodes[0].id)
    expect(cloned.subpaths[0].nodes[0].p).toEqual(original.subpaths[0].nodes[0].p)
    expect(store.getState()).toMatchObject({ activeBoardId: boardId, selection })
    expect(controller.canEdit(session, source.id)).toBe(false)
    expect(controller.canEdit(session, copy.boardId)).toBe(true)
    expect(controller.canEdit(session, blank.boardId)).toBe(true)
    expect(apply([line], source.id)).toEqual({ status: 'forbidden' })
    expect(apply([{ kind: 'remove', pathId: cloned.id }], copied.id).status).toBe('ok')
    expect(apply([line], blank.boardId).status).toBe('ok')
    expect(controller.snapshot().doc.boards[1]).toBe(source)
    expect(store.getState().history.past).toHaveLength(4)
    store.undo()
    expect(controller.snapshot().doc.boards[3]).toBe(created)
    store.undo()
    expect(controller.snapshot().doc.boards[2]).toBe(copied)
    store.undo()
    expect(controller.canEdit(session, blank.boardId)).toBe(false)
    store.undo()
    expect(controller.canEdit(session, copy.boardId)).toBe(false)
    expect(controller.snapshot().doc).toBe(doc)
  })

  it('rejects malformed and partial batches without changing document, defaults or history', () => {
    const { store, doc, controller, session, boardId, apply, source, revision } = writeSetup()
    controller.setGrant(session, boardId, true)
    const initial = revision()
    const history = store.getState().history
    for (const pathId of ['unknown', source.shapes[0].id]) {
      expect(apply([line, { kind: 'remove', pathId }])).toEqual({ status: 'missing-path' })
    }
    const pathId = doc.boards[0].shapes[0].id
    expect(
      apply([
        { kind: 'remove', pathId },
        { kind: 'set-stroke', pathId, stroke: { linecap: 'butt' } },
      ]),
    ).toEqual({ status: 'missing-path' })
    for (const edits of [
      [line, { ...line, to: { x: Infinity, y: 0 } }],
      [{ ...line, from: { x: 0, y: 1, id: 'supplied' } }],
      [{ ...line, stroke: { fill: 'none' } }],
      Array.from({ length: 33 }, () => line),
    ])
      expect(apply(edits)).toEqual({ status: 'invalid-input' })
    expect(controller.snapshot().doc).toBe(doc)
    expect(store.getState().history).toBe(history)
    expect(revision()).toBe(initial)
  })

  it('applies ordered geometry and stroke edits, and leaves no-op batches out of history', () => {
    const { doc, store, controller, session, boardId, apply, revision, source } = writeSetup()
    controller.setGrant(session, source.id, true)
    const pathId = source.shapes[0].id
    const initial = revision()
    expect(
      apply(
        [
          { ...line, to: line.from },
          { kind: 'set-stroke', pathId, stroke: { linecap: 'butt' } },
          { kind: 'set-stroke', pathId, stroke: { linecap: null } },
        ],
        source.id,
      ),
    ).toEqual({ status: 'ok', revision: initial, shapeIds: [] })
    expect(store.canUndo()).toBe(false)
    const subpaths = [
      {
        closed: false,
        nodes: [{ p: { x: 1, y: 2 }, hOut: { x: 3, y: 4 } }, { p: { x: 9, y: 10 } }],
      },
    ]
    const result = apply(
      [
        { kind: 'replace-path', pathId, subpaths },
        { kind: 'set-stroke', pathId, stroke: { strokeWidth: 2, linecap: 'square' } },
        { kind: 'set-stroke', pathId, stroke: { linecap: null, linejoin: 'bevel' } },
        { kind: 'path', subpaths },
        { kind: 'rectangle', x: 2, y: 3, width: 5, height: 7, radius: 1 },
        { kind: 'ellipse', center: { x: 12, y: 14 }, rx: 1, ry: 3 },
      ],
      source.id,
    )
    const current = controller.snapshot().doc
    const [replaced, ...added] = current.boards[1].shapes
    expect(result).toEqual({ status: 'ok', revision: revision(), shapeIds: added.map((s) => s.id) })
    expect(added).toHaveLength(3)
    expect(replaced).toMatchObject({
      id: pathId,
      subpaths,
      style: { strokeWidth: 2, linejoin: 'bevel' },
    })
    expect(replaced.style.linecap).toBeUndefined()
    expect(replaced.subpaths[0].id).not.toBe(source.shapes[0].subpaths[0].id)
    expect(current.boards[0]).toBe(doc.boards[0])
    expect(current.boards[1].strokeWidth).toBe(doc.boards[1].strokeWidth)
    expect(store.getState().activeBoardId).toBe(boardId)
    expect(apply([{ kind: 'replace-path', pathId, subpaths }], source.id)).toEqual({
      status: 'ok',
      revision: revision(),
      shapeIds: [],
    })
    expect(controller.snapshot().doc).toBe(current)
    expect(store.getState().history.past).toHaveLength(1)
    store.undo()
    expect(controller.snapshot().doc).toBe(doc)
    expect(apply([line], source.id, initial)).toEqual({ status: 'stale-revision' })
  })

  it('guards the actual dispatch, including revocation or cancellation after preparation', () => {
    const { store, controller, session, boardId, request, apply, revision } = writeSetup()
    controller.setGrant(session, boardId, true)
    const beforeStyle = revision()
    store.dispatch({
      label: 'Artboard stroke',
      recipe: (board) => {
        board.strokeWidth = 4
      },
    })
    expect(apply([line], boardId, beforeStyle)).toEqual({ status: 'stale-revision' })
    store.begin('Human gesture')
    expect(apply([line])).toEqual({ status: 'busy' })
    store.cancel()
    const initial = revision()
    for (const [status, invalidate] of [
      ['forbidden', () => controller.setGrant(session, boardId, false)],
      ['canceled', () => request.abort()],
    ] as const) {
      let checks = 0
      const unbind = store.bindArtworkActivity(() => {
        if (++checks === 2) invalidate()
        return false
      })
      expect(apply([line])).toEqual({ status })
      unbind()
      controller.setGrant(session, boardId, true)
    }
    expect(
      controller.createArtboard(
        { session, signal: request.signal },
        { size: 16, name: 'Canceled' },
      ),
    ).toEqual({ status: 'canceled' })
    expect(controller.snapshot().doc.boards).toHaveLength(2)
    expect(revision()).toBe(initial)
    expect(store.getState().history.past).toHaveLength(1)
  })

  it('keeps a committed edit after disconnect and never grants into a new session or workspace', () => {
    const { store, doc, controller, session, boardId, auth, apply } = writeSetup()
    controller.setGrant(session, boardId, true)
    expect(apply([line]).status).toBe('ok')
    controller.disconnect(session)
    const next = controller.connect()
    expect(controller.snapshot().doc.boards[0].shapes).toHaveLength(doc.boards[0].shapes.length + 1)
    expect(controller.canEdit(next, boardId)).toBe(false)
    expect(apply([line])).toEqual({ status: 'stale-session' })
    store.undo()
    expect(controller.snapshot().doc).toBe(doc)

    for (const supersede of [true, false]) {
      const token = controller.connect()
      let current = token
      const unsubscribe = store.subscribeCommitted(() => {
        unsubscribe()
        if (supersede) current = controller.connect()
        else store.replaceDocument(store.getState().doc)
      })
      const created = controller.createArtboard(
        { ...auth, session: token },
        { size: 16, name: 'Variant' },
      )
      if (created.status !== 'ok') throw new Error('Expected creation to commit')
      expect(controller.snapshot().doc.boards.some((b) => b.id === created.boardId)).toBe(true)
      expect(controller.canEdit(token, created.boardId)).toBe(false)
      expect(controller.canEdit(current, created.boardId)).toBe(false)
    }
  })
})
