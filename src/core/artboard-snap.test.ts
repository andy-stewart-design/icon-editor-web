import { moveArtboard } from './commands/artboards'
import { createDefaultDoc } from './model'
import { createEditorStore } from './store'

import { expect, it } from 'vitest'
import { snapArtboard } from './artboard-snap'

const moving = { id: 'moving', size: 10, origin: { x: 5.1, y: -2.6 } }
const target = { id: 'target', size: 12, origin: { x: 15.2, y: 20.3 } }
const view = { x: -10, y: -10, w: 60, h: 60 }

it.each([
  [1, { x: 5, y: -3 }],
  [0.5, { x: 5, y: -2.5 }],
  [0.25, { x: 5, y: -2.5 }],
])(
  'snaps negative and fractional workspace coordinates to stride %s, excluding self',
  (stride, point) => {
    expect(snapArtboard(moving.origin, moving, [moving], view, 1, stride, true)).toEqual({
      point,
      guides: [],
    })
  },
)

it('matches an edge and grid-snaps the other axis, spanning both boards', () => {
  expect(snapArtboard(moving.origin, moving, [target], view, 16, 0.25, true)).toEqual({
    point: { x: target.origin.x - moving.size, y: -2.5 },
    guides: [{ axis: 'x', from: { x: 15.2, y: -2.5 }, to: { x: 15.2, y: 32.3 } }],
  })
})

it('matches centers and resolves the two axes against different boards', () => {
  const other = { ...target, id: 'other', origin: { x: -9, y: 7 } }
  const result = snapArtboard({ x: 16.3, y: 8.1 }, moving, [target, other], view, 16, 1, true)
  expect(result.point).toEqual({ x: 15.2 + 6 - 5, y: 8 })
  expect(result.guides).toHaveLength(2)
  expect(result.guides[0].from.x).toBe(15.2 + 6)
  expect(result.guides[1].from.y).toBe(13)
})

it('skips offscreen boards and applies a fixed screen-pixel tolerance', () => {
  const initial = { x: 4.8, y: -2.6 }
  expect(snapArtboard(initial, moving, [target], { ...view, h: 30 }, 8, 1, true).guides).toEqual([])
  expect(snapArtboard(initial, moving, [target], view, 16, 1, true).guides).toEqual([])
  expect(snapArtboard(initial, moving, [target], view, 8, 1, true).guides).toHaveLength(1)
})

it('returns the unsnapped position with no guides when disabled or suspended', () => {
  expect(snapArtboard(moving.origin, moving, [target], view, 16, 1, false)).toEqual({
    point: moving.origin,
    guides: [],
  })
})

it('records only the final snapped origin and skips canceled or net-zero moves', () => {
  const doc = createDefaultDoc()
  const store = createEditorStore(doc)
  const board = doc.boards[0]
  const update = (x: number) => {
    const result = snapArtboard({ x, y: 0 }, board, doc.boards, view, 16, 0.5, true)
    store.update(moveArtboard(result.point).recipe)
  }
  store.begin('Move artboard')
  update(2.2)
  store.cancel()
  expect(store.getState().doc).toBe(doc)
  store.begin('Move artboard')
  update(2.2)
  store.update(moveArtboard(board.origin).recipe)
  store.commit()
  expect(store.canUndo()).toBe(false)

  store.begin('Move artboard')
  update(2.2)
  update(3.4)
  store.commit()
  expect(store.getState().doc.boards[0].origin).toEqual({ x: 3.5, y: 0 })
  expect(store.getState().history.past).toHaveLength(1)
  store.undo()
  expect(store.getState().doc).toBe(doc)
})
