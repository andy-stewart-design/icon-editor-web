import { arcNearEdge, retainedPoint, roundedCornerShape } from '../test-fixtures/rounded-corner'
import { contentOfFirstBoard, workspaceWithShapes } from '../test-fixtures/artboard-workspace'
import { describe, expect, it } from 'vitest'
import { cutSelectedSegment, setNodePosition, translateNodes } from '../commands/nodes'
import { evalSegment, segmentsOf } from '../geometry/segments'
import { serializeBody } from '../serialize'
import { createDefaultDoc, parseIconDoc, type PathShape } from '../model'
import { createEditorStore, toolContext } from '../store'
import { createNodeTool, nodeOverlay } from './nodeTool'
import { createPenTool } from './penTool'
import type { SnapFn, Tool, ToolEvent } from './types'

// Identity snap: these tests exercise the pen state machine, not snapping.
const noSnap: SnapFn = (pt) => ({ point: pt, targets: { x: null, y: null } })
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

const penSegment = (tool: Tool) => tool.overlay().find((p) => p.kind === 'segmentHover')

function bind(store: ReturnType<typeof createEditorStore>, tool: Tool) {
  store.bindHistoryInput({
    before: (direction) => tool.beforeHistory?.(direction) ?? false,
    after: (applied, direction) => tool.afterHistory?.(applied, direction),
  })
}

function setup() {
  const store = createEditorStore(createDefaultDoc())
  const tool = createPenTool(store)
  bind(store, tool)
  return { store, tool }
}

describe('pen tool (AC18, AC19)', () => {
  it('distinguishes idle hover from a press, provisional point, and committed open drawing', () => {
    const { tool } = setup()
    const first = ev(4, 4)
    const second = ev(12, 4)
    tool.hover(first)
    expect(tool.hasActiveDrawing()).toBe(false)
    tool.pointerDown(first)
    expect(tool.hasActiveDrawing()).toBe(true)
    tool.keyDown('Enter')
    expect(tool.hasActiveDrawing()).toBe(false)
    tool.pointerUp(first)
    expect(tool.hasActiveDrawing()).toBe(false)
    tool.pointerDown(first)
    tool.pointerUp(first)
    expect(tool.hasActiveDrawing()).toBe(true)
    tool.pointerDown(second)
    tool.pointerUp(second)
    expect(tool.hasActiveDrawing()).toBe(true)
    tool.keyDown('Enter')
    expect(tool.hasActiveDrawing()).toBe(false)
  })

  it('aims the accent segment and one circular anchor at the snapped next point', () => {
    const { tool, store } = setup()
    const from = { x: 4, y: 4 }
    const to = { x: 12, y: 6 }
    click(tool, from.x, from.y)
    expect(penSegment(tool)).toBeUndefined()
    expect(tool.overlay()).toEqual([{ kind: 'anchor', p: from }])

    const aim = ev(11.8, 6.2, { snap: () => noSnap(to) })
    tool.hover(aim)
    expect(penSegment(tool)).toEqual({ kind: 'segmentHover', from, c1: from, c2: to, to })
    expect(tool.overlay().filter((p) => p.kind === 'anchor')).toEqual([
      { kind: 'anchor', p: from },
      { kind: 'anchor', p: to },
    ])
    expect(tool.overlay().some((p) => p.kind === 'draft')).toBe(false)

    tool.hover(
      ev(11.8, 6.2, {
        snap: () => ({ point: to, targets: { x: { kind: 'anchor', p: to }, y: null } }),
      }),
    )
    expect(tool.overlay()).toContainEqual({ kind: 'snapPoint', p: to })
    expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: to })

    tool.pointerDown(aim)
    tool.pointerMove(ev(15, 8))
    expect(penSegment(tool)).toMatchObject({ to, c2: { x: 9, y: 4 } })
    expect(tool.overlay().filter((p) => p.kind === 'anchor')).toEqual([
      { kind: 'anchor', p: from },
      { kind: 'anchor', p: to },
    ])
    expect(store.getState().history.past).toHaveLength(0)
    tool.keyDown('Escape')
    expect(tool.overlay()).toEqual([])
  })

  it('keeps artwork busy between presses without a transaction until finish or retirement', () => {
    const { store, tool } = setup()
    store.bindArtworkActivity(tool.hasActiveDrawing)
    const first = ev(4, 4)
    for (const finish of [() => tool.keyDown('Enter'), () => tool.deactivate()]) {
      tool.pointerDown(first)
      tool.pointerUp(first)
      expect(store.getState().tx).toBeNull()
      expect(store.isArtworkBusy()).toBe(true)
      tool.pointerCancel() // Canceling a press does not abandon the existing drawing.
      expect(store.isArtworkBusy()).toBe(true)
      finish()
      expect(store.isArtworkBusy()).toBe(false)
    }
  })

  it('click, click-drag, click, then the first node closes a corner/symmetric/corner path in three entries', () => {
    const { store, tool } = setup()
    tool.pointerDown(ev(4, 4))
    tool.pointerUp(ev(4, 4))
    tool.pointerDown(ev(12, 4))
    tool.pointerMove(ev(14, 4))
    tool.pointerMove(ev(16, 6))
    tool.pointerUp(ev(16, 6))
    tool.pointerDown(ev(12, 12))
    tool.pointerUp(ev(12, 12))
    expect(store.getState().doc.boards[0].shapes[0].subpaths[0].nodes).toHaveLength(3)
    expect(store.getState().history.past).toHaveLength(2)
    tool.pointerDown(ev(4.2, 4.1)) // within the close tolerance of the first node
    tool.pointerUp(ev(4.2, 4.1))

    const { doc, history, selection } = store.getState()
    expect(doc.boards[0].shapes).toHaveLength(1)
    const [shape] = doc.boards[0].shapes
    expect(shape.style).toEqual({})
    const [sp] = shape.subpaths
    expect(sp.closed).toBe(true)
    expect(sp.nodes.map((n) => n.mode)).toEqual(['corner', 'symmetric', 'corner'])
    const sym = sp.nodes[1]
    expect(sym.p).toEqual({ x: 12, y: 4 })
    expect(sym.hOut).toEqual({ x: 16, y: 6 })
    expect(sym.hIn).toEqual({ x: 8, y: 2 })
    expect(sp.nodes[0].hOut).toBeUndefined()
    expect(history.past).toHaveLength(3)
    expect(selection.shapeIds).toEqual([shape.id])
  })

  it('one node + Enter creates nothing and leaves history untouched', () => {
    const { store, tool } = setup()
    tool.pointerDown(ev(4, 4))
    tool.pointerUp(ev(4, 4))
    tool.keyDown('Enter')
    expect(store.getState().doc.boards[0].shapes).toHaveLength(0)
    expect(store.getState().history.past).toHaveLength(0)
  })

  it('a press on the first node with fewer than two nodes does not close', () => {
    const { store, tool } = setup()
    tool.pointerDown(ev(4, 4))
    tool.pointerUp(ev(4, 4))
    tool.pointerDown(ev(4, 4)) // on the first node, but only one node: no close, and no zero-length duplicate
    tool.pointerUp(ev(4, 4))
    tool.pointerDown(ev(12, 4))
    tool.pointerUp(ev(12, 4))
    tool.keyDown('Enter')
    const [shape] = store.getState().doc.boards[0].shapes
    expect(shape.subpaths[0].closed).toBe(false)
    expect(shape.subpaths[0].nodes).toHaveLength(2)
  })

  it('Escape finishes an open path with the nodes placed so far and drops a press in progress', () => {
    const { store, tool } = setup()
    tool.pointerDown(ev(0, 0))
    tool.pointerUp(ev(0, 0))
    tool.pointerDown(ev(8, 0))
    tool.pointerUp(ev(8, 0))
    tool.pointerDown(ev(8, 8))
    tool.pointerMove(ev(12, 8)) // dragging the third node when Escape arrives
    tool.keyDown('Escape')
    tool.pointerUp(ev(12, 8))
    const { doc, history } = store.getState()
    expect(doc.boards[0].shapes).toHaveLength(1)
    expect(doc.boards[0].shapes[0].subpaths[0].closed).toBe(false)
    expect(doc.boards[0].shapes[0].subpaths[0].nodes).toHaveLength(2)
    expect(history.past).toHaveLength(1)
  })

  it('deactivate preserves the released pair without adding history', () => {
    const { store, tool } = setup()
    tool.pointerDown(ev(0, 0))
    tool.pointerUp(ev(0, 0))
    tool.pointerDown(ev(8, 0))
    tool.pointerUp(ev(8, 0))
    tool.deactivate?.()
    tool.deactivate?.()
    expect(store.getState().doc.boards[0].shapes).toHaveLength(1)
    expect(store.getState().history.past).toHaveLength(1)
  })
})

