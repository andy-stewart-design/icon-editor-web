import { describe, expect, it } from 'vitest'
import { createEditorStore } from '../store'
import { pathData } from '../serialize'
import { workspaceWithShapes } from '../test-fixtures/artboard-workspace'
import type { PathShape, Style } from '../model'
import { combinePaths } from './combine'
import { translateNodes } from './nodes'

function path(id: string, x: number, closed = true): PathShape {
  return {
    id,
    type: 'path',
    style: {},
    subpaths: [
      {
        id: `${id}-subpath`,
        closed,
        nodes: [
          { x, y: 0 },
          { x: x + 4, y: 0 },
          { x: x + 4, y: 4 },
        ].map((p, i) => ({
          id: `${id}-${i}`,
          mode: 'corner',
          p,
        })),
      },
    ],
  }
}

const data = (shape: PathShape) => pathData(shape.subpaths, shape.defaultCornerRadius)

describe('Combine Paths', () => {
  it('retains contour and node IDs, geometry and style at the topmost selected position, with undo/redo', () => {
    const left = { ...path('left', 0), defaultCornerRadius: 1 }
    left.subpaths[0].nodes[0].cornerRadius = 0
    const middle = path('middle', 5)
    const upper = { ...path('upper', 10, false), defaultCornerRadius: 2 }
    upper.subpaths[0].nodes[0].hOut = { x: 11, y: 1 }
    upper.subpaths.push(path('extra', 15).subpaths[0])
    const sharp = path('sharp', 20)
    const above = path('above', 25)
    const picks = { shapeIds: ['upper', 'sharp', 'left'], nodes: [] }
    const doc = workspaceWithShapes([sharp, left, middle, upper, above])
    const board = doc.boards[0]
    upper.style = { strokeWidth: board.strokeWidth, linecap: board.linecap }
    const store = createEditorStore(doc)
    store.setSelection(picks)
    const command = combinePaths(board, picks)
    if (!command) throw new Error('expected a combine command')
    store.dispatch(command)

    const after = store.getState()
    const combined = after.doc.boards[0].shapes[1]
    expect(after.doc.boards[0].shapes).toEqual([middle, combined, above])
    expect(combined.id).toBe(upper.id)
    expect(combined.style).toEqual(upper.style)
    const originals = [sharp, left, upper]
    const ids = (shape: PathShape) =>
      shape.subpaths.map((sp) => [sp.id, ...sp.nodes.map((n) => n.id)])
    expect(ids(combined)).toEqual(originals.flatMap(ids))
    expect(combined.subpaths.map((sp) => sp.closed)).toEqual([true, true, false, true])
    expect(combined.subpaths[0].nodes.map((n) => n.cornerRadius)).toEqual([0, 0, 0])
    expect(combined.subpaths[1].nodes.map((n) => n.cornerRadius)).toEqual([0, 1, 1])
    expect(combined.subpaths.slice(2)).toEqual(upper.subpaths)
    expect(data(combined)).toBe(originals.map(data).join(''))
    expect(after.selection).toEqual({ shapeIds: ['upper'], nodes: [] })
    expect(after.history.past).toHaveLength(1)
    store.undo()
    expect(store.getState()).toMatchObject({ doc, selection: picks })
    store.redo()
    expect(store.getState()).toMatchObject({ doc: after.doc, selection: after.selection })
  })

  it.each<Style>([{ strokeWidth: 10 }, { linecap: 'square' }, { linejoin: 'bevel' }])(
    'rejects different effective stroke styles (%j)',
    (style) => {
      const board = workspaceWithShapes([path('a', 0), { ...path('b', 5), style }]).boards[0]
      expect(combinePaths(board, { shapeIds: ['a', 'b'], nodes: [] })).toBeUndefined()
    },
  )

  it('remaps repeated contour IDs in stacking order without taking a later original ID', () => {
    const a = path('a', 0)
    const b = path('b', 5, false)
    const c = path('c', 10)
    b.subpaths[0].id = c.subpaths[0].id = a.subpaths[0].id
    const later = path('later', 15).subpaths[0]
    later.id = 'a-subpath-2'
    c.subpaths.push(later)
    const doc = workspaceWithShapes([a, b, c])
    const selection = { shapeIds: ['c', 'a', 'b'], nodes: [] }
    const store = createEditorStore(doc)
    store.setSelection(selection)
    const command = combinePaths(doc.boards[0], selection)
    if (!command) throw new Error('expected a combine command')
    store.dispatch(command)

    const [combined] = store.getState().doc.boards[0].shapes
    expect(combined.subpaths).toEqual([
      a.subpaths[0],
      { ...b.subpaths[0], id: 'a-subpath-3' },
      { ...c.subpaths[0], id: 'a-subpath-4' },
      later,
    ])
    expect(data(combined)).toBe([a, b, c].map(data).join(''))
    store.undo()
    expect(store.getState()).toMatchObject({ doc, selection })
    store.redo()
    expect(store.getState().doc.boards[0].shapes).toEqual([combined])
  })

  it('requires at least two live paths', () => {
    const board = workspaceWithShapes([path('a', 0)]).boards[0]
    for (const shapeIds of [
      ['a', 'a'],
      ['a', 'missing'],
    ]) {
      expect(combinePaths(board, { shapeIds, nodes: [] })).toBeUndefined()
    }
  })
})

it('keeps same-ID junction groups from different shapes independent after combine', () => {
  const a = path('a', 0)
  const b = path('b', 0)
  for (const shape of [a, b]) {
    const arm = path(`${shape.id}-arm`, 0, false).subpaths[0]
    shape.subpaths.push(arm)
    for (const sp of shape.subpaths) sp.nodes[0].junctionId = 'junction'
  }
  const doc = workspaceWithShapes([a, b])
  const store = createEditorStore(doc)
  const sel = { shapeIds: ['a', 'b'], nodes: [] }
  const command = combinePaths(doc.boards[0], sel)
  if (!command) throw new Error('expected a combine command')
  store.dispatch(command)
  store.dispatch(
    translateNodes(
      {
        shapeIds: ['b'],
        nodes: [
          {
            shapeId: 'b',
            subpathId: a.subpaths[0].id,
            nodeId: a.subpaths[0].nodes[0].id,
          },
        ],
      },
      1,
      0,
    ),
  )
  const [combined] = store.getState().doc.boards[0].shapes
  expect(combined.subpaths.map((sp) => sp.nodes[0].p.x)).toEqual([1, 1, 0, 0])
})
