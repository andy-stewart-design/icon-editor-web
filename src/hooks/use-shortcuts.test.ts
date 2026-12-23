import {
  artboardWorkspace,
  contentOfFirstBoard,
  workspaceWithShapes,
} from '../core/test-fixtures/artboard-workspace'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  activeViewport,
  docToScreen,
  createDefaultDoc,
  createEditorStore,
  screenToDoc,
  serializeBody,
  selectionBounds,
  type PathShape,
} from '../core'
import { makeLine } from '../core/geometry/shapes'
import { createSelectTool } from '../core/tools/selectTool'
import { dispatchKey } from './use-shortcuts'

class ElementStub extends EventTarget {
  tagName = 'INPUT'
  isContentEditable = false
  closest = vi.fn(() => null as ElementStub | null)
}

beforeEach(() => vi.stubGlobal('HTMLElement', ElementStub))
afterEach(() => vi.unstubAllGlobals())

function setup(doc = createDefaultDoc()) {
  const store = createEditorStore(doc)
  const viewport = { zoom: 4, panX: 50, panY: -25 }
  store.setUi({ viewport, canvasSize: { width: 600, height: 400 } })
  const press = (
    key: string,
    options: KeyboardEventInit,
    target: EventTarget | null = null,
    prevented = false,
  ) => {
    const e = Object.assign(new Event('keydown', { cancelable: true }), {
      key,
      metaKey: false,
      ctrlKey: false,
      ...options,
    })
    Object.defineProperty(e, 'target', { value: target })
    if (prevented) e.preventDefault()
    dispatchKey(store, e as KeyboardEvent, new Set())
    return e.defaultPrevented
  }
  return { store, viewport, press }
}

describe('canvas zoom shortcuts', () => {
  it.each([{}, { metaKey: true }, { ctrlKey: true }])(
    'centers Fit and actual size on the translated active board (%j)',
    (mods) => {
      const { store, press } = setup(artboardWorkspace)
      const board = artboardWorkspace.boards[1]
      store.activateBoard(board.id)
      expect(press('0', mods)).toBe(true)
      const center = { x: board.size / 2, y: board.size / 2 }
      expect(docToScreen(activeViewport(store.getState()), center)).toEqual({ x: 300, y: 200 })
      expect(store.getState().ui.viewport.zoom).toBe(9.5)
      expect(press('1', mods)).toBe(true)
      expect(docToScreen(activeViewport(store.getState()), center)).toEqual({ x: 300, y: 200 })
      expect(store.getState().ui.viewport.zoom).toBe(1)
    },
  )

  it.each([
    ['=', {}],
    ['+', { shiftKey: true }],
    ['+', { metaKey: true, shiftKey: true }],
    ['+', { ctrlKey: true, code: 'NumpadAdd' }],
    ['=', { ctrlKey: true }],
  ] as const)(
    'zooms in with %s, keeps the center fixed, and reverses with minus',
    (key, options) => {
      const { store, viewport, press } = setup()
      const { doc, history } = store.getState()
      const center = { x: 300, y: 200 }

      expect(press(key, options)).toBe(true)
      const zoomed = store.getState().ui.viewport
      expect(zoomed.zoom).toBe(5)
      expect(screenToDoc(zoomed, center)).toEqual(screenToDoc(viewport, center))
      expect(press('-', { ctrlKey: true, code: 'NumpadSubtract' })).toBe(true)
      expect(store.getState().ui.viewport).toEqual(viewport)
      expect(store.getState().doc).toBe(doc)
      expect(store.getState().history).toBe(history)
    },
  )

  it('leaves focus in composites and contenteditable, and honors prior cancellation', () => {
    const { store, viewport, press } = setup()
    const option = Object.assign(new ElementStub(), { tagName: 'DIV' })
    option.closest.mockReturnValue(option)
    const editable = Object.assign(new ElementStub(), { tagName: 'DIV', isContentEditable: true })
    expect(press('1', {}, option)).toBe(false)
    expect(option.closest).toHaveBeenCalledWith(expect.stringContaining('[role="listbox"]'))
    expect(press('0', { metaKey: true }, editable)).toBe(false)
    expect(press('+', { metaKey: true }, null, true)).toBe(true)
    expect(store.getState().ui.viewport).toBe(viewport)
  })

  it('leaves unmatched modifiers and editable targets alone', () => {
    const { store, viewport, press } = setup()
    expect(press('=', { shiftKey: true })).toBe(false)
    expect(press('+', { ctrlKey: true, altKey: true })).toBe(false)
    expect(press('-', { ctrlKey: true, shiftKey: true })).toBe(false)
    expect(press('=', { ctrlKey: true }, new ElementStub())).toBe(false)
    expect(store.getState().ui.viewport).toBe(viewport)
  })
})

