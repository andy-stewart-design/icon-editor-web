import { defaultArtboardProperties } from '../model'
import { contentOfFirstBoard, workspaceWithShapes } from '../test-fixtures/artboard-workspace'
import { describe, expect, it } from 'vitest'
import { nudgeSelection, selectAll } from '../commands/selection'
import { selectionBounds } from '../geometry/bounds'
import { makeLine, makeRect } from '../geometry/shapes'
import { type IconDoc, type PathShape, type Pt } from '../model'
import { createEditorStore } from '../store'
import { createSelectTool, hitTestShape } from './selectTool'
import type { ToolEvent } from './types'

const noSnap = (pt: Pt) => ({ point: pt, targets: { x: null, y: null } })
const ev = (x: number, y: number, o: Partial<ToolEvent> = {}): ToolEvent => ({
  pt: { x, y },
  zoom: 16,
  shift: false,
  alt: false,
  space: false,
  suspendSnap: false,
  snap: noSnap,
  ...o,
})

// Horizontal 1.5-wide line from x=2 to x=22 at height y.
function hline(y: number): PathShape {
  const s = makeLine({ x: 2, y }, { x: 22, y })
  if (!s) throw new Error('degenerate line')
  return s
}

function docWith(shapes: PathShape[]): IconDoc {
  return workspaceWithShapes(shapes)
}

describe('select tool hit testing (AC10)', () => {
  it('selects a shape clicked just outside a 1.5 stroke; empty click clears the selection', () => {
    const line = hline(4)
    const store = createEditorStore(docWith([line]))
    const tool = createSelectTool(store)
    // zoom 16: tolerance 6/16 = 0.375, plus half the 1.5 stroke = 0.75, so reach is 1.125 doc units.
    expect(hitTestShape(contentOfFirstBoard(store.getState().doc), { x: 12, y: 5.1 }, 16)).toBe(
      line.id,
    )
    expect(hitTestShape(contentOfFirstBoard(store.getState().doc), { x: 12, y: 6 }, 16)).toBeNull()

    tool.pointerDown(ev(12, 5.1))
    tool.pointerUp(ev(12, 5.1))
    expect(store.getState().selection.shapeIds).toEqual([line.id])

    tool.pointerDown(ev(12, 12))
    tool.pointerUp(ev(12, 12))
    expect(store.getState().selection.shapeIds).toEqual([])
    expect(store.getState().history.past).toHaveLength(0)
  })
})

describe('select tool marquee and Shift toggle (AC11)', () => {
  it('marquee selects every intersected shape; Shift-click adds then removes one', () => {
    const [a, b, c] = [hline(2), hline(10), hline(18)]
    const store = createEditorStore(docWith([a, b, c]))
    const tool = createSelectTool(store)

    // Marquee across the top two lines only, dragged from empty space.
    tool.pointerDown(ev(0, 0))
    tool.pointerMove(ev(24, 12))
    expect(tool.overlay()).toEqual([{ kind: 'marquee', rect: { x: 0, y: 0, w: 24, h: 12 } }])
    tool.pointerUp(ev(24, 12))
    expect(store.getState().selection.shapeIds).toEqual([a.id, b.id])

    // Shift-click the third line adds it; Shift-click again removes it.
    tool.pointerDown(ev(12, 18, { shift: true }))
    tool.pointerUp(ev(12, 18, { shift: true }))
    expect(store.getState().selection.shapeIds).toEqual([a.id, b.id, c.id])
    tool.pointerDown(ev(12, 18, { shift: true }))
    tool.pointerUp(ev(12, 18, { shift: true }))
    expect(store.getState().selection.shapeIds).toEqual([a.id, b.id])
    expect(store.getState().history.past).toHaveLength(0)
  })
})