const curve = 'M2 2C4 5 10 5 12 2'
const unrelated = 'M22 2L22 8'
const closed = 'M2 14L12 14Z'
const click = (tool: Tool, x: number, y: number, options?: Partial<ToolEvent>) => {
  const event = ev(x, y, options)
  tool.pointerDown(event)
  tool.pointerUp(event)
}

function seeded(mode: 'node' | 'shape' = 'node', duplicateContourIds = false) {
  const a: PathShape = {
    id: 'a',
    type: 'path',
    style: { strokeWidth: 2 },
    subpaths: [
      {
        id: 'curve',
        closed: false,
        nodes: [
          { id: 'head', p: { x: 2, y: 2 }, hOut: { x: 4, y: 5 }, mode: 'symmetric' },
          { id: 'tail', p: { x: 12, y: 2 }, hIn: { x: 10, y: 5 }, mode: 'symmetric' },
        ],
      },
      {
        id: 'unrelated',
        closed: false,
        nodes: [
          { id: 'otherHead', p: { x: 22, y: 2 }, mode: 'corner' },
          { id: 'otherTail', p: { x: 22, y: 8 }, mode: 'corner' },
        ],
      },
      {
        id: duplicateContourIds ? 'curve' : 'closed',
        closed: true,
        nodes: [
          { id: 'closedHead', p: { x: 2, y: 14 }, mode: 'corner' },
          { id: 'closedTail', p: { x: 12, y: 14 }, mode: 'corner' },
        ],
      },
    ],
  }
  const b: PathShape = {
    id: 'b',
    type: 'path',
    style: {},
    subpaths: [
      {
        id: 'b-path',
        closed: false,
        nodes: [
          { id: 'b0', p: { x: 2, y: 2 }, mode: 'corner' },
          { id: 'b1', p: { x: 8, y: 8 }, mode: 'corner' },
        ],
      },
    ],
  }
  const doc = workspaceWithShapes([a, b])
  const store = createEditorStore(doc)
  const select = (...shapeIds: string[]) => store.setSelection({ shapeIds, nodes: [] })
  select(a.id)
  store.setUi({ mode, activeTool: 'pen' })
  const tool = mode === 'shape' ? createPenTool(store) : createPenTool(store, { mode })
  bind(store, tool)
  return { store, tool, doc, a, b, select }
}