function setupNudge(mode: 'shape' | 'node') {
  const line = makeLine({ x: 2, y: 4 }, { x: 12, y: 4 })
  if (!line) throw new Error('degenerate line')
  const { store, press } = setup(workspaceWithShapes([line]))
  const subpath = line.subpaths[0]
  store.setUi({ activeTool: 'select', mode, snapEnabled: false })
  store.setSelection({
    shapeIds: [line.id],
    nodes:
      mode === 'node'
        ? [{ shapeId: line.id, subpathId: subpath.id, nodeId: subpath.nodes[0].id }]
        : [],
  })
  const xs = () =>
    store.getState().doc.boards[0].shapes[0].subpaths[0].nodes.map((node) => node.p.x)
  return { store, press, xs }
}

describe.each(['shape', 'node'] as const)('%s nudge shortcuts', (mode) => {
  it.each([
    [0.25, 2],
    [0.5, 4],
    [1, 8],
  ] as const)(
    'uses %s normally and %s with Shift, including repeat and undo',
    (snapIncrement, step) => {
      const { store, press, xs } = setupNudge(mode)
      store.setUi({ snapIncrement })
      const positions = (dx: number) => [2 + dx, mode === 'shape' ? 12 + dx : 12]

      expect(press('ArrowRight', {})).toBe(true)
      expect(xs()).toEqual(positions(snapIncrement))
      expect(press('ArrowRight', { shiftKey: true })).toBe(true)
      expect(xs()).toEqual(positions(snapIncrement + step))
      expect(press('ArrowRight', { shiftKey: true, repeat: true })).toBe(true)
      expect(xs()).toEqual(positions(snapIncrement + 2 * step))
      for (const dx of [snapIncrement + step, snapIncrement, 0]) {
        store.undo()
        expect(xs()).toEqual(positions(dx))
      }
    },
  )

  it('does not nudge during an open gesture', () => {
    const { store, press, xs } = setupNudge(mode)
    store.begin('Gesture')
    const { tx, history } = store.getState()
    expect(press('ArrowRight', {})).toBe(false)
    expect(press('ArrowRight', { shiftKey: true })).toBe(false)
    expect(store.getState().tx).toBe(tx)
    expect(store.getState().history).toBe(history)
    expect(xs()).toEqual([2, 12])
  })
})

describe('artboard delete shortcuts', () => {
  it.each([
    ['Delete', {}],
    ['Backspace', {}],
    ['Delete', { shiftKey: true }],
    ['Backspace', { shiftKey: true }],
  ] as const)('deletes only an explicitly selected board with %s (%j)', (key, mods) => {
    const { store, press } = setup(artboardWorkspace)
    const [small, large] = artboardWorkspace.boards
    store.activateBoard(large.id)
    expect(press(key, mods)).toBe(false)
    expect(store.getState().doc).toBe(artboardWorkspace)

    store.selectBoard(large.id)
    expect(press(key, mods)).toBe(true)
    expect(store.getState().doc.boards).toEqual([small])
    expect(store.getState()).toMatchObject({ activeBoardId: small.id, selectedBoardId: null })
    expect(press(key, { ...mods, repeat: true })).toBe(false)

    store.selectBoard(small.id)
    expect(press(key, mods)).toBe(true)
    expect(store.getState().doc.boards).toEqual([small])
    expect(store.getState().selectedBoardId).toBe(small.id)
    store.undo()
    expect(store.getState()).toMatchObject({ doc: artboardWorkspace, activeBoardId: large.id })
    expect(store.canUndo()).toBe(false)
    store.redo()
    expect(store.getState().doc.boards).toEqual([small])
  })

  it('leaves editable targets, canceled events, and in-flight edits alone', () => {
    const { store, press } = setup(artboardWorkspace)
    store.selectBoard('large')
    const before = store.getState()
    expect(press('Backspace', {}, new ElementStub())).toBe(false)
    expect(press('Delete', {}, null, true)).toBe(true)
    expect(store.getState()).toBe(before)

    store.begin('Gesture')
    const during = store.getState()
    expect(press('Delete', {})).toBe(true)
    expect(store.getState()).toBe(during)
    store.cancel()
    const unbind = store.bindArtworkActivity(() => true)
    const busy = store.getState()
    expect(press('Backspace', {})).toBe(true)
    expect(store.getState()).toBe(busy)
    unbind()
  })

  it('does not replace a copied board with the deleted one', () => {
    const { store, press } = setup(artboardWorkspace)
    store.selectBoard('small')
    press('c', { metaKey: true })
    store.selectBoard('large')
    press('Delete', {})
    press('v', { metaKey: true })
    expect(store.getState().doc.boards.map(({ name }) => name)).toEqual(['Small', 'Small'])
  })
})