describe('select tool drag-move (AC37, AC38)', () => {
  it('a drag is one history entry that undo reverts; Esc restores with no entry', () => {
    const line = hline(4)
    const store = createEditorStore(docWith([line]))
    store.setUi({ snapEnabled: false })
    const original = store.getState().doc
    const tool = createSelectTool(store)

    tool.pointerDown(ev(12, 4))
    tool.pointerMove(ev(14, 4))
    tool.pointerMove(ev(16, 6))
    tool.pointerMove(ev(20, 9))
    expect(store.getState().tx).not.toBeNull()
    expect(store.getState().doc.boards[0].shapes[0].subpaths[0].nodes[0].p).toEqual({
      x: 2 + 8,
      y: 4 + 5,
    })
    tool.pointerUp(ev(20, 9))
    expect(store.getState().tx).toBeNull()
    expect(store.getState().history.past).toHaveLength(1)
    expect(store.getState().selection.shapeIds).toEqual([line.id])

    store.undo()
    expect(store.getState().doc).toBe(original)
    expect(store.getState().history.past).toHaveLength(0)

    // Esc mid-drag: back to the pre-drag doc, and no entry.
    tool.pointerDown(ev(12, 4))
    tool.pointerMove(ev(18, 10))
    tool.keyDown('Escape')
    expect(store.getState().tx).toBeNull()
    expect(store.getState().doc).toBe(original)
    expect(store.getState().history.past).toHaveLength(0)
    tool.pointerUp(ev(18, 10))
    expect(store.getState().history.past).toHaveLength(0)
  })
})

describe('select tool click versus drag', () => {
  it('a click on an off-grid shape leaves it where it is, even with snapping on; a real drag snaps', () => {
    const line = makeLine({ x: 2.13, y: 4.07 }, { x: 22.13, y: 4.07 })!
    const store = createEditorStore(docWith([line]))
    store.setUi({ snapEnabled: true, snapIncrement: 0.5 })
    const original = store.getState().doc
    const tool = createSelectTool(store)

    // Press, with a sub-threshold wobble (1 screen px at zoom 16); x = 8 stays clear of the resize handles, then release.
    tool.pointerDown(ev(8, 4.07))
    tool.pointerMove(ev(8.06, 4.07))
    tool.pointerUp(ev(8.06, 4.07))
    expect(store.getState().doc).toBe(original)
    expect(store.getState().history.past).toHaveLength(0)
    expect(store.getState().selection.shapeIds).toEqual([line.id])

    // A real drag still snaps the bounds corner to the grid.
    tool.pointerDown(ev(8, 4.07))
    tool.pointerMove(ev(9, 4.07))
    tool.pointerUp(ev(9, 4.07))
    const p = store.getState().doc.boards[0].shapes[0].subpaths[0].nodes[0].p
    expect(p.x * 2).toBeCloseTo(Math.round(p.x * 2), 9)
    expect(store.getState().history.past).toHaveLength(1)
  })
})

describe('nudge and select-all commands (AC12)', () => {
  it('moves by the increment (even with snapping off) or eight times the increment with Shift, one entry each', () => {
    const line = hline(4)
    const store = createEditorStore(docWith([line]))
    store.setUi({ snapEnabled: false, snapIncrement: 0.5 })
    const x0 = () => store.getState().doc.boards[0].shapes[0].subpaths[0].nodes[0].p.x

    store.setSelection({ shapeIds: [line.id], nodes: [] })
    store.dispatch(nudgeSelection(store.getState().selection, 'right', 0.5, false))
    expect(x0()).toBe(2.5)
    store.dispatch(nudgeSelection(store.getState().selection, 'right', 0.5, true))
    expect(x0()).toBe(6.5)
    expect(store.getState().history.past).toHaveLength(2)
  })

  it('select-all selects every shape without a history entry', () => {
    const store = createEditorStore(docWith([hline(2), hline(10)]))
    store.dispatch(selectAll(contentOfFirstBoard(store.getState().doc)))
    expect(store.getState().selection.shapeIds).toHaveLength(2)
    expect(store.getState().history.past).toHaveLength(0)
  })
})