describe('Pen drawing contexts', () => {
  it('the default Shape factory creates a selected shape even directly over an existing endpoint', () => {
    const { store, tool, a, b } = seeded('shape')
    tool.hover?.(ev(2, 2))
    expect(tool.overlay()).toEqual([])
    click(tool, 2, 2)
    click(tool, 5, 9)
    tool.keyDown('Enter')
    const { doc, selection, history } = store.getState()
    expect(doc.boards[0].shapes).toHaveLength(3)
    expect(doc.boards[0].shapes[0]).toBe(a)
    expect(doc.boards[0].shapes[1]).toBe(b)
    expect(selection.shapeIds).toEqual([doc.boards[0].shapes[2].id])
    expect(history.past).toHaveLength(1)
    expect(serializeBody(contentOfFirstBoard(doc))).toContain('<path d="M2 2L5 9"/>')
  })

  it('reuses an existing Node Pen marker at the end of the aiming segment', () => {
    const { tool } = seeded()
    click(tool, 12, 2)
    const to = { x: 22, y: 8 }
    tool.hover(ev(to.x, to.y))
    expect(penSegment(tool)).toMatchObject({ from: { x: 12, y: 2 }, to })
    expect(
      tool.overlay().filter((p) => p.kind === 'anchor' && p.p.x === to.x && p.p.y === to.y),
    ).toEqual([{ kind: 'anchor', p: to }])
  })

  it.each(['head', 'tail'] as const)(
    'extends the curved %s and preserves the original segment',
    (end) => {
      const { store, tool, a, b, doc } = seeded()
      const head = end === 'head'
      const x = head ? 2 : 12
      const start = ev(x + 0.15, 2, { snap: () => noSnap({ x: 22, y: 8 }) })
      tool.hover?.(start)
      expect(tool.overlay()).toContainEqual({ kind: 'penResume', p: { x, y: 2 } })
      tool.pointerDown(start)
      tool.pointerUp(start) // a plain resume click leaves geometry unchanged
      tool.pointerDown(ev(7, 8))
      tool.pointerMove(ev(8, 10))
      expect(penSegment(tool)).toMatchObject({ from: { x, y: 2 }, to: { x: 7, y: 8 } })
      tool.pointerUp(ev(8, 10))
      tool.keyDown('Enter')
      const after = store.getState().doc
      const [edited, other] = after.boards[0].shapes
      expect(edited.id).toBe(a.id)
      expect(edited.style).toBe(a.style)
      expect(edited.subpaths[1]).toBe(a.subpaths[1])
      expect(edited.subpaths[2]).toBe(a.subpaths[2])
      expect(other).toBe(b)
      const index = head ? 1 : 0
      expect(segmentsOf(edited.subpaths[0])[index]).toEqual({
        ...segmentsOf(a.subpaths[0])[0],
        index,
      })
      const expected = head ? 'M7 8C6 6 2 2 2 2C4 5 10 5 12 2' : `${curve}C12 2 6 6 7 8`
      expect(serializeBody(contentOfFirstBoard(after))).toContain(
        `<path d="${expected}${unrelated}${closed}" stroke-width="2"/>`,
      )
      expect(store.getState().history.past).toHaveLength(1)
      store.undo()
      expect(store.getState().doc).toBe(doc)
      store.redo()
      expect(store.getState().doc).toBe(after)
    },
  )

  it.each(['head', 'tail'] as const)(
    'keeps the original %s curve unchanged when Node Select moves the saved continuation handle',
    (end) => {
      const { store, tool, a } = seeded()
      const head = end === 'head'
      const x = head ? 2 : 12
      const side = head ? 'hIn' : 'hOut'
      const endpoint = a.subpaths[0].nodes[head ? 0 : 1]
      expect(endpoint.mode).toBe('symmetric')
      const contour = () => store.getState().doc.boards[0].shapes[0].subpaths[0]
      const node = () => contour().nodes.find((n) => n.id === endpoint.id)

      tool.pointerDown(ev(x, 2))
      tool.pointerMove(ev(x, 6))
      tool.pointerUp(ev(x, 6))
      const saved = { ...endpoint, mode: 'corner', [side]: { x, y: 6 } }
      expect(node()).toEqual(saved)
      click(tool, 7, 9)
      tool.keyDown('Enter')
      tool.deactivate?.()
      store.setUi({ activeTool: 'select' })
      expect(toolContext(store.getState().ui)).toBe('node-select')
      const select = createNodeTool(store)
      click(select, x, 2)
      const overlay = () =>
        nodeOverlay(contentOfFirstBoard(store.getState().doc), store.getState().selection)
      expect(overlay()).toContainEqual({ kind: 'handle', from: endpoint.p, to: { x, y: 6 } })

      const originalCurve = () => {
        const { from, c1, c2, to } = segmentsOf(contour())[head ? 1 : 0]
        return [from.p, c1, c2, to.p]
      }
      const priorCurve = originalCurve()
      // Releasing the snap modifier before pointer-up puts a small drag back on the grid.
      select.pointerDown(ev(x, 6))
      select.pointerMove(ev(x + 0.15, 6.15, { suspendSnap: true }))
      expect(node()).toEqual({ ...saved, [side]: { x: x + 0.15, y: 6.15 } })
      select.pointerUp(ev(x + 0.15, 6.15))
      expect(node()).toEqual(saved)

      const target = { x: x + 1.2, y: 7.3 }
      const move = ev(target.x, target.y, { suspendSnap: true })
      select.pointerDown(ev(x, 6))
      select.pointerMove(move)
      select.pointerUp(move)
      expect(node()).toEqual({ ...saved, [side]: target })
      expect(originalCurve()).toEqual(priorCurve)
      expect(overlay()).toContainEqual({ kind: 'handle', from: endpoint.p, to: target })
    },
  )

  it('appends a snapped contour with a curve to the pinned shape after selection changes', () => {
    const { store, tool, a, b, doc, select } = seeded()
    const snap: SnapFn = ({ x, y }) => noSnap({ x: Math.round(x), y: Math.round(y) })
    click(tool, 4.2, 8.1, { snap })
    select('b')
    tool.pointerDown(ev(9.2, 8.1, { snap }))
    tool.pointerUp(ev(11.1, 10.2, { snap }))
    tool.deactivate?.()
    tool.deactivate?.()
    const after = store.getState()
    expect(after.doc.boards[0].shapes).toHaveLength(2)
    expect(after.doc.boards[0].shapes[0].subpaths.slice(0, 3)).toEqual(a.subpaths)
    expect(after.doc.boards[0].shapes[1]).toBe(b)
    expect(after.selection.shapeIds).toEqual(['a'])
    expect(serializeBody(contentOfFirstBoard(after.doc))).toBe(
      `<path d="${curve}${unrelated}${closed}M4 8C4 8 7 6 9 8" stroke-width="2"/><path d="M2 2L8 8"/>`,
    )
    expect(after.history.past).toHaveLength(1)
    store.undo()
    expect(store.getState().doc).toBe(doc)
    expect(store.getState().selection.shapeIds).toEqual(['b'])
    store.redo()
    expect(store.getState().doc).toBe(after.doc)
    expect(store.getState().selection.shapeIds).toEqual(['a'])
  })

  it('clears idle endpoint feedback for ineligible selection and refreshes after selection and geometry edits', () => {
    const { store, tool, doc, select } = seeded()
    tool.hover?.(ev(2, 2))
    expect(tool.overlay().filter((p) => p.kind === 'penEndpoint')).toHaveLength(3)
    for (const ids of [[], ['a', 'b']]) {
      select(...ids)
      tool.refreshHover?.()
      expect(tool.overlay()).toEqual([])
      click(tool, 2, 2)
      click(tool, 18, 8)
      tool.keyDown('Enter')
      expect(store.getState().doc).toBe(doc)
      expect(store.canUndo()).toBe(false)
      tool.hover?.(ev(2, 2))
    }
    select('b')
    tool.refreshHover?.()
    expect(tool.overlay().filter((p) => p.kind === 'penEndpoint')).toHaveLength(1)
    expect(tool.overlay()).toContainEqual({ kind: 'penResume', p: { x: 2, y: 2 } })
    store.updateDoc('Move endpoint', (d) => {
      d.shapes[1].subpaths[0].nodes[0].p.x = 3
    })
    tool.refreshHover?.()
    expect(tool.overlay().some((p) => p.kind === 'penResume')).toBe(false)
  })

  it('shows the pinned shape during drawing and returns to the selection on finish', () => {
    const { tool, select } = seeded()
    click(tool, 12, 2)
    select('b')
    tool.refreshHover?.()
    const marks = tool.overlay().filter((p) => p.kind === 'anchor')
    expect(marks).toHaveLength(6)
    expect(marks).toContainEqual({ kind: 'anchor', p: { x: 2, y: 14 } })
    expect(marks.filter((p) => p.p.x === 12 && p.p.y === 2)).toHaveLength(1)
    tool.keyDown('Enter')
    expect(tool.overlay()).toEqual([
      { kind: 'penEndpoint', p: { x: 2, y: 2 } },
      { kind: 'penEndpoint', p: { x: 8, y: 8 } },
    ])
  })

  it('uses the same stable overlap winner for hover and press, without joining another contour', () => {
    const { store, tool } = seeded()
    store.updateDoc('Overlap endpoints', (d) => {
      d.shapes[0].subpaths[1].nodes[0].p = { x: 12, y: 2 }
    })
    const original = store.getState().doc.boards[0].shapes[0].subpaths[1]
    tool.hover?.(ev(12, 2))
    expect(tool.overlay()).toContainEqual({ kind: 'penResume', p: { x: 12, y: 2 } })
    click(tool, 12, 2)
    click(tool, 22, 8)
    tool.keyDown('Enter')
    const [shape] = store.getState().doc.boards[0].shapes
    expect(shape.subpaths).toHaveLength(3)
    expect(shape.subpaths[0].nodes).toHaveLength(3)
    expect(shape.subpaths[1]).toBe(original)
  })

  it('links branches at open interior and closed anchors without changing the source geometry', () => {
    const { store, tool } = seeded()
    store.updateDoc('Seed interior', (d) => {
      d.shapes[0].subpaths[0].nodes.splice(1, 0, {
        id: 'interior',
        p: { x: 7, y: 2 },
        mode: 'corner',
      })
    })
    expect(tool.overlay()).toEqual([
      { kind: 'penEndpoint', p: { x: 2, y: 2 } },
      { kind: 'penEndpoint', p: { x: 12, y: 2 } },
      { kind: 'penEndpoint', p: { x: 22, y: 2 } },
      { kind: 'penEndpoint', p: { x: 22, y: 8 } },
      { kind: 'anchor', p: { x: 7, y: 2 } },
      { kind: 'anchor', p: { x: 2, y: 14 } },
      { kind: 'anchor', p: { x: 12, y: 14 } },
    ])
    for (const [x, y, index] of [
      [7, 2, 0],
      [2, 14, 2],
    ]) {
      store.setUi({ activeTool: 'pen' })
      const { doc } = store.getState()
      const original = doc.boards[0].shapes[0].subpaths[index]
      const junction = original.nodes.find((n) => n.p.x === x && n.p.y === y)!
      tool.hover?.(ev(x, y))
      expect(tool.overlay()).toContainEqual({ kind: 'nodeHover', p: junction.p })
      click(tool, x, y, { snap: () => noSnap({ x: 18, y: 8 }) })
      expect(tool.hasActiveDrawing()).toBe(true)
      expect(store.getState().doc).toBe(doc)
      const end = { x, y: y + 4 }
      tool.hover?.(ev(end.x, end.y))
      expect(penSegment(tool)).toMatchObject({ from: junction.p, to: end })
      click(tool, end.x, end.y)
      tool.pointerDown(ev(20, 20))
      tool.keyDown('Escape')
      tool.pointerUp(ev(20, 20))
      expect(tool.hasActiveDrawing()).toBe(false)
      const after = store.getState().doc.boards[0].shapes
      expect(after).toHaveLength(2)
      const source = after[0].subpaths[index]
      const branch = after[0].subpaths.at(-1)!
      expect(branch.nodes.map((n) => n.p)).toEqual([junction.p, end])
      expect(branch.nodes[0].id).not.toBe(junction.id)
      const junctionId = branch.nodes[0].junctionId
      expect(junctionId).toEqual(expect.any(String))
      expect(source.nodes).toEqual(
        original.nodes.map((node) => (node === junction ? { ...node, junctionId } : node)),
      )
      store.setUi({ activeTool: 'select' })
      const nodeTool = createNodeTool(store)
      nodeTool.pointerDown(ev(x, y))
      nodeTool.pointerUp(ev(x + 1, y + 1, { suspendSnap: true }))
      const moved = store.getState().doc.boards[0].shapes[0].subpaths
      expect(moved[index].nodes.find((node) => node.id === junction.id)?.p).toEqual({
        x: x + 1,
        y: y + 1,
      })
      expect(moved.at(-1)?.nodes.map((node) => node.p)).toEqual([{ x: x + 1, y: y + 1 }, end])
    }
  })

  it('still allows a disconnected contour over an unselected shape', () => {
    const { store, tool } = seeded()
    click(tool, 8, 8)
    click(tool, 22, 8)
    click(tool, 8, 8)
    expect(serializeBody(contentOfFirstBoard(store.getState().doc))).toContain('M8 8L22 8Z')
  })

  it('inserts on open curves and closed segments, matching the raw projected hover point', () => {
    const { store, tool, doc } = seeded()
    for (const [index, y, projectedY] of [
      [0, 4.5, 4.25],
      [2, 14.5, 14],
    ]) {
      const e = ev(7, y, { snap: () => noSnap({ x: 18, y: 8 }) })
      tool.hover?.(e)
      expect(tool.overlay()).toContainEqual({ kind: 'nodeHover', p: { x: 7, y: projectedY } })
      tool.pointerDown(e)
      expect(store.getState().history.past).toHaveLength(index === 0 ? 0 : 1)
      tool.pointerUp(e)
      const { doc: after, history, selection, ui } = store.getState()
      const sp = after.boards[0].shapes[0].subpaths[index]
      expect(sp.nodes).toHaveLength(3)
      expect(sp.nodes[1].p).toEqual({ x: 7, y: projectedY })
      expect(sp.nodes[1].mode).toBe(index === 0 ? 'smooth' : 'corner')
      const marker = { kind: 'anchor', p: sp.nodes[1].p }
      expect(
        tool.overlay().filter((p) => p.kind === 'anchor' && p.p.x === 7 && p.p.y === projectedY),
      ).toEqual([marker])
      expect(tool.hasActiveDrawing()).toBe(true)
      expect(penSegment(tool)).toMatchObject({ from: sp.nodes[1].p, to: { x: 18, y: 8 } })
      if (index === 0) {
        const [source] = segmentsOf(doc.boards[0].shapes[0].subpaths[0])
        for (const [i, half] of segmentsOf(sp).entries()) {
          const expected = evalSegment(source, (i + 0.3) / 2)
          expect(evalSegment(half, 0.3)).toEqual({
            x: expect.closeTo(expected.x),
            y: expect.closeTo(expected.y),
          })
        }
      }
      tool.hover?.(ev(22, 22))
      expect(tool.overlay()).toContainEqual(marker)
      expect(selection.nodes[0].nodeId).toBe(sp.nodes[1].id)
      expect(toolContext(ui)).toBe('node-pen')
      expect(history.past.at(-1)?.label).toBe('Insert node')
      tool.keyDown('Escape')
      expect(tool.hasActiveDrawing()).toBe(false)
      expect(store.getState().doc).toBe(after)
    }
    expect(store.getState().history.past).toHaveLength(2)
    store.undo()
    expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: { x: 7, y: 14 } })
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 7, y: 4.25 } })
    store.undo()
    expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: { x: 7, y: 4.25 } })
    expect(store.getState().doc).toBe(doc)
  })

  it('blocks segment insertion when the hit contour ID also addresses an earlier contour', () => {
    const { store, tool, doc } = seeded('node', true)
    const event = ev(7, 14)
    tool.hover?.(event)
    expect(tool.overlay()).not.toContainEqual({ kind: 'nodeHover', p: event.pt })
    tool.pointerDown(event)
    tool.pointerUp(event)
    expect(store.getState().doc).toBe(doc)
    expect(store.getState().history.past).toHaveLength(0)
    expect(tool.hasActiveDrawing()).toBe(false)
  })

  it('draws from an inserted junction and keeps insertion and the first branch segment separately undoable', () => {
    const { store, tool, doc } = seeded()
    click(tool, 7, 4.25)
    const inserted = store.getState().doc
    const junction = inserted.boards[0].shapes[0].subpaths[0].nodes[1]
    click(tool, 7, 9)
    const drawn = store.getState().doc
    const branch = drawn.boards[0].shapes[0].subpaths.at(-1)!
    expect(branch.nodes.map((n) => n.p)).toEqual([junction.p, { x: 7, y: 9 }])
    expect(branch.nodes[0]).toMatchObject({ mode: 'corner' })
    expect(branch.nodes[0].hOut).toBeUndefined()
    expect(branch.nodes[0].id).not.toBe(junction.id)
    tool.keyDown('Escape')
    store.undo()
    expect(store.getState().doc).toBe(inserted)
    store.undo()
    expect(store.getState().doc).toBe(doc)
    store.redo()
    expect(store.getState().doc).toBe(inserted)
    store.redo()
    expect(store.getState().doc).toBe(drawn)
  })

  it('moves a split junction and every attached arm live, but not unrelated coincident nodes', () => {
    const { store, tool } = seeded()
    click(tool, 7, 4.25)
    click(tool, 7, 9)
    tool.keyDown('Escape')
    // Resume at the open branch head as before. It becomes an interior node,
    // so Pen can then start another branch from the original junction.
    click(tool, 7, 4.25)
    click(tool, 7, 1)
    tool.keyDown('Escape')
    click(tool, 7, 4.25)
    click(tool, 10, 9)
    tool.keyDown('Escape')
    store.updateDoc('Add unrelated coincident anchor', (d) => {
      d.shapes[0].subpaths.push({
        id: 'independent',
        closed: false,
        nodes: [
          { id: 'coincident', p: { x: 7, y: 4.25 }, mode: 'corner' },
          { id: 'far', p: { x: 18, y: 12 }, mode: 'corner' },
        ],
      })
    })
    const { doc, selection } = store.getState()
    const persisted = parseIconDoc(JSON.parse(JSON.stringify(doc)))
    if (persisted.kind !== 'ok') throw new Error(persisted.kind)
    const reloaded = createEditorStore(persisted.doc)
    reloaded.setSelection(selection)
    reloaded.setUi({ mode: 'node', activeTool: 'select' })
    const read = () => reloaded.getState().doc.boards[0].shapes[0].subpaths
    const initial = read()
    const nodeTool = createNodeTool(reloaded)
    nodeTool.pointerDown(ev(7, 4.25))
    const to = ev(7.3, 5.25, { suspendSnap: true })
    nodeTool.pointerMove(to)
    const live = read()
    for (const index of [0, 3, 4]) {
      const movedIndex = index === 4 ? 0 : 1
      expect(live[index].nodes[movedIndex].p).toEqual(to.pt)
      for (const [i, node] of initial[index].nodes.entries()) {
        if (i !== movedIndex) expect(live[index].nodes[i]).toEqual(node)
      }
    }
    expect(live[0].nodes[1].hOut).toEqual({ x: 9.3, y: 5.25 })
    expect(live[3].nodes[1].hOut).toBeUndefined()
    expect(live[5]).toBe(initial[5])
    nodeTool.pointerUp(to)
    expect(read()).toEqual(live)
    reloaded.undo()
    expect(read()).toBe(initial)
    reloaded.redo()
    expect(read()).toEqual(live)

    // Marquee selects all aliases; nudge each once. Inspector can also edit via one alias.
    nodeTool.pointerDown(ev(4, 7))
    nodeTool.pointerUp(ev(7.8, 4.8))
    const picked = reloaded.getState().selection
    expect(picked.nodes).toHaveLength(3)
    reloaded.dispatch(translateNodes(picked, 1, 2))
    const linked = () => [read()[0].nodes[1], read()[3].nodes[1], read()[4].nodes[0]]
    expect(linked().map((node) => node.p)).toEqual(Array(3).fill({ x: 8.3, y: 7.25 }))
    reloaded.dispatch(setNodePosition({ ...picked, nodes: picked.nodes.slice(-1) }, { x: 9 }))
    expect(linked().map((node) => node.p)).toEqual(Array(3).fill({ x: 9, y: 7.25 }))
  })

  it('snaps a dragged junction to the grid instead of its own stationary alias', () => {
    const { store, tool } = seeded()
    click(tool, 7, 4.25)
    click(tool, 7, 9)
    tool.keyDown('Escape')
    const nodeTool = createNodeTool(store)
    nodeTool.pointerDown(ev(7, 4.25))
    nodeTool.pointerMove(ev(7.25, 4.5))
    // A non-excluded alias is inside the snap tolerance and would pin both axes.
    const subpaths = store.getState().doc.boards[0].shapes[0].subpaths
    expect(subpaths[0].nodes[1].p).toEqual({ x: 7.5, y: 4.5 })
    expect(subpaths.at(-1)?.nodes[0].p).toEqual({ x: 7.5, y: 4.5 })
    nodeTool.pointerUp(ev(7.25, 4.5))
  })

  it('drops an orphaned link after cutting the only branch segment, and restores it on undo', () => {
    const { store, tool } = seeded()
    click(tool, 7, 4.25)
    click(tool, 7, 9)
    tool.keyDown('Escape')
    store.setUi({ activeTool: 'select' })
    const nodeTool = createNodeTool(store)
    click(nodeTool, 7, 7)
    const sel = store.getState().selection
    expect(sel.segment).toBeDefined()
    store.dispatch(cutSelectedSegment(sel))
    const links = () =>
      store
        .getState()
        .doc.boards[0].shapes[0].subpaths.flatMap((sp) =>
          sp.nodes.flatMap((node) => (node.junctionId ? [node.junctionId] : [])),
        )
    expect(links()).toEqual([])
    store.undo()
    expect(links()).toEqual(Array(2).fill(expect.any(String)))
    expect(new Set(links()).size).toBe(1)
  })

  it('does not store a link on insertion or Escape before placing the branch', () => {
    const { store, tool } = seeded()
    click(tool, 7, 4.25)
    const inserted = store.getState().doc
    tool.keyDown('Escape')
    expect(store.getState().doc).toBe(inserted)
    expect(inserted.boards[0].shapes[0].subpaths[0].nodes[1]).not.toHaveProperty('junctionId')
  })

  it('undoes an insertion directly when no branch segment has been placed', () => {
    const { store, tool, doc } = seeded()
    click(tool, 7, 4.25)
    store.undo()
    expect(tool.hasActiveDrawing()).toBe(false)
    expect(store.getState().doc).toBe(doc)
  })

  it.each(['drag', 'cancel', 'selection', 'geometry'] as const)(
    'does not insert after %s',
    (kind) => {
      const { store, tool, select } = seeded()
      const e = ev(7, 4.25)
      tool.pointerDown(e)
      if (kind === 'drag') tool.pointerMove(ev(8, 4.25))
      if (kind === 'cancel') tool.pointerCancel()
      if (kind === 'selection') select('b')
      if (kind === 'geometry')
        store.updateDoc('Move anchor', (d) => {
          d.shapes[0].subpaths[0].nodes[0].p.x += 1
        })
      const { doc } = store.getState()
      tool.pointerUp(e)
      expect(store.getState().doc).toBe(doc)
      expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: e.pt })
    },
  )

  it.each(['provisional', 'resumed'] as const)(
    'adds to the %s contour over another segment',
    (kind) => {
      const { store, tool, a } = seeded()
      if (kind === 'provisional') click(tool, 7, 9)
      else click(tool, 22, 8)
      tool.hover?.(ev(7, 4.25))
      expect(tool.overlay().some((p) => p.kind === 'nodeHover')).toBe(false)
      click(tool, 7, 4.25)
      const { doc, history } = store.getState()
      expect(doc.boards[0].shapes[0].subpaths[0]).toBe(a.subpaths[0])
      const contour = doc.boards[0].shapes[0].subpaths[kind === 'provisional' ? 3 : 1]
      expect(contour.nodes.at(-1)?.p).toEqual({ x: 7, y: 4.25 })
      expect(history.past).toHaveLength(1)
    },
  )

  it.each([2, 12])(
    'closes a resumed contour from x=%s without changing the original segment',
    (x) => {
      const { store, tool, a } = seeded()
      click(tool, x, 2)
      tool.pointerDown(ev(14 - x, 2))
      tool.pointerUp(ev(14 - x, 8)) // an existing endpoint cannot be restyled by a closing drag
      const { doc, history } = store.getState()
      const contour = doc.boards[0].shapes[0].subpaths[0]
      expect(contour.nodes).toBe(a.subpaths[0].nodes)
      expect(segmentsOf(contour)[0]).toEqual(segmentsOf(a.subpaths[0])[0])
      expect(serializeBody(contentOfFirstBoard(doc))).toContain(`${curve}Z${unrelated}${closed}`)
      expect(history.past).toHaveLength(1)
    },
  )

  it.each(['Enter', 'Escape', 'deactivate'])(
    'drops unplaced points after cancel and %s, and finishes only once',
    (finish) => {
      const { store, tool } = seeded()
      tool.pointerDown(ev(2, 2))
      tool.pointerCancel()
      tool.pointerUp(ev(2, 2))
      click(tool, 5, 8)
      click(tool, 10, 8)
      tool.pointerDown(ev(14, 8))
      tool.pointerCancel()
      tool.pointerUp(ev(14, 8))
      tool.pointerDown(ev(16, 8))
      tool.pointerMove(ev(16, 10))
      if (finish === 'deactivate') tool.deactivate?.()
      else tool.keyDown(finish)
      tool.pointerUp(ev(16, 10))
      tool.deactivate?.()
      expect(serializeBody(contentOfFirstBoard(store.getState().doc))).toContain(
        `${closed}M5 8L10 8"`,
      )
      expect(store.getState().history.past).toHaveLength(1)
    },
  )

  it.each(['shape', 'node'] as const)('isolates provisional history and export in %s', (mode) => {
    const { store, tool, doc } = seeded(mode)
    store.updateDoc('Restyle', (d) => {
      d.shapes[1].style.strokeWidth = 3
    })
    store.undo()
    const before = store.getState()
    const committed: unknown[] = []
    store.subscribeCommitted((d) => committed.push(d))
    click(tool, 4, 9)
    expect(store.getState()).toBe(before)
    expect(serializeBody(contentOfFirstBoard(store.getState().doc))).toBe(
      serializeBody(contentOfFirstBoard(doc)),
    )
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 4, y: 9 } })
    tool.pointerDown(ev(9, 9))
    store.undo()
    tool.pointerUp(ev(9, 9))
    expect(toolContext(store.getState().ui)).toBe(`${mode}-pen`)
    expect(store.getState()).toBe(before)
    expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: { x: 4, y: 9 } })
    expect(committed).toHaveLength(0)
    click(tool, 4, 9)
    store.redo()
    expect(committed).toHaveLength(1)
    expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: { x: 4, y: 9 } })
    click(tool, 4, 9)
    store.redo() // unavailable: keep the provisional point
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 4, y: 9 } })
    click(tool, 9, 9)
    expect(committed).toHaveLength(2)
    click(tool, 11, 11)
    tool.keyDown('Escape')
    expect(committed).toHaveLength(3)
  })

  it.each(['removed', 'changed'] as const)(
    'drops a held release when the pinned shape is %s',
    (kind) => {
      const { store, tool, select } = seeded()
      click(tool, 12, 2)
      expect(store.canUndo()).toBe(false)
      tool.pointerDown(ev(5, 8))
      select('b')
      store.updateDoc('External edit', (d) => {
        if (kind === 'removed') d.shapes.shift()
        else d.shapes[0].subpaths[0].nodes[1].p.x++
      })
      const before = store.getState()
      tool.pointerUp(ev(5, 8))
      expect(store.getState()).toBe(before)
      expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: { x: 5, y: 8 } })
    },
  )

  it.each([false, true])(
    'switches to Shape Pen when Undo removes the only owner (attached: %s)',
    (attached) => {
      const { a } = seeded()
      const store = createEditorStore(createDefaultDoc())
      store.updateDoc('Add owner', (d) => {
        d.shapes.push(a)
      })
      store.setSelection({ shapeIds: [a.id], nodes: [] })
      store.setUi({ mode: 'node', activeTool: 'pen' })
      const tool = createPenTool(store, { mode: 'node' })
      bind(store, tool)
      if (attached) click(tool, 12, 2)
      tool.pointerDown(ev(7, 8))
      store.undo()
      const after = store.getState()
      expect(after.selection.shapeIds).toEqual([])
      expect(toolContext(after.ui)).toBe('shape-pen')
      tool.pointerUp(ev(7, 8))
      expect(store.getState()).toBe(after)
    },
  )

  it.each(['attached', 'selected'] as const)(
    'stays in Node Pen after Undo with an %s owner',
    (owner) => {
      const { store, tool, select } = seeded()
      if (owner === 'attached') {
        click(tool, 12, 2)
        select()
      }
      store.updateDoc('Restyle another shape', (d) => {
        d.shapes[1].style.strokeWidth = 3
      })
      store.undo()
      expect(toolContext(store.getState().ui)).toBe('node-pen')
      if (owner === 'attached') {
        expect(store.getState().selection.shapeIds).toEqual([])
        expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 12, y: 2 } })
      } else expect(store.getState().selection.shapeIds).toEqual(['a'])
    },
  )

  it('consumes a provisional Undo without leaving Node Pen even after selection loss', () => {
    const { store, tool, select } = seeded()
    store.updateDoc('Restyle', (d) => {
      d.shapes[1].style.strokeWidth = 3
    })
    click(tool, 4, 9)
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 4, y: 9 } })
    select()
    const before = store.getState()
    store.undo()
    expect(store.getState()).toBe(before)
    expect(toolContext(before.ui)).toBe('node-pen')
    expect(tool.overlay()).toEqual([])
  })

  it('does not switch on selection loss, unavailable Undo, or applied Redo without a selection', () => {
    const { store, select } = seeded()
    select()
    store.undo()
    expect(toolContext(store.getState().ui)).toBe('node-pen')
    select('a')
    store.updateDoc('Remove all shapes', (d) => {
      d.shapes = []
    })
    store.undo()
    store.redo()
    expect(store.getState().selection.shapeIds).toEqual([])
    expect(toolContext(store.getState().ui)).toBe('node-pen')
  })

  it.each([2, 12])('follows point Undo and Redo at endpoint x=%s', (x) => {
    const { store, tool, a } = seeded()
    const endIndex = (length: number) => (x === 2 ? 0 : length - 1)
    const contour = () => store.getState().doc.boards[0].shapes[0].subpaths[0]
    const endpoint = () => contour().nodes[endIndex(contour().nodes.length)].p
    click(tool, x, 2)
    click(tool, 7, 8)
    tool.pointerDown(ev(9, 9))
    store.undo()
    tool.pointerUp(ev(9, 9))
    expect(contour()).toBe(a.subpaths[0])
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: endpoint() })
    tool.pointerDown(ev(9, 9))
    store.redo()
    tool.pointerUp(ev(9, 9))
    expect(endpoint()).toEqual({ x: 7, y: 8 })
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: endpoint() })
    store.undo()
    click(tool, 8, 8)
    expect(endpoint()).toEqual({ x: 8, y: 8 })
    expect(contour().nodes).toHaveLength(3)
  })

  it('previews only the closing segment and commits fresh start handles together with closure', () => {
    const { store, tool } = setup()
    click(tool, 4, 4)
    click(tool, 9, 4)
    click(tool, 10, 9)
    const open = store.getState().doc
    tool.pointerDown(ev(4, 4))
    tool.pointerMove(ev(6, 5))
    expect(penSegment(tool)).toMatchObject({
      from: { x: 10, y: 9 },
      to: { x: 4, y: 4 },
      c2: { x: 2, y: 3 },
    })
    expect(tool.overlay()).toContainEqual({ kind: 'closeTarget', p: { x: 4, y: 4 } })
    expect(tool.overlay()).not.toContainEqual({ kind: 'anchor', p: { x: 4, y: 4 } })
    tool.pointerUp(ev(6, 5))
    const contour = store.getState().doc.boards[0].shapes[0].subpaths[0]
    expect(contour.closed).toBe(true)
    expect(contour.nodes[0].hOut).toEqual({ x: 6, y: 5 })
    expect(contour.nodes[0].hIn).toEqual({ x: 2, y: 3 })
    store.undo()
    expect(store.getState().doc).toBe(open)
  })

  it('undoing the initial pair leaves Pen idle, including after redo', () => {
    const { store, tool } = setup()
    click(tool, 4, 4)
    click(tool, 8, 4)
    store.undo()
    expect(tool.overlay()).toEqual([])
    expect(store.getState().doc.boards[0].shapes).toHaveLength(0)
    store.redo()
    expect(tool.overlay()).toEqual([])
    click(tool, 12, 9)
    expect(store.getState().doc.boards[0].shapes[0].subpaths[0].nodes).toHaveLength(2)
  })

  it('applied closure Redo ends an attachment to the reopened contour', () => {
    const { store, tool, a } = seeded()
    click(tool, 12, 2)
    click(tool, 7, 8)
    click(tool, 2, 2)
    const contour = () => store.getState().doc.boards[0].shapes[0].subpaths[0]
    expect(store.getState().history.past).toHaveLength(2)
    expect(segmentsOf(contour())[0]).toEqual(segmentsOf(a.subpaths[0])[0])
    store.undo()
    expect(contour().closed).toBe(false)
    click(tool, 7, 8)
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 7, y: 8 } })
    store.redo()
    expect(contour().closed).toBe(true)
    expect(tool.overlay()).toContainEqual({ kind: 'anchor', p: { x: 7, y: 8 } })
    expect(tool.overlay().some((p) => p.kind === 'segmentHover' || p.kind === 'handle')).toBe(false)
  })
})

