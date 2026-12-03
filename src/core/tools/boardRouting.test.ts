import { describe, expect, it } from 'vitest'
import { deleteArtboard, moveArtboard } from '../commands/artboards'
import type { Pt } from '../model'
import { createEditorStore, activeContent, activeViewport } from '../store'
import { artboardWorkspace } from '../test-fixtures/artboard-workspace'
import { docToScreen, screenToDoc } from '../viewport'
import { boardAt, paintedShapeAt, prepareToolPress } from './boardRouting'
import { createLineTool } from './lineTool'
import { createNodeTool } from './nodeTool'
import { createPenTool } from './penTool'
import { createSelectTool, shapesInRect } from './selectTool'
import { buildSnapFn } from './snapFn'
import type { Tool } from './types'

const [small, large] = artboardWorkspace.boards

function setup(doc = artboardWorkspace) {
  const store = createEditorStore(doc)
  store.setUi({ viewport: { zoom: 16, panX: 200, panY: 19 } })
  const screen = (world: Pt) => docToScreen(store.getState().ui.viewport, world)
  const event = (world: Pt) => {
    const state = store.getState()
    return {
      pt: screenToDoc(activeViewport(state), screen(world)),
      workspacePt: world,
      zoom: 16,
      shift: false,
      alt: false,
      suspendSnap: false,
      space: false,
      snap: buildSnapFn(state, 16, false),
    }
  }
  const down = (tool: Tool, world: Pt) => {
    prepareToolPress(store, screen(world), false, tool.hasActiveDrawing?.() ?? false)
    tool.pointerDown(event(world))
  }
  const click = (tool: Tool, world: Pt) => {
    down(tool, world)
    tool.pointerUp(event(world))
  }
  return { store, event, down, click }
}

const ownedIds = (state: ReturnType<ReturnType<typeof createEditorStore>['getState']>) =>
  activeContent(state).shapes.map(({ id }) => id)

