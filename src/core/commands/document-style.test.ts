import { serializeSvg } from '../serialize'
import { addArtboard, duplicateArtboard } from './artboards'
import {
  artboardWorkspace,
  contentOfFirstBoard,
  workspaceWithShapes,
} from '../test-fixtures/artboard-workspace'
import { describe, expect, it } from 'vitest'
import { makeLine, makeRect } from '../geometry/shapes'
import { evaluateRoundedSubpath } from '../geometry/rounded-path'
import { selectionBounds } from '../geometry/bounds'
import { type PathShape } from '../model'
import { validateArtboardSize } from '../validation'
import { createEditorStore } from '../store'
import {
  resizeArtboard,
  resizeArtboardFromCorner,
  setArtboardLinecap,
  setArtboardStrokeWidth,
  setArtboardScaleOnResize,
  setArtboardLinejoin,
} from './document'
import {
  resetLinecap,
  selectionField,
  selectionRect,
  setLinecapOverride,
  setSelectionBounds,
  setStrokeWidthOverride,
} from './style'

function line(a: [number, number], b: [number, number]): PathShape {
  const s = makeLine({ x: a[0], y: a[1] }, { x: b[0], y: b[1] })
  if (!s) throw new Error('degenerate line')
  return s
}

function rect(x: number, y: number, w: number, h: number): PathShape {
  const s = makeRect(x, y, w, h)
  if (!s) throw new Error('degenerate rect')
  return s
}

function setup(shapes: PathShape[]) {
  const store = createEditorStore(workspaceWithShapes(shapes))
  const select = (...ids: string[]) => store.setSelection({ shapeIds: ids, nodes: [] })
  return { store, select }
}

const anchors = (s: PathShape) => s.subpaths.flatMap((sp) => sp.nodes.map((n) => n.p))

describe('artboard corner resize', () => {
  it.each([
    ['nw', -6, -6, -6, -6],
    ['ne', 6, -6, 0, -6],
    ['sw', -6, 6, -6, 0],
    ['se', 6, 6, 0, 0],
  ] as const)('keeps the opposite corner anchored for %s', (corner, x, y, dx, dy) => {
    const store = createEditorStore(artboardWorkspace)
    const [before, other] = store.getState().doc.boards
    store.dispatch(resizeArtboardFromCorner(corner, { x, y }))
    const [after, untouched] = store.getState().doc.boards
    expect(after.size).toBe(30)
    expect(after.origin).toEqual({ x: before.origin.x + dx, y: before.origin.y + dy })
    expect(untouched).toBe(other)
  })

  it('rounds size and clamps in both directions without flipping', () => {
    const store = createEditorStore(artboardWorkspace)
    store.begin('Resize artboard')
    for (const [delta, size] of [
      [-2000, 8],
      [1.6, 26],
      [2000, 256],
    ]) {
      store.update(resizeArtboardFromCorner('ne', { x: delta, y: -delta }).recipe)
      expect(store.getState().doc.boards[0]).toMatchObject({
        size,
        origin: { x: -12.25, y: 32.25 - size },
      })
    }
    store.cancel()
  })

  it.each([
    [300.25, -1, 299, 8],
    [4.75, 1, 6, 256],
  ])(
    'resizes a persisted size of %s gradually toward the normal range',
    (start, step, next, limit) => {
      const doc = workspaceWithShapes([])
      doc.boards[0].size = start
      const store = createEditorStore(doc)
      const resize = (d: number) =>
        store.update(resizeArtboardFromCorner('se', { x: d, y: d }).recipe)
      store.begin('Resize artboard')
      for (const d of [-step * 0.1, -step * 10, step * 0.1]) {
        resize(d)
        expect(store.getState().doc).toBe(doc)
      }
      resize(step)
      expect(store.getState().doc.boards[0].size).toBe(next)
      resize(step * 1000)
      expect(store.getState().doc.boards[0].size).toBe(limit)
      resize(0)
      store.commit()
      expect(store.getState().doc).toBe(doc)
      expect(store.getState().history.past).toHaveLength(0)
    },
  )

  it.each([false, true])(
    'keeps all clipped artwork and applies scale=%s from the transaction base',
    (scaleOnResize) => {
      const shape = line([2, 4], [22, 24])
      shape.subpaths[0].nodes[0].hOut = { x: 6, y: 8 }
      const doc = workspaceWithShapes([shape])
      Object.assign(doc.boards[0], {
        origin: { x: 10, y: 20 },
        scaleOnResize,
        clipToArtboard: true,
      })
      const store = createEditorStore(doc)
      store.begin('Resize artboard')
      store.update(resizeArtboardFromCorner('nw', { x: 16, y: 16 }).recipe)
      store.update(resizeArtboardFromCorner('nw', { x: 12, y: 12 }).recipe)
      store.commit()
      const board = store.getState().doc.boards[0]
      expect(board).toMatchObject({ size: 12, origin: { x: 22, y: 32 }, clipToArtboard: true })
      expect(anchors(board.shapes[0])).toEqual(
        scaleOnResize
          ? [
              { x: 1, y: 2 },
              { x: 11, y: 12 },
            ]
          : [
              { x: -10, y: -8 },
              { x: 10, y: 12 },
            ],
      )
      expect(board.shapes[0].subpaths[0].nodes[0].hOut).toEqual(
        scaleOnResize ? { x: 3, y: 4 } : { x: -6, y: -4 },
      )
      expect(store.getState().history.past).toHaveLength(1)
      store.undo()
      expect(store.getState().doc).toBe(doc)
    },
  )
})