describe('saved continuation handles', () => {
  it.each([0, 1])('saves only the future handle at end %i and follows history', (index) => {
    const { store, tool, a, b } = seeded()
    const original = a.subpaths[0]
    const node = original.nodes[index]
    const side = index === 0 ? 'hIn' : 'hOut'
    const snapped = { x: node.p.x, y: 7 }
    const pull = ev(node.p.x, 6.8, {
      snap: () => ({ point: snapped, targets: { x: null, y: null } }),
    })
    const down = () => tool.pointerDown(ev(node.p.x, node.p.y))
    const contour = () => store.getState().doc.boards[0].shapes[0].subpaths[0]
    const history = () => store.getState().history.past.length
    const preview = () => penSegment(tool)
    const checkPreview = () => {
      tool.hover?.(ev(node.p.x, 11))
      expect(preview()?.c1).toEqual(snapped)
    }

    down()
    tool.pointerMove(pull)
    expect(tool.overlay()).toContainEqual({ kind: 'handle', from: node.p, to: snapped })
    expect(contour()).toBe(original)
    tool.pointerUp(pull)
    const saved = contour()
    expect(history()).toBe(1)
    expect(saved.nodes[index]).toEqual({ ...node, mode: 'corner', [side]: snapped })
    expect(saved.nodes[1 - index]).toBe(original.nodes[1 - index])
    const controls = (sp: typeof original) => segmentsOf(sp).map(({ c1, c2 }) => [c1, c2])
    expect(controls(saved)).toEqual(controls(original))
    expect(store.getState().doc.boards[0].shapes[0].subpaths.slice(1)).toEqual(a.subpaths.slice(1))
    expect(store.getState().doc.boards[0].shapes[1]).toBe(b)
    checkPreview()
    tool.keyDown('Escape')
    expect(history()).toBe(1)
    store.undo()
    expect(contour()).toBe(original)
    store.redo()
    expect(contour()).toBe(saved)
    click(tool, node.p.x, node.p.y)
    checkPreview()
    click(tool, node.p.x, 11)
    const extended = contour()
    expect(history()).toBe(2)
    expect(controls(extended)[index === 0 ? 0 : 1][index === 0 ? 1 : 0]).toEqual(snapped)
    store.undo()
    checkPreview()
    store.undo()
    tool.hover?.(ev(node.p.x, 11))
    expect(preview()?.c1).toEqual(node.p)
    store.redo()
    checkPreview()
    store.redo()
    expect(contour()).toBe(extended)
    tool.keyDown('Escape')
    store.undo()
    down()
    tool.pointerUp(pull)
    expect(history()).toBe(1)
    expect(store.getState().history.future).toHaveLength(1)
  })

  it.each([0, 1])('cycles and previews both handles at end %i before a single commit', (index) => {
    const { store, tool, a, b, doc } = seeded()
    const original = a.subpaths[0]
    const { p } = original.nodes[index]
    const side = index === 0 ? 'hIn' : 'hOut'
    const opposite = index === 0 ? 'hOut' : 'hIn'
    const preview = () => tool.overlay().find((item) => item.kind === 'contourPreview')
    const live = () => preview()?.next.nodes[index]
    const contour = () => store.getState().doc.boards[0].shapes[0].subpaths[0]
    tool.pointerDown(ev(p.x, p.y))
    expect(tool.cycleHandleMode?.()).toBe(false)
    tool.pointerMove(ev(p.x, p.y + 3))
    expect(preview()).toBeUndefined()
    expect(tool.cycleHandleMode?.()).toBe(true)
    expect(live()).toMatchObject({ mode: 'symmetric', [opposite]: { x: p.x, y: p.y - 3 } })
    tool.pointerMove(ev(p.x, p.y + 5))
    expect(tool.cycleHandleMode?.()).toBe(true)
    tool.pointerMove(ev(p.x + 7, p.y))
    expect(live()).toMatchObject({ mode: 'smooth', [opposite]: { x: p.x - 5, y: p.y } })
    expect(tool.cycleHandleMode?.()).toBe(true)
    const release = ev(p.x, p.y + 7)
    tool.pointerMove(release)
    expect(live()).toMatchObject({
      mode: 'corner',
      [opposite]: { x: p.x - 5, y: p.y },
      [side]: release.pt,
    })
    const next = preview()?.next
    expect(preview()?.previous).toBe(original)
    expect(store.getState().doc).toBe(doc)
    expect(store.getState().history.past).toHaveLength(0)
    tool.pointerUp(release)
    expect(preview()).toBeUndefined()
    expect(contour()).toEqual(next)
    expect(contour().nodes[1 - index]).toBe(original.nodes[1 - index])
    expect(store.getState().doc.boards[0].shapes[0].subpaths[1]).toBe(a.subpaths[1])
    expect(store.getState().doc.boards[0].shapes[0].style).toBe(a.style)
    expect(store.getState().doc.boards[0].shapes[1]).toBe(b)
    expect(store.getState().history.past).toHaveLength(1)
    expect(penSegment(tool)?.c1).toEqual(release.pt)
    click(tool, release.pt.x, release.pt.y)
    expect(contour().nodes).toHaveLength(3)
    store.undo()
    expect(contour()).toEqual(next)
    store.undo()
    expect(store.getState().doc).toEqual(doc)
  })

  it.each(['cancel', 'finish', 'invalidate', 'history', 'below threshold'])(
    'does not save on %s',
    (action) => {
      const { store, tool, doc } = seeded()
      tool.pointerDown(ev(2, 2))
      const end = action === 'below threshold' ? ev(2.01, 2) : ev(2, 7)
      tool.pointerMove(end)
      expect(tool.cycleHandleMode?.()).toBe(action !== 'below threshold')
      if (action === 'history') store.undo()
      if (action === 'cancel') tool.pointerCancel?.()
      if (action === 'finish') tool.keyDown('Escape')
      if (action === 'invalidate') {
        store.dispatch({
          label: 'External geometry',
          recipe: (draft) => {
            draft.shapes[0].subpaths[0].nodes[0].p.x = 3
          },
        })
      }
      const before = store.getState()
      tool.pointerUp(end)
      expect(store.getState().doc).toBe(action === 'invalidate' ? before.doc : doc)
      expect(store.getState().history).toBe(before.history)
    },
  )
})