describe('artboard clipboard shortcuts', () => {
  const cmd = { metaKey: true }

  it('requires explicit selection, not just an active board or a focused label', () => {
    const { store, press } = setup(artboardWorkspace)
    const label = new ElementStub()
    label.tagName = 'BUTTON'
    label.closest.mockReturnValue(label)
    for (const key of ['c', 'x', 'd', 'v']) press(key, cmd, label)
    expect(store.getState().doc).toBe(artboardWorkspace)

    store.setSelection({ shapeIds: ['small-overflow'], nodes: [] })
    press('c', cmd)
    store.selectBoard('large')
    press('v', cmd)
    expect(store.getState().doc.boards).toHaveLength(2)
    expect(store.getState().doc.boards[1].shapes).toHaveLength(2)
    expect(store.getState().selectedBoardId).toBeNull()

    store.selectBoard('large')
    press('d', cmd)
    press('d', cmd)
    const { doc, activeBoardId, selectedBoardId } = store.getState()
    expect(doc.boards.map(({ name }) => name)).toEqual([
      'Small',
      'Large',
      'Large copy',
      'Large copy copy',
    ])
    expect(selectedBoardId).toBe(activeBoardId)
    expect(activeBoardId).toBe(doc.boards[3].id)
    store.undo()
    expect(store.getState()).toMatchObject({
      activeBoardId: doc.boards[2].id,
      selectedBoardId: null,
    })
  })

  it('pastes a copied snapshot repeatedly beside the active board with fresh nested IDs', () => {
    const [small, large] = artboardWorkspace.boards
    const source = {
      ...large,
      clipToArtboard: true,
      scaleOnResize: true,
      strokeWidth: 3,
      linecap: 'square' as const,
      linejoin: 'bevel' as const,
    }
    const input = {
      ...artboardWorkspace,
      boards: [small, source],
    } satisfies typeof artboardWorkspace
    const { store, press } = setup(input)
    store.selectBoard(source.id)
    press('c', cmd)
    expect(store.canUndo()).toBe(false)
    store.updateDoc('Change source', (board) => {
      board.name = 'Changed'
      board.shapes[0].subpaths[0].nodes[0].p.x = 500
    })
    store.activateBoard(small.id)
    press('v', cmd)
    press('v', cmd)
    const { doc, activeBoardId, selectedBoardId } = store.getState()
    const [first, second] = doc.boards.slice(2)
    expect(first.origin).toEqual({ x: source.origin.x + source.size + 8, y: small.origin.y })
    expect(second.origin).toEqual({ x: first.origin.x + first.size + 8, y: first.origin.y })
    expect(activeBoardId).toBe(second.id)
    expect(selectedBoardId).toBe(second.id)
    const ids = new Set<string>()
    for (const board of [source, first, second]) {
      const { id, origin, shapes, ...properties } = board
      expect(properties).toEqual({
        name: source.name,
        size: source.size,
        linecap: source.linecap,
        linejoin: source.linejoin,
        strokeWidth: source.strokeWidth,
        scaleOnResize: true,
        clipToArtboard: true,
      })
      const [shape] = shapes
      const [subpath] = shape.subpaths
      expect(subpath.nodes.map(({ p }) => p)).toEqual(
        source.shapes[0].subpaths[0].nodes.map(({ p }) => p),
      )
      for (const next of [id, shape.id, subpath.id, ...subpath.nodes.map((node) => node.id)]) {
        expect(ids.has(next)).toBe(false)
        ids.add(next)
      }
      expect(origin.y).toBe(board === source ? source.origin.y : small.origin.y)
    }
    store.undo()
    expect(store.getState().doc.boards).toHaveLength(3)
    store.redo()
    expect(store.getState()).toMatchObject({ doc, activeBoardId, selectedBoardId: null })
  })

  it('leaves the board and clipboard intact during transactions and artwork gestures', () => {
    const { store, press } = setup(artboardWorkspace)
    store.selectBoard('small')
    press('c', cmd)
    store.selectBoard('large')
    const tryShortcuts = () => {
      for (const key of ['c', 'x', 'v', 'd']) press(key, cmd)
      expect(store.getState().doc).toBe(artboardWorkspace)
      expect(store.getState().selectedBoardId).toBe('large')
      expect(store.canUndo()).toBe(false)
    }
    store.begin('Gesture')
    tryShortcuts()
    store.cancel()
    const unbind = store.bindArtworkActivity(() => true)
    tryShortcuts()
    unbind()
    press('v', cmd)
    expect(store.getState().doc.boards[2].name).toBe('Small')
  })

  it('cuts an empty board, preserves the payload on a last-board cut, and undoes each edit separately', () => {
    const [small, large] = artboardWorkspace.boards
    const empty = { ...large, shapes: [] }
    const { store, press } = setup({ ...artboardWorkspace, boards: [small, empty] })
    store.selectBoard(empty.id)
    press('x', cmd)
    expect(store.getState()).toMatchObject({ activeBoardId: small.id, selectedBoardId: null })
    expect(store.getState().doc.boards).toEqual([small])
    store.selectBoard(small.id)
    press('x', cmd)
    expect(store.getState().selectedBoardId).toBe(small.id)
    press('v', cmd)
    const pasted = store.getState().doc.boards[1]
    expect(pasted).toMatchObject({ name: empty.name, size: empty.size, shapes: [] })
    expect(pasted.id).not.toBe(empty.id)
    store.undo()
    expect(store.getState().doc.boards).toEqual([small])
    store.undo()
    expect(store.getState()).toMatchObject({ activeBoardId: empty.id, selectedBoardId: null })
    expect(store.getState().doc.boards).toEqual([small, empty])
    expect(store.canUndo()).toBe(false)
    store.redo()
    store.redo()
    expect(store.getState().doc.boards).toEqual([small, pasted])
  })
})