describe('artboard resize (AC27, AC28)', () => {
  it('stay in place changes only the size and keeps coordinates (AC27)', () => {
    const l = line([2, 2], [22, 22])
    l.defaultCornerRadius = 6
    l.subpaths[0].nodes[0].cornerRadius = 3
    const { store } = setup([l])
    store.dispatch(resizeArtboard(32))
    const doc = store.getState().doc
    expect(doc.boards[0].size).toBe(32)
    expect(doc.boards[0].shapes[0]).toEqual(l)
    expect(anchors(doc.boards[0].shapes[0])).toEqual([
      { x: 2, y: 2 },
      { x: 22, y: 22 },
    ])
    expect(store.getState().history.past).toHaveLength(1)
  })

  it('scale multiplies coordinates, keeps stroke widths, and one undo restores the original (AC28)', () => {
    const l = line([2, 2], [22, 22])
    l.style = { strokeWidth: 3 }
    l.defaultCornerRadius = 6
    l.subpaths[0].nodes[0].cornerRadius = 3
    const { store } = setup([l])
    store.dispatch(setArtboardScaleOnResize(true))
    const doc0 = store.getState().doc
    expect(doc0.boards[0].size).toBe(24)
    store.dispatch(resizeArtboard(32))
    const doc = store.getState().doc
    expect(doc.boards[0].size).toBe(32)
    const [out] = doc.boards[0].shapes
    expect(out.defaultCornerRadius).toBe(8)
    expect(out.subpaths[0].nodes[0].cornerRadius).toBe(4)
    const [a, b] = anchors(out)
    expect(a.x).toBeCloseTo(2.6667, 3)
    expect(a.y).toBeCloseTo(2.6667, 3)
    expect(b.x).toBeCloseTo(29.3333, 3)
    expect(b.y).toBeCloseTo(29.3333, 3)
    expect(out.style).toEqual({ strokeWidth: 3 })
    expect(doc.boards[0].strokeWidth).toBe(1.5)
    store.undo()
    expect(store.getState().doc).toEqual(doc0)
    expect(store.canUndo()).toBe(true)
  })
})

describe('artboard settings', () => {
  it('a no-op value creates no history entry', () => {
    const { store } = setup([])
    store.dispatch(setArtboardStrokeWidth(1.5))
    store.dispatch(setArtboardLinecap('round'))
    expect(store.getState().history.past).toHaveLength(0)
    store.dispatch(setArtboardLinecap('butt'))
    expect(store.getState().doc.boards[0].linecap).toBe('butt')
    expect(store.getState().history.past).toHaveLength(1)
  })
})