describe('new Pen point handle modes', () => {
  const expectHandles = (tool: Tool, hIn: ToolEvent['pt'], hOut: ToolEvent['pt']) => {
    const segment = penSegment(tool)
    expect(segment?.c2).toEqual(hIn)
    expect(tool.overlay()).toContainEqual({ kind: 'handle', from: segment?.to, to: hOut })
  }

  it('cycles only above threshold, using snapped geometry without writing history until release', () => {
    const { tool, store } = setup()
    tool.pointerDown(ev(4, 4))
    tool.pointerMove(ev(4.1, 4))
    expect(tool.cycleHandleMode?.()).toBe(false)
    tool.pointerUp(ev(4.1, 4))
    tool.pointerDown(ev(12, 4))
    tool.pointerMove(ev(16, 5, { snap: () => noSnap({ x: 16, y: 4 }) }))
    expectHandles(tool, { x: 8, y: 4 }, { x: 16, y: 4 })
    expect(tool.cycleHandleMode?.()).toBe(true)
    tool.pointerMove(ev(12, 12))
    expectHandles(tool, { x: 12, y: 0 }, { x: 12, y: 12 })
    tool.cycleHandleMode?.()
    tool.pointerMove(ev(14, 4))
    expectHandles(tool, { x: 12, y: 0 }, { x: 14, y: 4 })
    tool.cycleHandleMode?.()
    expectHandles(tool, { x: 10, y: 4 }, { x: 14, y: 4 })
    expect(store.getState().history.past).toHaveLength(0)
    tool.pointerUp(ev(14, 4))
    const { doc, history } = store.getState()
    expect(history.past).toHaveLength(1)
    const [first, second] = doc.boards[0].shapes[0].subpaths[0].nodes
    expect(first.mode).toBe('corner')
    expect(first.hOut).toBeUndefined()
    expect(second).toMatchObject({ mode: 'symmetric', hIn: { x: 10, y: 4 }, hOut: { x: 14, y: 4 } })
    expect(tool.cycleHandleMode?.()).toBe(false)
  })

  it('swaps Free handles when committing head-first', () => {
    const { store, tool } = seeded()
    tool.pointerDown(ev(2, 2))
    tool.pointerUp(ev(2, 2))
    tool.pointerDown(ev(7, 8))
    tool.pointerMove(ev(9, 8))
    tool.cycleHandleMode?.()
    tool.cycleHandleMode?.()
    tool.pointerMove(ev(7, 12))
    expectHandles(tool, { x: 5, y: 8 }, { x: 7, y: 12 })
    expect(store.getState().history.past).toHaveLength(0)
    tool.pointerUp(ev(7, 12))
    expect(store.getState().doc.boards[0].shapes[0].subpaths[0].nodes[0]).toMatchObject({
      mode: 'corner',
      hIn: { x: 7, y: 12 },
      hOut: { x: 5, y: 8 },
    })
    expect(store.getState().history.past).toHaveLength(1)
  })
})