describe('local clipboard shortcuts', () => {
  const cmd = { ctrlKey: true }
  function path(id: string, xs: number[], closed = false) {
    return {
      id,
      type: 'path' as const,
      style: { strokeWidth: 3, linecap: 'square' as const },
      subpaths: [
        {
          id: `${id}-path`,
          closed,
          nodes: xs.map((x) => ({
            id: `${id}-${x}`,
            p: { x, y: 5 },
            mode: 'smooth' as const,
            hIn: { x: x - 1, y: 5 },
            hOut: { x: x + 1, y: 5 },
          })),
        },
      ],
    }
  }
  const ref = (shapeId: string, x: number) => ({
    shapeId,
    subpathId: `${shapeId}-path`,
    nodeId: `${shapeId}-${x}`,
  })

  it('copies snapshots in stacking order, cuts and pastes with independent history and fresh IDs', () => {
    const a = path('a', [1, 2, 3], true)
    const b = path('b', [4, 5])
    const doc = workspaceWithShapes([a, b])
    const { store, press } = setup(doc)
    const before = { shapeIds: ['b', 'a'], nodes: [] }
    store.setSelection(before)
    press('c', { metaKey: true })
    expect(store.canUndo()).toBe(false)
    store.updateDoc('Change style', (draft) => {
      draft.shapes[0].style.strokeWidth = 9
    })
    press('v', cmd)
    const pasted = store.getState().doc.boards[0].shapes.slice(2)
    expect(pasted.map((s) => s.style)).toEqual([a.style, b.style])
    const bounds = selectionBounds([a, b])!
    const dx = 62.5 - (bounds.x + bounds.w / 2)
    const moved = ({ x, y }: { x: number; y: number }) => ({ x: x + dx, y: y + 51.25 })
    const pastedBounds = selectionBounds(pasted)!
    expect(pastedBounds.w).toBeCloseTo(bounds.w)
    expect(pastedBounds.x + pastedBounds.w / 2).toBeCloseTo(62.5)
    expect(pastedBounds.y + pastedBounds.h / 2).toBeCloseTo(56.25)
    expect(pasted[1].subpaths[0].nodes[0].p).toEqual(moved(b.subpaths[0].nodes[0].p))
    expect(pasted[0].subpaths[0]).toMatchObject({
      closed: true,
      nodes: a.subpaths[0].nodes.map(({ p, hIn, hOut, mode }) => ({
        p: moved(p),
        hIn: moved(hIn),
        hOut: moved(hOut),
        mode,
      })),
    })
    const ids = (s: PathShape) => [
      s.id,
      ...s.subpaths.flatMap((sp) => [sp.id, ...sp.nodes.map((n) => n.id)]),
    ]
    expect(new Set([a, b, ...pasted].flatMap(ids)).size).toBe(18)
    expect(store.getState().selection.shapeIds).toEqual(pasted.map((s) => s.id))
    const after = store.getState().selection
    store.undo()
    expect(store.getState().selection).toEqual(before)
    store.redo()
    expect(store.getState().selection).toEqual(after)
    press('x', cmd)
    expect(store.getState().doc.boards[0].shapes).toHaveLength(2)
    expect(store.getState().selection.shapeIds).toEqual([])
    press('v', cmd)
    expect(store.getState().selection.shapeIds).not.toEqual(after.shapeIds)
    store.undo()
    store.undo()
    expect(store.getState().selection).toEqual(after)
  })

  it('pastes a copied shape as separate contours in the target after switching to node mode', () => {
    const source = path('source', [0, 4, 8], true)
    source.subpaths.push({ ...path('extra', [0, 4]).subpaths[0] })
    const target = { ...path('target', [24, 30]), style: { strokeWidth: 8 } }
    const original = workspaceWithShapes([source, target])
    const { store, viewport, press } = setup(original)
    const select = createSelectTool(store)
    const click = (x: number) => {
      const event = {
        pt: { x, y: 5 },
        zoom: viewport.zoom,
        shift: false,
        alt: false,
        space: false,
        suspendSnap: false,
        snap: (point: { x: number; y: number }) => ({ point, targets: { x: null, y: null } }),
      }
      select.pointerDown(event)
      select.pointerUp(event)
    }

    click(4)
    expect(store.getState().selection.shapeIds).toEqual([source.id])
    press('c', cmd)
    click(27)
    expect(press('Enter', {})).toBe(true)
    const before = store.getState()
    expect(before.ui.mode).toBe('node')
    expect(before.selection).toEqual({ shapeIds: [target.id], nodes: [] })
    press('v', cmd)

    const { doc, history } = store.getState()
    expect(doc.boards[0].shapes.map((shape) => shape.id)).toEqual([source.id, target.id])
    const pasted = doc.boards[0].shapes[1]
    expect(pasted.style).toEqual(target.style)
    expect(pasted.subpaths[0]).toEqual(target.subpaths[0])
    const appended = pasted.subpaths.slice(1)
    expect(appended.map(({ closed, nodes }) => [closed, nodes.length])).toEqual([
      [true, 3],
      [false, 2],
    ])
    const ids = doc.boards[0].shapes.flatMap((shape) =>
      shape.subpaths.flatMap((sp) => [sp.id, ...sp.nodes.map((node) => node.id)]),
    )
    expect(new Set(ids).size).toBe(ids.length)
    const bounds = selectionBounds([{ ...pasted, subpaths: appended }])!
    expect(bounds.x + bounds.w / 2).toBeCloseTo(62.5)
    expect(bounds.y + bounds.h / 2).toBeCloseTo(56.25)
    const paths = [...serializeBody(contentOfFirstBoard(doc)).matchAll(/<path d="([^"]+)"/g)]
    expect(paths).toHaveLength(2)
    expect(paths[1][1].match(/M/g)).toHaveLength(3)
    expect(history.past).toHaveLength(1)
    store.undo()
    expect(store.getState().doc).toBe(before.doc)
    expect(store.getState().selection).toEqual(before.selection)
  })

  it('keeps the closed seam together, preserves whole contours, and never bridges gaps', () => {
    const a = path('a', [0, 1, 2, 3, 4, 5, 6, 7], true)
    const b = path('b', [8, 9, 10], true)
    const { store, press } = setup(workspaceWithShapes([a, b]))
    store.setUi({ mode: 'node' })
    store.setSelection({
      shapeIds: ['b', 'a'],
      nodes: [
        ref('a', 0),
        ref('a', 4),
        ref('a', 3),
        ref('a', 7),
        ref('b', 10),
        ref('b', 8),
        ref('b', 9),
      ],
    })
    press('c', cmd)
    store.setUi({ mode: 'shape', activeTool: 'pen' })
    press('v', cmd)
    const { doc, selection, ui } = store.getState()
    const [pa, pb] = doc.boards[0].shapes.slice(2)
    expect(pa.style).toEqual(a.style)
    const startX = pa.subpaths[0].nodes[0].p.x
    expect(pa.subpaths.map((sp) => sp.nodes.map((n) => n.p.x))).toEqual([
      [startX, startX - 7],
      [startX - 4, startX - 3],
    ])
    for (const sp of pa.subpaths) {
      expect(sp.closed).toBe(false)
      expect(sp.nodes[0].hIn).toBeUndefined()
      expect(sp.nodes[0].hOut).toBeDefined()
      expect(sp.nodes[1].hIn).toBeDefined()
      expect(sp.nodes[1].hOut).toBeUndefined()
    }
    expect(pb.subpaths[0].closed).toBe(true)
    expect(pb.subpaths[0].nodes[0].hIn).toEqual({ x: startX, y: 56.25 })
    expect(selection.shapeIds).toEqual([pa.id, pb.id])
    expect(selection.nodes).toHaveLength(7)
    expect(ui).toMatchObject({ mode: 'node', activeTool: 'select' })
  })

  it.each(['node', 'segment', 'shape', 'fallback'])(
    'pastes connected contours using the %s destination rule',
    (target) => {
      const a = path('a', [0, 1, 2], true)
      const b = path('b', [3, 4])
      const dest = { ...path('dest', [8, 9]), style: { ...a.style, strokeWidth: 8 } }
      const { store, press } = setup(workspaceWithShapes([a, b, dest]))
      store.setUi({ mode: 'node' })
      store.setSelection({
        shapeIds: ['a', 'b'],
        nodes: [ref('a', 0), ref('a', 1), ref('a', 2), ref('b', 3), ref('b', 4)],
      })
      press('c', cmd)
      for (const nodes of [[], [ref('a', 0), ref('dest', 8)]]) {
        store.setSelection({ shapeIds: ['a', 'dest'], nodes })
        const ambiguous = store.getState()
        press('v', cmd)
        expect(store.getState()).toBe(ambiguous)
      }
      store.setSelection({
        shapeIds:
          target === 'fallback'
            ? ['missing']
            : target === 'shape'
              ? ['missing', 'dest']
              : ['a', 'dest'],
        nodes: target === 'node' ? [ref('dest', 8)] : [ref('missing', 0)],
        ...(target === 'segment'
          ? {
              nodes: [],
              segment: {
                shapeId: 'dest',
                subpathId: 'dest-path',
                fromId: 'dest-8',
                toId: 'dest-9',
              },
            }
          : {}),
      })
      // History restores the live part of the selection.
      const before = store.getState()
      press('v', cmd)
      const { doc, selection, history } = store.getState()
      const standalone = target === 'fallback'
      expect(doc.boards[0].shapes).toHaveLength(standalone ? 5 : 3)
      expect(doc.boards[0].shapes[2].style).toEqual(dest.style)
      expect(doc.boards[0].shapes[2].subpaths[0]).toEqual(dest.subpaths[0])
      const owners = standalone ? doc.boards[0].shapes.slice(3) : [doc.boards[0].shapes[2]]
      const contours = standalone
        ? owners.flatMap((shape) => shape.subpaths)
        : owners[0].subpaths.slice(1)
      expect(contours.map(({ closed, nodes }) => [closed, nodes.length])).toEqual([
        [true, 3],
        [false, 2],
      ])
      const ids = (shapes: (typeof doc.boards)[0]['shapes']) =>
        shapes.flatMap((shape) =>
          shape.subpaths.flatMap((sp) => [sp.id, ...sp.nodes.map((node) => node.id)]),
        )
      const allIds = ids(doc.boards[0].shapes)
      expect(new Set(allIds).size).toBe(allIds.length)
      expect(selection.shapeIds).toEqual(owners.map(({ id }) => id))
      expect(selection.nodes).toEqual(
        owners.flatMap((shape) =>
          shape.subpaths
            .filter((sp) => contours.includes(sp))
            .flatMap((sp) =>
              sp.nodes.map((node) => ({ shapeId: shape.id, subpathId: sp.id, nodeId: node.id })),
            ),
        ),
      )
      expect(history.past).toHaveLength(1)
      store.undo()
      expect(store.getState().doc).toBe(before.doc)
      expect(store.getState().selection).toEqual({
        ...before.selection,
        shapeIds: before.selection.shapeIds.filter((id) => id !== 'missing'),
        nodes: before.selection.nodes.filter((node) => node.shapeId !== 'missing'),
      })
      store.redo()
      expect(store.getState().doc).toBe(doc)
      expect(store.getState().selection).toEqual(selection)
    },
  )

  it('joins cuts and pastes mixed runs atomically, preserving all loose points in path order', () => {
    const a = path('a', [0, 1, 2, 3, 4, 5, 6, 7])
    const { store, press } = setup(workspaceWithShapes([a]))
    store.setUi({ mode: 'node' })
    const before = { shapeIds: ['a'], nodes: [ref('a', 6), ref('a', 4), ref('a', 3), ref('a', 1)] }
    store.setSelection(before)
    press('x', cmd)
    const cut = store.getState()
    expect(cut.doc.boards[0].shapes[0].subpaths[0].nodes.map((n) => n.p.x)).toEqual([0, 2, 5, 7])
    press('v', cmd)
    expect(store.getState()).toBe(cut)
    store.setSelection({ shapeIds: ['a'], nodes: [ref('a', 0), ref('a', 2)] })
    const ambiguous = store.getState()
    press('v', cmd)
    expect(store.getState()).toBe(ambiguous)
    const destination = { shapeIds: ['a'], nodes: [ref('a', 2)] }
    store.setSelection(destination)
    press('v', cmd)
    const { doc, selection, history } = store.getState()
    const nodes = doc.boards[0].shapes[0].subpaths[0].nodes
    expect(nodes.map((n) => n.p.x)).toEqual([0, 2, 60, 65, 5, 7])
    expect(nodes[2]).toMatchObject({
      mode: 'smooth',
      p: { x: 60, y: 56.25 },
      hIn: { x: 59, y: 56.25 },
      hOut: { x: 61, y: 56.25 },
    })
    expect(nodes[2].id).not.toBe('a-1')
    expect(doc.boards[0].shapes).toHaveLength(1)
    expect(doc.boards[0].shapes[0].subpaths[1].nodes.map((n) => n.p.x)).toEqual([62, 63])
    expect(selection.nodes).toHaveLength(4)
    expect(selection.shapeIds).toEqual(['a'])
    expect(history.past).toHaveLength(2)
    store.undo()
    expect(store.getState().doc).toBe(cut.doc)
    expect(store.getState().selection).toEqual(destination)
    store.undo()
    expect(store.getState().selection).toEqual(before)
    store.redo()
    store.redo()
    expect(store.getState().doc).toBe(doc)
    expect(store.getState().selection).toEqual(selection)
  })

  it('centers a lone point after the chosen anchor on every paste using the latest viewport', () => {
    const a = path('a', [0, 1, 2])
    const { store, press } = setup(workspaceWithShapes([a]))
    store.setUi({ mode: 'node' })
    store.setSelection({ shapeIds: ['a'], nodes: [ref('a', 0)] })
    press('c', cmd)
    const destination = { shapeIds: ['a'], nodes: [ref('a', 1)] }
    store.setSelection(destination)
    press('v', cmd)
    store.setUi({
      viewport: { zoom: 2, panX: 20, panY: 40 },
      canvasSize: { width: 200, height: 120 },
    })
    store.setSelection(destination)
    press('v', cmd)
    const nodes = store.getState().doc.boards[0].shapes[0].subpaths[0].nodes
    expect(nodes.map((n) => n.p)).toEqual([
      { x: 0, y: 5 },
      { x: 1, y: 5 },
      { x: 40, y: 10 },
      { x: 62.5, y: 56.25 },
      { x: 2, y: 5 },
    ])
    expect(nodes[2].hIn).toEqual({ x: 39, y: 10 })
  })

  it('does not overwrite a valid clipboard on a last-node cut, stale ref, or segment selection', () => {
    const a = path('a', [0, 1])
    const other = path('other', [2, 3])
    const { store, press } = setup(workspaceWithShapes([a, other]))
    store.setSelection({ shapeIds: ['other'], nodes: [] })
    press('c', cmd)
    store.setUi({ mode: 'node' })
    store.setSelection({ shapeIds: ['a'], nodes: [ref('a', 0)] })
    const before = store.getState()
    press('x', cmd)
    expect(store.getState()).toBe(before)
    store.setSelection({ shapeIds: ['a'], nodes: [ref('a', 999)] })
    press('c', cmd)
    press('x', cmd)
    store.setSelection({
      shapeIds: ['a'],
      nodes: [],
      segment: { shapeId: 'a', subpathId: 'a-path', fromId: 'a-0', toId: 'a-1' },
    })
    expect(store.getState().selection.segment).toBeDefined()
    press('c', cmd)
    press('x', cmd)
    expect(store.canUndo()).toBe(false)
    press('v', cmd)
    const { doc, selection } = store.getState()
    expect(doc.boards[0].shapes).toHaveLength(2)
    expect(doc.boards[0].shapes[0].subpaths[1].nodes.map((n) => n.p.x)).toEqual([62, 63])
    expect(selection.segment).toBeUndefined()
  })

  it('ignores repeats and open gestures, leaves native fields alone, and isolates editors', () => {
    const a = path('a', [0, 1])
    const { store, press } = setup(workspaceWithShapes([a]))
    store.setSelection({ shapeIds: ['a'], nodes: [] })
    for (const key of ['c', 'x', 'v']) {
      expect(press(key, cmd, new ElementStub())).toBe(false)
      press(key, { ...cmd, repeat: true })
    }
    press('v', cmd)
    expect(store.canUndo()).toBe(false)
    store.begin('Gesture')
    press('c', cmd)
    press('x', cmd)
    store.cancel()
    press('v', cmd)
    expect(store.canUndo()).toBe(false)
    press('c', cmd)
    store.begin('Gesture')
    press('v', cmd)
    store.cancel()
    expect(store.canUndo()).toBe(false)
    const second = setup()
    second.press('v', cmd)
    expect(second.store.getState().doc.boards[0].shapes).toEqual([])
  })
})