it('keeps stroke defaults, resize behavior, history and exports independent across artboards', () => {
  const store = createEditorStore(artboardWorkspace)
  const [first, second] = artboardWorkspace.boards
  store.dispatch(setArtboardStrokeWidth(3))
  store.dispatch(setArtboardLinecap('square'))
  store.dispatch(setArtboardLinejoin('bevel'))
  store.dispatch(setArtboardScaleOnResize(true))
  expect(store.getState().doc.boards[1]).toBe(second)
  store.undo()
  expect(store.getState().doc.boards[0].scaleOnResize).toBe(false)
  store.redo()
  expect(store.getState().doc.boards[0].scaleOnResize).toBe(true)
  store.activateBoard(second.id)
  store.dispatch(setArtboardStrokeWidth(5))
  store.dispatch(setArtboardLinecap('butt'))
  store.dispatch(setArtboardLinejoin('miter'))
  store.dispatch(resizeArtboard(64))
  store.activateBoard(first.id)
  store.dispatch(resizeArtboard(48))
  const [scaled, kept] = store.getState().doc.boards
  expect(anchors(scaled.shapes[0])[0]).toEqual({ x: 6, y: 16 })
  expect(kept.shapes).toBe(second.shapes)
  expect(serializeSvg(scaled)).toContain(
    'stroke-width="3" stroke-linecap="square" stroke-linejoin="bevel"',
  )
  expect(serializeSvg(kept)).toContain(
    'stroke-width="5" stroke-linecap="butt" stroke-linejoin="miter"',
  )
  store.dispatch(duplicateArtboard(store.getState().doc, scaled.id))
  const copy = store.getState().doc.boards[2]
  expect(copy.scaleOnResize).toBe(true)
  expect(serializeSvg(copy)).toBe(serializeSvg(scaled))
  store.dispatch(addArtboard(store.getState().doc, copy.id))
  expect(store.getState().doc.boards[3]).toMatchObject({
    size: 24,
    scaleOnResize: false,
    strokeWidth: 1.5,
    linecap: 'round',
    linejoin: 'round',
  })
})

it('pastes explicit stroke overrides while inheriting unset fields from the destination', () => {
  const [first, second] = artboardWorkspace.boards
  const source = {
    ...first,
    strokeWidth: 3,
    shapes: [
      { ...first.shapes[0], style: {} },
      { ...first.shapes[1], style: { strokeWidth: 7 } },
    ],
  }
  const destination = { ...second, strokeWidth: 5 }
  const store = createEditorStore({ ...artboardWorkspace, boards: [source, destination] })
  store.setSelection({ shapeIds: source.shapes.map(({ id }) => id), nodes: [] })
  store.clipboard('copy')
  store.activateBoard(destination.id)
  store.clipboard('paste')
  const board = store.getState().doc.boards[1]
  const pasted = board.shapes.slice(destination.shapes.length)
  expect(pasted.map(({ style }) => style)).toEqual([{}, { strokeWidth: 7 }])
  expect(pasted.map(({ style }) => style.strokeWidth ?? board.strokeWidth)).toEqual([5, 7])
})

describe('style overrides (AC30)', () => {
  it('mixed becomes same after setting, and reset removes the linecap key', () => {
    const a = rect(0, 0, 4, 4)
    const b = rect(10, 10, 4, 4)
    a.style = { linecap: 'square' }
    b.style = { linecap: 'round' }
    const { store, select } = setup([a, b])
    select(a.id, b.id)
    expect(
      selectionField(
        contentOfFirstBoard(store.getState().doc),
        store.getState().selection,
        'linecap',
      ),
    ).toEqual({
      kind: 'mixed',
    })

    store.dispatch(setLinecapOverride(store.getState().selection, 'butt'))
    const doc = store.getState().doc
    expect(selectionField(contentOfFirstBoard(doc), store.getState().selection, 'linecap')).toEqual(
      {
        kind: 'same',
        value: 'butt',
        overridden: true,
      },
    )

    select(a.id)
    store.dispatch(resetLinecap(store.getState().selection))
    const after = store.getState().doc.boards[0].shapes[0]
    expect('linecap' in after.style).toBe(false)
    expect(after.style).toEqual({})
  })

  it('an unset field falls back to the artboard default and reports no override', () => {
    const a = rect(0, 0, 4, 4)
    const { store, select } = setup([a])
    select(a.id)
    const sel = store.getState().selection
    const doc = store.getState().doc
    expect(selectionField(contentOfFirstBoard(doc), sel, 'strokeWidth')).toEqual({
      kind: 'same',
      value: 1.5,
      overridden: false,
    })
    store.dispatch(setStrokeWidthOverride(sel, 2))
    expect(selectionField(contentOfFirstBoard(store.getState().doc), sel, 'strokeWidth')).toEqual({
      kind: 'same',
      value: 2,
      overridden: true,
    })
  })
})