describe('select tool handles', () => {
  it.each([
    [20, 20, 12, 8, 8],
    [44, 20, 12, 32, 8],
    [4, 20, 4, 8, 8],
  ])('keeps live radius requests when dragging SE to (%i, %i)', (x, y, left, w, h) => {
    const r = makeRect(12, 12, 4, 4)!
    r.defaultCornerRadius = 2
    r.subpaths[0].nodes[0].cornerRadius = 1
    const store = createEditorStore(docWith([r]))
    store.setUi({ snapEnabled: false })
    store.setSelection({ shapeIds: [r.id], nodes: [] })
    const tool = createSelectTool(store)
    tool.pointerDown(ev(16, 16))
    tool.pointerMove(ev(x, y))
    tool.pointerUp(ev(x, y))
    const [out] = store.getState().doc.boards[0].shapes
    expect(selectionBounds([out])).toEqual({ x: left, y: 12, w, h })
    expect(out.defaultCornerRadius).toBe(2)
    expect(out.subpaths[0].nodes.map((n) => n.cornerRadius)).toEqual([
      1,
      undefined,
      undefined,
      undefined,
    ])
  })

  it('dragging the se handle resizes as one history entry; the rotate handle rotates; Esc restores', () => {
    const r = makeRect(4, 4, 8, 8)
    if (!r) throw new Error('degenerate rect')
    const doc = docWith([r])
    const target = {
      ...defaultArtboardProperties(),
      id: 'target',
      name: 'Target',
      origin: { x: 14, y: 3 },
      size: 24,
      shapes: [],
    }
    doc.boards.push(target)
    const store = createEditorStore(doc)
    store.setUi({ snapEnabled: false })
    store.setSelection({ shapeIds: [r.id], nodes: [] })
    const original = store.getState().doc
    const tool = createSelectTool(store)

    tool.pointerDown(ev(12, 12)) // the se corner
    const drop = ev(20, 20, { workspacePt: { x: 20, y: 20 } })
    tool.pointerMove(drop)
    expect(tool.overlay().some(({ kind }) => kind === 'transferTarget')).toBe(false)
    tool.pointerUp(drop)
    expect(store.getState().doc.boards[1]).toBe(target)
    expect(selectionBounds([store.getState().doc.boards[0].shapes[0]])).toEqual({
      x: 4,
      y: 4,
      w: 16,
      h: 16,
    })
    expect(store.getState().history.past).toHaveLength(1)

    // Rotate handle: 22 screen px above the top edge at zoom 16, then a quarter turn about the center (12,12).
    store.undo()
    const top = 4 - 22 / 16
    tool.pointerDown(ev(8, top))
    tool.pointerMove(ev(8 + 4 + (4 - top), 8)) // pointer swings to the right of center
    tool.pointerMove(ev(8, top)) // and back: no net rotation
    tool.pointerCancel()
    expect(store.getState().doc).toBe(original)
    expect(store.getState().history.past).toHaveLength(0)
  })
})

describe('select tool cursor', () => {
  it('shows the resize arrow over a handle, grab over the rotate handle, default elsewhere', () => {
    const r = makeRect(4, 4, 8, 8)
    if (!r) throw new Error('degenerate rect')
    const store = createEditorStore(docWith([r]))
    store.setSelection({ shapeIds: [r.id], nodes: [] })
    const tool = createSelectTool(store)

    tool.hover(ev(12, 12)) // se
    expect(tool.cursor).toBe('nwse-resize')
    tool.hover(ev(12, 4)) // ne
    expect(tool.cursor).toBe('nesw-resize')
    tool.hover(ev(8, 4 - 22 / 16)) // rotate
    expect(tool.cursor).toBe('grab')
    tool.hover(ev(20, 20))
    expect(tool.cursor).toBe('default')
  })
})

function transferSetup(sourceOnTop = false) {
  const a = hline(4)
  a.subpaths[0].nodes[0].hOut = { x: 7, y: 4 }
  a.subpaths[0].nodes[1].hIn = { x: 17, y: 4 }
  const b = hline(8)
  const stay = hline(20)
  const existing = [hline(10), hline(12)]
  const doc = docWith([a, stay, b])
  const source = doc.boards[0]
  source.origin = { x: -10, y: 5 }
  const target = {
    ...defaultArtboardProperties(),
    id: 'target',
    name: 'Target',
    size: 16,
    origin: { x: 8.125, y: 3 },
    shapes: existing,
  }
  if (sourceOnTop) doc.boards.unshift(target)
  else doc.boards.push(target)
  const store = createEditorStore(doc)
  store.activateBoard(source.id)
  store.setSelection({ shapeIds: [b.id, a.id], nodes: [] })
  const tool = createSelectTool(store)
  const sample = (x: number, y = 4) => ev(x, y, { workspacePt: { x: x - 10, y: y + 5 } })
  const cue = () => tool.overlay().find(({ kind }) => kind === 'transferTarget')
  const board = (id: string) => store.getState().doc.boards.find((b) => b.id === id)
  const original = store.getState().doc
  const saves: IconDoc[] = []
  store.subscribeCommitted((doc) => saves.push(doc))
  // An offset grab on the stroke, away from group transform handles.
  tool.pointerDown(sample(5))
  return { a, b, stay, existing, source, target, store, tool, sample, cue, board, original, saves }
}