describe('Combine Paths shortcut', () => {
  const picks = { shapeIds: ['small-interior', 'small-overflow'], nodes: [] }
  const cmd = { metaKey: true }

  it.each([cmd, { ctrlKey: true }])('combines the active board selection (%j)', (mods) => {
    const { store, press } = setup(artboardWorkspace)
    store.setSelection(picks)
    expect(press('e', { ...mods, repeat: true })).toBe(true)
    expect(store.canUndo()).toBe(false)
    expect(press('e', mods)).toBe(true)
    const { doc, selection } = store.getState()
    expect(doc.boards[0].shapes).toHaveLength(1)
    expect(doc.boards[0].shapes[0].subpaths).toEqual(
      artboardWorkspace.boards[0].shapes.flatMap((shape) => shape.subpaths),
    )
    expect(doc.boards[1]).toBe(artboardWorkspace.boards[1])
    expect(selection).toEqual({ shapeIds: ['small-interior'], nodes: [] })
  })

  it('leaves native fields, other tools, node mode, and gestures alone', () => {
    const { store, press } = setup(artboardWorkspace)
    store.setSelection(picks)
    expect(press('e', cmd, new ElementStub())).toBe(false)
    expect(press('e', { ...cmd, shiftKey: true })).toBe(false)
    store.setUi({ mode: 'node' })
    expect(press('e', cmd)).toBe(false)
    store.setUi({ mode: 'shape' })
    expect(press('e', {})).toBe(true)
    expect(store.getState().ui.activeTool).toBe('ellipse')
    expect(press('e', cmd)).toBe(false)
    store.setUi({ activeTool: 'select' })
    store.begin('Gesture')
    expect(press('e', cmd)).toBe(false)
    store.cancel()
    const unbind = store.bindArtworkActivity(() => true)
    press('e', cmd)
    unbind()
    store.selectBoard('small')
    expect(press('e', cmd)).toBe(false)
    expect(store.getState().doc).toBe(artboardWorkspace)
    expect(store.canUndo()).toBe(false)
  })
})