describe('setSelectionBounds', () => {
  it('moves and scales a rect to the target bounds without touching stroke widths', () => {
    const r = rect(2, 2, 4, 6)
    r.style = { strokeWidth: 2 }
    const { store, select } = setup([r])
    select(r.id)
    const sel = store.getState().selection
    store.dispatch(setSelectionBounds(sel, 10, 5, 8, 12))
    const doc = store.getState().doc
    expect(selectionRect(contentOfFirstBoard(doc), sel)).toEqual({ x: 10, y: 5, w: 8, h: 12 })
    expect(doc.boards[0].shapes[0].style).toEqual({ strokeWidth: 2 })
    expect(store.getState().history.past).toHaveLength(1)
  })

  it('a zero-height line keeps h = 0 and ignores the requested height', () => {
    const l = line([0, 4], [10, 4])
    const { store, select } = setup([l])
    select(l.id)
    const sel = store.getState().selection
    store.dispatch(setSelectionBounds(sel, 1, 2, 20, 9))
    const b = selectionBounds(store.getState().doc.boards[0].shapes)!
    expect(b).toEqual({ x: 1, y: 2, w: 20, h: 0 })
  })

  it('setting the current bounds is a no-op', () => {
    const r = rect(2, 2, 4, 6)
    const { store, select } = setup([r])
    select(r.id)
    const sel = store.getState().selection
    store.dispatch(setSelectionBounds(sel, 2, 2, 4, 6))
    expect(store.getState().history.past).toHaveLength(0)
  })
})

it.each(['keep', 'scale'] as const)('resizes only the active board in %s mode', (mode) => {
  const [other, source] = artboardWorkspace.boards
  const store = createEditorStore(artboardWorkspace)
  store.activateBoard(source.id)
  store.dispatch(setArtboardScaleOnResize(mode === 'scale'))
  const beforeResize = store.getState().doc
  store.dispatch(resizeArtboard(64))
  const doc = store.getState().doc
  const board = doc.boards[1]
  expect(doc.boards[0]).toBe(other)
  expect(board.id).toBe(source.id)
  expect(board.origin).toBe(source.origin)
  expect(board.size).toBe(64)
  expect(board.shapes.map((shape) => shape.id)).toEqual(source.shapes.map((shape) => shape.id))
  expect(board.shapes[0].style).toEqual(source.shapes[0].style)
  expect(board.strokeWidth).toBe(source.strokeWidth)
  const factor = mode === 'keep' ? 1 : 2
  expect(anchors(board.shapes[0])).toEqual(
    anchors(source.shapes[0]).map(({ x, y }) => ({ x: x * factor, y: y * factor })),
  )
  store.undo()
  expect(store.getState().doc).toBe(beforeResize)
})

it('rejects invalid size text and invalid direct resize commands without changing either board', () => {
  const store = createEditorStore(artboardWorkspace)
  store.activateBoard(artboardWorkspace.boards[1].id)
  for (const text of ['', 'no', '7', '257', '24.5', 'Infinity']) {
    expect(validateArtboardSize(text)).toEqual({ ok: false })
    store.dispatch(resizeArtboard(Number(text)))
  }
  expect(store.getState().doc).toBe(artboardWorkspace)
  expect(store.canUndo()).toBe(false)
})

it('sidebar bounds keep both radius requests while the fit clamps and recovers', () => {
  const r = rect(0, 0, 4, 4)
  r.defaultCornerRadius = 2
  r.subpaths[0].nodes[0].cornerRadius = 1
  const { store, select } = setup([r])
  select(r.id)
  const resize = (w: number, h: number) => {
    store.dispatch(setSelectionBounds(store.getState().selection, 0, 0, w, h))
    const [out] = store.getState().doc.boards[0].shapes
    const bounds = selectionBounds([out])!
    expect(bounds.w).toBeCloseTo(w)
    expect(bounds.h).toBeCloseTo(h)
    expect(out.defaultCornerRadius).toBe(2)
    expect(out.subpaths[0].nodes[0].cornerRadius).toBe(1)
    return evaluateRoundedSubpath(out.subpaths[0], out.defaultCornerRadius).corners.map(
      (c) => c.fittedRadius,
    )
  }
  expect(resize(8, 8)).toEqual([1, 2, 2, 2])
  const cramped = resize(1, 8)
  expect(cramped[0]).toBeLessThan(1)
  expect(cramped[1]).toBeLessThan(2)
  expect(resize(32, 8)).toEqual([1, 2, 2, 2])
})