it('transfers the selected group at the raw cursor, without resnapping, in one committed edit', () => {
  const { a, b, stay, existing, source, target, store, tool, sample, cue, board, original, saves } =
    transferSetup()
  // Cursor is just inside the target, but a snapped cursor would be outside.
  const drop = sample(18.15)
  tool.pointerMove(drop)
  expect(cue()).toEqual({ kind: 'transferTarget', boardId: target.id })
  expect(store.getState().activeBoardId).toBe(source.id)
  expect(saves).toEqual([])
  const preview = board(source.id)!.shapes
  tool.pointerUp(drop)
  const after = store.getState().doc
  expect(cue()).toBeUndefined()
  expect(board(source.id)?.shapes).toEqual([stay])
  expect(board(target.id)?.shapes.map(({ id }) => id)).toEqual([
    ...existing.map(({ id }) => id),
    a.id,
    b.id,
  ])
  expect(board(target.id)?.shapes.slice(0, 2)).toEqual(existing)
  for (const [i, shape] of board(target.id)!.shapes.slice(2).entries()) {
    const before = preview.filter(({ id }) => id !== stay.id)[i]
    for (const [j, node] of shape.subpaths[0].nodes.entries()) {
      const prior = before.subpaths[0].nodes[j]
      expect(node.id).toBe(prior.id)
      for (const key of ['p', 'hIn', 'hOut'] as const) {
        if (!prior[key]) expect(node[key]).toBeUndefined()
        else {
          expect(node[key]!.x + target.origin.x).toBeCloseTo(prior[key].x + source.origin.x)
          expect(node[key]!.y + target.origin.y).toBeCloseTo(prior[key].y + source.origin.y)
        }
      }
    }
  }
  expect(store.getState().activeBoardId).toBe(target.id)
  expect(store.getState().selection.shapeIds).toEqual([b.id, a.id])
  tool.pointerUp(drop)
  tool.pointerCancel()
  expect(saves).toEqual([after])
  expect(store.getState().history.past).toHaveLength(1)
  store.undo()
  expect(store.getState().doc).toBe(original)
  expect(store.getState().activeBoardId).toBe(source.id)
  store.redo()
  expect(store.getState().doc).toBe(after)
  expect(store.getState().activeBoardId).toBe(target.id)
  expect(store.getState().selection.shapeIds).toEqual([b.id, a.id])
})

it.each(['source on top', 'blank drop', 'outside canvas'] as const)(
  'moves without transfer: %s',
  (kind) => {
    const { source, target, store, tool, sample, cue, board } = transferSetup(
      kind === 'source on top',
    )
    tool.pointerMove(sample(20))
    expect(Boolean(cue())).toBe(kind !== 'source on top')
    // The shape can overlap the target even when the offset cursor is off the boards.
    const drop = kind === 'blank drop' ? sample(36) : sample(20)
    if (kind === 'outside canvas') delete drop.workspacePt
    tool.pointerUp(drop)
    expect(cue()).toBeUndefined()
    expect(board(source.id)?.shapes.map(({ id }) => id)).toEqual(source.shapes.map(({ id }) => id))
    expect(board(source.id)?.shapes[0]).not.toEqual(source.shapes[0])
    expect(board(target.id)).toBe(target)
    expect(store.getState().history.past).toHaveLength(1)
  },
)

it.each(['Escape', 'pointer cancel'] as const)(
  'clears a transfer preview on %s and ignores late events',
  (cancel) => {
    const { original, source, store, tool, sample, cue, saves } = transferSetup()
    const drop = sample(20)
    tool.pointerMove(drop)
    expect(cue()).toBeDefined()
    tool.pointerMove(sample(36))
    expect(cue()).toBeUndefined()
    tool.pointerMove(drop)
    if (cancel === 'Escape') tool.keyDown(cancel)
    else tool.pointerCancel()
    tool.pointerMove(drop)
    tool.pointerUp(drop)
    expect(cue()).toBeUndefined()
    expect(store.getState().doc).toBe(original)
    expect(store.getState().activeBoardId).toBe(source.id)
    expect(store.getState().tx).toBeNull()
    expect(store.getState().history.past).toEqual([])
    expect(saves).toEqual([])
  },
)