describe('board routing', () => {
  it('explicitly selects the already-active board, then returns the same canvas press to artwork', () => {
    const { store, click } = setup()
    store.activateBoard(large.id)
    expect(store.getState().selectedBoardId).toBeNull()
    store.setUi({ mode: 'node' })
    const [shape] = large.shapes
    const [path] = shape.subpaths
    store.setSelection({
      shapeIds: [shape.id],
      nodes: [{ shapeId: shape.id, subpathId: path.id, nodeId: path.nodes[0].id }],
    })
    expect(store.selectBoard(large.id)).toBe(true)
    expect(store.getState()).toMatchObject({
      activeBoardId: large.id,
      selectedBoardId: large.id,
      selection: { shapeIds: [], nodes: [] },
    })
    expect(store.selectBoard('missing')).toBe(false)
    expect(store.getState().selectedBoardId).toBe(large.id)
    store.setUi({ mode: 'shape' })
    click(createSelectTool(store), { x: 7, y: 21.5 })
    expect(store.getState()).toMatchObject({
      activeBoardId: large.id,
      selectedBoardId: null,
      selection: { shapeIds: [shape.id] },
    })
    expect(store.canUndo()).toBe(false)
  })

  it('keeps board selection during a move, but does not restore it through history', () => {
    const { store } = setup()
    store.selectBoard(large.id)
    store.begin('Move artboard')
    expect(store.selectBoard(small.id)).toBe(false)
    store.update(moveArtboard({ x: 50, y: 60 }).recipe)
    store.commit()
    expect(store.getState().selectedBoardId).toBe(large.id)
    store.dispatch(deleteArtboard())
    expect(store.getState()).toMatchObject({ activeBoardId: small.id, selectedBoardId: null })
    store.undo()
    expect(store.getState()).toMatchObject({ activeBoardId: large.id, selectedBoardId: null })
    store.selectBoard(large.id)
    store.redo()
    expect(store.getState()).toMatchObject({ activeBoardId: small.id, selectedBoardId: null })
    store.selectBoard(small.id)
    store.replaceDocument(artboardWorkspace)
    expect(store.getState()).toMatchObject({ activeBoardId: small.id, selectedBoardId: null })
  })

  it('picks visible overflow ahead of interior and changes active board on empty clicks', () => {
    const { store, click } = setup()
    const tool = createSelectTool(store)
    click(tool, { x: 7, y: 21.5 }) // Large overflow on Small
    expect(store.getState().activeBoardId).toBe(large.id)
    expect(store.getState().selection.shapeIds).toEqual(['large-overflow'])
    click(tool, { x: 10, y: 11 })
    expect(store.getState().activeBoardId).toBe(small.id)
    expect(store.getState().selection.shapeIds).toEqual([])
  })

  it('does not pick clipped overflow outside a board but still picks inside its edge', () => {
    const doc = {
      ...artboardWorkspace,
      boards: [small, { ...large, clipToArtboard: true }],
    } satisfies typeof artboardWorkspace
    expect(paintedShapeAt(doc, { x: 7, y: 21.5 }, 16)).toBeUndefined()
    expect(paintedShapeAt(doc, { x: large.origin.x - 0.1, y: 21.5 }, 16)).toBeUndefined()
    expect(paintedShapeAt(doc, { x: large.origin.x + 0.1, y: 21.5 }, 16)?.shapeId).toBe(
      'large-overflow',
    )
    expect(shapesInRect(doc.boards[1], { x: -3, y: 14, w: 2, h: 2 })).toEqual([])
    expect(shapesInRect(doc.boards[1], { x: -3, y: 14, w: 4, h: 2 })).toEqual(['large-overflow'])
  })

  it('uses the last rendered board for overlapping interiors and strokes', () => {
    const doc = {
      ...artboardWorkspace,
      boards: [small, { ...large, origin: { ...small.origin, y: small.origin.y - 7 } }],
    } satisfies typeof artboardWorkspace
    const hit = { x: small.origin.x + 9, y: small.origin.y + 8 }
    expect(boardAt(doc, hit)?.id).toBe(large.id)
    expect(paintedShapeAt(doc, hit, 16)?.shapeId).toBe('large-overflow')
  })

  it('projects a translated node hit and edits only the owning board', () => {
    const { store, down, event, click } = setup()
    store.setUi({ mode: 'node' })
    const tool = createNodeTool(store)
    const end = { x: 4.25, y: 21.5 }
    click(tool, { x: 7, y: 21.5 })
    down(tool, end)
    tool.pointerUp(event({ x: 8.25, y: 23.5 }))
    const { doc } = store.getState()
    expect(doc.boards[0]).toBe(small)
    expect(doc.boards[1].shapes[0].subpaths[0].nodes[0].p).toEqual({ x: -8, y: 17 })
  })

  it('pins line ownership to the raw start interior or the active board and snaps locally', () => {
    const { store, down, event } = setup()
    store.setUi({ activeTool: 'line' })
    const tool = createLineTool(store)
    const start = { x: large.origin.x + 1.6, y: large.origin.y + 2.1 }
    const finish = { x: -5, y: 10 }
    down(tool, start)
    tool.pointerMove(event(finish))
    expect(store.getState().activeBoardId).toBe(large.id)
    expect(store.getState().doc).toBe(artboardWorkspace)
    expect(tool.overlay().find((p) => p.kind === 'draft')?.shape.subpaths[0].nodes[0].p).toEqual({
      x: 1.5,
      y: 2,
    })
    tool.pointerUp(event(finish))
    expect(ownedIds(store.getState())).toHaveLength(2)
    store.selectBoard(large.id)
    down(tool, { x: 14, y: 14 }) // gap, with Large active
    tool.pointerUp(event(finish))
    expect(ownedIds(store.getState())).toHaveLength(3)
    expect(store.getState().selectedBoardId).toBeNull()
    expect(store.getState().doc.boards[0]).toBe(small)
  })

  it('uses only active-board anchors and bounds for snap feedback', () => {
    const { store } = setup()
    const nearAnchor = { x: -11.9, y: 15.1 }
    const nearCenter = { x: 6.1, y: 30.2 }
    const snapSmall = buildSnapFn(store.getState(), 16, false)
    expect(snapSmall(nearAnchor).targets).toEqual({ x: { kind: 'grid' }, y: { kind: 'grid' } })
    expect(snapSmall(nearCenter).targets).toEqual({ x: { kind: 'grid' }, y: { kind: 'grid' } })

    store.activateBoard(large.id)
    const snapLarge = buildSnapFn(store.getState(), 16, false)
    const anchor = { kind: 'anchor', p: { x: -12, y: 15 } }
    expect(snapLarge(nearAnchor)).toEqual({
      point: anchor.p,
      targets: { x: anchor, y: anchor },
    })
    expect(snapLarge(nearCenter)).toEqual({
      point: { x: 6, y: 30 },
      targets: { x: { kind: 'line', source: 'center', axis: 'x', value: 6 }, y: { kind: 'grid' } },
    })
  })

  it('limits a marquee crossing both boards to the start board', () => {
    const { store, down, event } = setup()
    store.activateBoard(large.id)
    const tool = createSelectTool(store)
    down(tool, { x: -11, y: 10 })
    tool.pointerUp(event({ x: 46, y: 37 }))
    expect(store.getState().activeBoardId).toBe(small.id)
    expect(store.getState().selection.shapeIds).toEqual(['small-overflow', 'small-interior'])
  })

  it('keeps a provisional Pen contour on its starting board across clicks', () => {
    const { store, click } = setup()
    store.setUi({ activeTool: 'pen' })
    const tool = createPenTool(store)
    click(tool, { x: 20.25, y: 10.5 })
    expect(store.getState().doc).toBe(artboardWorkspace)
    click(tool, { x: -8, y: 13 })
    expect(store.getState().activeBoardId).toBe(large.id)
    expect(ownedIds(store.getState())).toHaveLength(2)
    expect(store.getState().doc.boards[0]).toBe(small)
    const nodes = activeContent(store.getState()).shapes[1].subpaths[0].nodes
    expect(nodes.map(({ p }) => p)).toEqual([
      { x: 4, y: 4 },
      { x: -24, y: 6.5 },
    ])
  })

  it.each([true, false])('routes Node Pen segment presses with clipping %s', (clipToArtboard) => {
    const { store, click } = setup({
      ...artboardWorkspace,
      boards: [small, { ...large, clipToArtboard }],
    })
    store.activateBoard(large.id)
    store.setSelection({ shapeIds: ['large-overflow'], nodes: [] })
    store.setUi({ activeTool: 'pen', mode: 'node' })
    click(createPenTool(store, { mode: 'node' }), { x: 7, y: 21.5 })
    expect(store.getState().activeBoardId).toBe(clipToArtboard ? small.id : large.id)
    expect(store.getState().doc.boards[1].shapes[0].subpaths[0].nodes).toHaveLength(
      clipToArtboard ? 2 : 3,
    )
  })

  it('resumes an overflowing endpoint overlay on its clipped owner', () => {
    const { store, click } = setup({
      ...artboardWorkspace,
      boards: [small, { ...large, clipToArtboard: true }],
    })
    store.activateBoard(large.id)
    store.setSelection({ shapeIds: ['large-overflow'], nodes: [] })
    store.setUi({ activeTool: 'pen', mode: 'node' })
    const tool = createPenTool(store, { mode: 'node' })
    click(tool, { x: 4.25, y: 21.5 }) // endpoint overlay inside Small
    click(tool, { x: 3.25, y: 27.5 })
    expect(store.getState().activeBoardId).toBe(large.id)
    expect(store.getState().doc.boards[0]).toBe(small)
    expect(activeContent(store.getState()).shapes[0].subpaths[0].nodes[0].p).toEqual({
      x: -13,
      y: 21,
    })
  })
})