it('Node Pen consumes a rounded arc press and inserts at the visible retained-edge cue', () => {
  const shape = roundedCornerShape
  const store = createEditorStore(workspaceWithShapes([shape]))
  store.setSelection({ shapeIds: [shape.id], nodes: [] })
  store.setUi({ mode: 'node', activeTool: 'pen' })
  const tool = createPenTool(store, { mode: 'node' })
  const { doc } = store.getState()

  tool.hover?.(ev(arcNearEdge.x, arcNearEdge.y))
  expect(tool.overlay().some((p) => p.kind === 'nodeHover')).toBe(false)
  click(tool, arcNearEdge.x, arcNearEdge.y)
  expect(tool.hasActiveDrawing()).toBe(false)
  expect(store.getState().doc).toBe(doc)

  tool.hover?.(ev(retainedPoint.x, retainedPoint.y))
  const cue = tool.overlay().find((p) => p.kind === 'nodeHover')
  expect(cue).toMatchObject({ p: { x: expect.closeTo(6), y: expect.closeTo(4) } })
  click(tool, retainedPoint.x, retainedPoint.y)
  const contour = store.getState().doc.boards[0].shapes[0].subpaths[0]
  expect(contour.nodes[1].p).toEqual({ x: expect.closeTo(6), y: expect.closeTo(4) })
  expect(store.getState().history.past.at(-1)?.label).toBe('Insert node')
})
