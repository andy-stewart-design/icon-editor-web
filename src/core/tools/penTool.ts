import { activeContent } from '../store'
import { drawContour, insertNode } from '../commands/nodes'
import { moveHandle } from '../geometry/nodes'
import { segmentBetween } from '../geometry/segments'
import { newId } from '../ids'
import type { PathNode, PathShape, Pt, Subpath } from '../model'
import { toolContext, type EditorStore } from '../store'
import type { SnapResult } from '../snap'
import { addShapeCommand, snapIndicator } from './dragTool'
import {
  extendPenContour,
  idlePenTarget,
  resolvePenEndpoint,
  withContinuationHandle,
} from './penTarget'
import { DRAG_THRESHOLD_PX, HIT_TOLERANCE_PX } from './selectTool'
import type { OverlayPrimitive, PenContext, Tool, ToolEvent, ToolHost } from './types'

type Endpoint = NonNullable<ReturnType<typeof resolvePenEndpoint>>
type Destination = {
  shape: PathShape
  endpoint: Endpoint | null
  branchSource?: PathNode
  inserted?: true
}
type Targets = SnapResult['targets']

// A pending first press carries its destination until release. Resuming pulls only the continuation
// handle unless the user cycles its mode; closing a resumed contour does not modify either endpoint.
type Press = {
  start?: Destination
  node: PathNode
  closing: boolean
  origin: Pt
  dragged: boolean
  handle: Pt | null
  smoothLength?: number
  continuationBasis?: PathNode
}

// The node with its outgoing handle at `handle` and the incoming handle mirrored through the anchor. Null leaves it as is.
function withHandle(node: PathNode, handle: Pt | null): PathNode {
  if (!handle) return node
  const { p } = node
  return {
    ...node,
    mode: 'symmetric',
    hOut: handle,
    hIn: { x: 2 * p.x - handle.x, y: 2 * p.y - handle.y },
  }
}

// A branch has its own contour handles and is linked only on the first segment commit.
function branchStart(p: Pt): PathNode {
  return { id: newId(), p: { ...p }, mode: 'corner' }
}

// Single-subpath path with an empty style, so it inherits the artboard defaults. Ids come from newId().
function committedPath(nodes: PathNode[], closed: boolean): PathShape {
  return { id: newId(), type: 'path', style: {}, subpaths: [{ id: newId(), nodes, closed }] }
}

// Shape Pen creates; Node Pen appends or extends against a fixed destination. Both share the
// snapped click/drag gestures; only releases write geometry.
export function createPenTool(
  host: ToolHost & Pick<EditorStore, 'getState' | 'setUi'>,
  context: PenContext = { mode: 'shape' },
) {
  let destination: Destination | undefined
  let lastHover: ToolEvent | null = null
  let provisional: PathNode | undefined
  let fresh = false
  let transitioning = false
  let drawingBoardId: string | undefined
  let press: Press | null = null
  let insertion: {
    shape: PathShape
    at: Parameters<typeof insertNode>[2]
    subpathIndex: number
    origin: Pt
    dragged: boolean
  } | null = null
  let rubber: Pt | null = null // snapped pointer while no press is active; the rubber band ends here
  let hoverNearClose = false // no press: the pointer is in the close hit zone
  let targets: Targets | null = null // snap targets hit by the press or the hover

  const selectedShape = (): PathShape | undefined => {
    if (context.mode !== 'node') return
    const state = host.getState()
    const { selection } = state
    const doc = activeContent(state)
    if (selection.shapeIds.length === 1)
      return doc.shapes.find((s) => s.id === selection.shapeIds[0])
  }

  const closeAnchor = (): PathNode | undefined => {
    const endpoint = destination?.endpoint
    if (!endpoint || endpoint.subpath.nodes.length < 2) return
    const old = endpoint.subpath.nodes
    return old[endpoint.end === 'head' ? old.length - 1 : 0]
  }

  const nearClose = (pt: Pt, zoom: number): boolean => {
    const anchor = closeAnchor()
    return !!anchor && Math.hypot(pt.x - anchor.p.x, pt.y - anchor.p.y) <= HIT_TOLERANCE_PX / zoom
  }

  const resetHover = (): void => {
    lastHover = null
    rubber = null
    hoverNearClose = false
    targets = null
  }

  const finish = (): void => {
    drawingBoardId = undefined
    provisional = undefined
    destination = undefined
    fresh = false
    press = null
    insertion = null
    resetHover()
  }

  const currentShape = (id: string) =>
    activeContent(host.getState()).shapes.find((s) => s.id === id)
  const validate = () => {
    if (transitioning) return true
    if (drawingBoardId && drawingBoardId !== host.getState().activeBoardId) {
      finish()
      return false
    }
    if (insertion) {
      const shape = selectedShape()
      if (shape?.id === insertion.shape.id && shape.subpaths === insertion.shape.subpaths)
        return true
      finish()
      return false
    }
    const pinned = destination ?? press?.start
    if (!pinned || currentShape(pinned.shape.id)?.subpaths === pinned.shape.subpaths) return true
    finish()
    return false
  }

  const attach = (shapeId: string, contourId: string, end: Endpoint['end'], expected?: Subpath) => {
    const shape = currentShape(shapeId)
    const subpath = shape?.subpaths.find((sp) => sp.id === contourId)
    if (
      !shape ||
      !subpath ||
      subpath.closed ||
      !subpath.nodes.length ||
      (expected && subpath !== expected)
    ) {
      finish()
      return
    }
    const node = subpath.nodes[end === 'head' ? 0 : subpath.nodes.length - 1]
    destination = { shape, endpoint: { subpath, end, node } }
  }

  const commit = (
    contour: Subpath,
    e: ToolEvent,
    newShape?: PathShape,
    edit: 'draw' | 'continuation' = 'draw',
  ) => {
    const pinned = destination
    const shapeId = newShape?.id ?? pinned?.shape.id
    const state = host.getState()
    const { tx } = state
    const doc = activeContent(state)
    const command = newShape
      ? addShapeCommand('Draw path', newShape)
      : pinned &&
        drawContour(doc, pinned.shape, contour, pinned.endpoint?.subpath, edit, pinned.branchSource)
    if (!shapeId || !command || tx) {
      finish()
      return
    }
    transitioning = true
    try {
      host.dispatch(command)
    } finally {
      transitioning = false
    }
    // A subscriber may have retired this tool while the command was notifying listeners.
    if (destination !== pinned || (!pinned && !provisional)) return
    provisional = undefined
    attach(shapeId, contour.id, pinned?.endpoint?.end ?? 'tail', contour)
    if (!contour.closed && destination) track(e)
  }

  const track = (e: ToolEvent): void => {
    lastHover = e
    const s = e.snap(e.pt)
    rubber = s.point
    targets = s.targets
    hoverNearClose = nearClose(e.pt, e.zoom)
  }

  const continuationContour = (endpoint: Endpoint, node: PathNode) => {
    const { subpath, end } = endpoint
    const nodes = subpath.nodes.slice()
    nodes[end === 'head' ? 0 : nodes.length - 1] = node
    return { ...subpath, nodes }
  }

  const move = (e: ToolEvent): void => {
    if (insertion) {
      insertion.dragged ||=
        Math.hypot(e.pt.x - insertion.origin.x, e.pt.y - insertion.origin.y) * e.zoom >=
        DRAG_THRESHOLD_PX
      return
    }
    const p = press
    if (!p || (p.closing && !fresh)) return
    if (
      !p.dragged &&
      Math.hypot(e.pt.x - p.origin.x, e.pt.y - p.origin.y) * e.zoom >= DRAG_THRESHOLD_PX
    )
      p.dragged = true
    if (!p.dragged) return
    const s = e.snap(e.pt)
    p.handle = s.point
    targets = s.targets
    const endpoint = p.start?.endpoint
    if (endpoint) {
      p.node = p.continuationBasis
        ? moveHandle(p.continuationBasis, endpoint.end === 'head' ? 'in' : 'out', s.point)
        : withContinuationHandle(endpoint.node, endpoint.end, s.point)
    } else if (!p.closing) {
      const { node } = p
      if (node.hOut?.x === s.point.x && node.hOut.y === s.point.y) return
      if (!node.hOut || node.mode === 'symmetric') p.node = withHandle(node, s.point)
      else if (node.mode === 'smooth') {
        const dx = s.point.x - node.p.x
        const dy = s.point.y - node.p.y
        const length = Math.hypot(dx, dy)
        // A snapped pointer on the anchor has no direction: keep the last opposite handle.
        const ratio = (p.smoothLength ?? 0) / length
        const hIn = length ? { x: node.p.x - dx * ratio, y: node.p.y - dy * ratio } : node.hIn
        p.node = { ...node, hOut: s.point, hIn }
      } else p.node = { ...node, hOut: s.point }
    }
  }

  return {
    cursor: 'crosshair',

    // A provisional point or pinned contour is still live between presses.
    hasActiveDrawing: () => !!(press || provisional || destination || insertion),

    pointerDown(e) {
      if (press || insertion) return
      validate()
      resetHover()
      drawingBoardId = host.getState().activeBoardId
      let start: Destination | undefined
      if (context.mode === 'node' && !destination) {
        const shape = selectedShape()
        if (!shape) return
        const target = idlePenTarget(shape, e.pt, e.zoom, activeContent(host.getState()))
        if (target.kind === 'blocked') return
        if (target.kind === 'insert') {
          const { hit } = target
          insertion = {
            shape,
            subpathIndex: hit.subpathIndex,
            at: {
              shapeId: shape.id,
              subpathId: shape.subpaths[hit.subpathIndex].id,
              segIndex: hit.segIndex,
              t: hit.t,
            },
            origin: e.pt,
            dragged: false,
          }
          return
        }
        start = { shape, endpoint: target.kind === 'resume' ? target.endpoint : null }
        if (target.kind === 'branch') start.branchSource = target.node
        if (target.kind === 'resume' || target.kind === 'branch') {
          press = {
            start,
            node: target.kind === 'branch' ? branchStart(target.node.p) : target.endpoint.node,
            closing: false,
            origin: e.pt,
            dragged: false,
            handle: null,
          }
          return
        }
      }
      const anchor = closeAnchor()
      if (anchor && nearClose(e.pt, e.zoom)) {
        press = { node: anchor, closing: true, origin: e.pt, dragged: false, handle: null }
        return
      }
      const s = e.snap(e.pt)
      press = {
        start,
        node: { id: newId(), p: s.point, mode: 'corner' },
        closing: false,
        origin: e.pt,
        dragged: false,
        handle: null,
      }
      targets = s.targets
    },

    pointerMove(e) {
      move(e)
    },

    pointerUp(e) {
      if (insertion) {
        if (!validate()) return
        move(e)
        const { at, dragged, subpathIndex } = insertion
        insertion = null
        const state = host.getState()
        const { selection, tx } = state
        const doc = activeContent(state)
        if (!dragged && !tx) {
          const command = insertNode(doc, selection, at)
          const ref = command.selectionAfter?.nodes[0]
          if (command.selectionAfter === selection || !ref) return
          const boardId = drawingBoardId
          transitioning = true
          try {
            host.dispatch(command)
          } finally {
            transitioning = false
          }
          if (!boardId || drawingBoardId !== boardId || !validate()) return
          const shape = currentShape(at.shapeId)
          const contour = shape?.subpaths[subpathIndex]
          const node =
            contour?.id === at.subpathId && contour.nodes.find((n) => n.id === ref.nodeId)
          if (!shape || !node) return
          // Only a subsequent point commits the branch and its junction link.
          destination = { shape, endpoint: null, branchSource: node, inserted: true }
          provisional = branchStart(node.p)
          fresh = true
          track(e)
        }
        return
      }
      const p = press
      if (!p || !validate()) return
      move(e)
      press = null
      if (p.start) destination = p.start
      if (p.start?.endpoint) {
        if (p.node !== p.start.endpoint.node) {
          commit(continuationContour(p.start.endpoint, p.node), e, undefined, 'continuation')
          return
        }
        track(e)
        return
      }
      const endpoint = destination?.endpoint
      if (p.closing && endpoint) {
        let contour = extendPenContour(endpoint.subpath, endpoint.end, [], true)
        if (fresh && p.handle)
          contour = {
            ...contour,
            nodes: [withHandle(contour.nodes[0], p.handle), ...contour.nodes.slice(1)],
          }
        commit(contour, e)
        return
      }
      // A duplicate of the active anchor would add a zero-length segment.
      const last = endpoint?.node ?? provisional
      if (last && Math.hypot(last.p.x - p.node.p.x, last.p.y - p.node.p.y) < 1e-9) {
        track(e)
        return
      }
      const node = p.node
      if (endpoint) commit(extendPenContour(endpoint.subpath, endpoint.end, [node], false), e)
      else if (provisional) {
        const source = destination?.branchSource
        const first = source
          ? { ...provisional, junctionId: source.junctionId ?? newId() }
          : provisional
        const path = committedPath([first, node], false)
        commit(path.subpaths[0], e, context.mode === 'shape' ? path : undefined)
      } else {
        provisional = node
        fresh = true
        track(e)
      }
    },

    pointerCancel() {
      // Drops the press only. Placed nodes stay, so the path can still be finished.
      press = null
      insertion = null
      resetHover()
    },

    keyDown(key) {
      if (key === 'Enter' || key === 'Escape') finish()
    },

    cycleHandleMode() {
      if (!press?.dragged || press.closing || !validate()) return false
      const { node, handle } = press
      const endpoint = press.start?.endpoint
      if (endpoint && handle) {
        const mode =
          node.mode === 'symmetric' ? 'smooth' : node.mode === 'smooth' ? 'corner' : 'symmetric'
        // Smooth and Free take their opposite handle from the live geometry at the switch.
        press.continuationBasis = { ...node, mode }
        press.node = moveHandle(
          press.continuationBasis,
          endpoint.end === 'head' ? 'in' : 'out',
          handle,
        )
        return true
      }
      if (node.mode === 'symmetric' && node.hIn) {
        press.smoothLength = Math.hypot(node.hIn.x - node.p.x, node.hIn.y - node.p.y)
        press.node = { ...node, mode: 'smooth' }
      } else if (node.mode === 'smooth') press.node = { ...node, mode: 'corner' }
      else press.node = withHandle(node, press.handle)
      return true
    },

    // Called by the host on plain moves, when no press is active.
    hover(e) {
      if (press || insertion || transitioning) return
      validate()
      track(e)
    },

    refreshHover() {
      if (transitioning) return
      validate()
      if (!press && !insertion && lastHover) track(lastHover)
    },

    // Changing tools ends the live session without writing geometry.
    deactivate() {
      finish()
    },

    beforeHistory(direction) {
      validate()
      press = null
      insertion = null
      resetHover()
      if (direction === 'undo' && provisional) {
        const consume = !destination?.inserted
        finish()
        if (consume) return true
      }
      transitioning = true
      return false
    },

    afterHistory(applied, direction) {
      transitioning = false
      if (!applied) return
      if (drawingBoardId && drawingBoardId !== host.getState().activeBoardId) finish()
      const pinned = destination
      if (pinned?.endpoint) attach(pinned.shape.id, pinned.endpoint.subpath.id, pinned.endpoint.end)
      else finish()
      // Reconcile the pinned contour first: an attachment can still draw without a selection.
      if (direction === 'undo' && context.mode === 'node' && !destination?.endpoint) {
        const { ui, selection } = host.getState()
        if (toolContext(ui) === 'node-pen' && selection.shapeIds.length === 0) {
          host.setUi({ mode: 'shape' })
        }
      }
    },

    overlay() {
      const out: OverlayPrimitive[] = []
      const waitingForTarget = context.mode === 'node' && !destination && !press && !insertion
      const selected = selectedShape()
      const idleShape = waitingForTarget ? selected : undefined
      if (waitingForTarget && !idleShape) return out
      const idleTarget =
        idleShape &&
        lastHover &&
        idlePenTarget(idleShape, lastHover.pt, lastHover.zoom, activeContent(host.getState()))
      const endpoint = destination?.endpoint ?? press?.start?.endpoint
      const closing = press?.closing === true
      const close = closeAnchor()
      const pending = press && !closing && !press.start?.endpoint ? press.node : null
      const first = closing && fresh && close ? withHandle(close, press?.handle ?? null) : null
      // Preview in drawing order, with just the new segments and their attachment anchors.
      const inDrawingOrder = (n: PathNode): PathNode =>
        endpoint?.end === 'head' ? { ...n, hIn: n.hOut, hOut: n.hIn } : n
      const placed = endpoint ? [inDrawingOrder(endpoint.node)] : provisional ? [provisional] : []
      const trailing =
        (closing || hoverNearClose) && close
          ? inDrawingOrder(first ?? close)
          : !press && rubber && placed.length > 0
            ? ({ id: 'rubber', p: rubber, mode: 'corner' } as const)
            : null
      const from = placed[0]
      const to = pending ?? trailing
      const segment =
        from && to && Math.hypot(from.p.x - to.p.x, from.p.y - to.p.y) >= 1e-9
          ? segmentBetween(0, from, to)
          : null
      if (segment) {
        const { c1, c2 } = segment
        out.push({ kind: 'segmentHover', from: segment.from.p, c1, c2, to: segment.to.p })
      }

      const showClose = close && (closing || (!press && hoverNearClose))
      // Follow the pinned drawing destination during a gesture; otherwise use the
      // current selection. Read committed anchors from the document, not gesture state.
      const pinned = destination ?? press?.start
      const shape =
        context.mode === 'node'
          ? pinned
            ? currentShape(pinned.shape.id)
            : selectedShape()
          : undefined
      const resume = idleTarget?.kind === 'resume' ? idleTarget.endpoint.node : undefined
      const projected = idleTarget?.kind === 'insert' ? idleTarget.hit.point : undefined
      const marked = new Set<string>()
      const mark = (
        kind: 'anchor' | 'penEndpoint' | 'penResume' | 'closeTarget' | 'nodeHover',
        p: Pt,
      ) => {
        const key = `${p.x},${p.y}`
        if (marked.has(key)) return
        marked.add(key)
        out.push({ kind, p })
      }
      // A cue replaces the ordinary marker at the same spot.
      if (resume) mark('penResume', resume.p)
      if (idleTarget?.kind === 'branch') mark('nodeHover', idleTarget.node.p)
      if (projected) mark('nodeHover', projected)
      if (showClose && shape) mark('closeTarget', close.p)
      for (const n of [...placed, ...(pending ? [pending] : [])]) {
        mark('anchor', n.p)
      }
      if (idleShape) {
        for (const { closed, nodes } of idleShape.subpaths) {
          if (closed || !nodes.length) continue
          mark('penEndpoint', nodes[0].p)
          mark('penEndpoint', nodes[nodes.length - 1].p)
        }
      }
      for (const subpath of shape?.subpaths ?? []) {
        for (const node of subpath.nodes) mark('anchor', node.p)
      }

      const handleNodes = [
        press?.start?.endpoint ? null : placed[placed.length - 1],
        pending && press?.dragged ? pending : null,
        first,
      ]
      const resumeStart = press?.start
      const resumePress = resumeStart?.endpoint
      if (resumePress && press?.handle) {
        out.push({ kind: 'handle', from: press.node.p, to: press.handle })
        if (press.continuationBasis) {
          const side = resumePress.end === 'head' ? 'hOut' : 'hIn'
          const opposite = press.node[side]
          if (opposite) out.push({ kind: 'handle', from: press.node.p, to: opposite })
          if (opposite !== resumePress.node[side] && resumePress.subpath.nodes.length > 1) {
            out.push({
              kind: 'contourPreview',
              shapeId: resumeStart.shape.id,
              previous: resumePress.subpath,
              next: continuationContour(resumePress, press.node),
            })
          }
        }
      }
      for (const n of handleNodes) {
        if (!n) continue
        if (n.hIn) out.push({ kind: 'handle', from: n.p, to: n.hIn })
        if (n.hOut) out.push({ kind: 'handle', from: n.p, to: n.hOut })
      }

      if (showClose && !shape) out.push({ kind: 'closeTarget', p: close.p })
      const snapMarks =
        targets && (!idleTarget || idleTarget.kind === 'empty') ? snapIndicator(targets) : []
      // Presses and close gestures already have their own markers; only add the aiming dot.
      if (!press && !showClose && segment) {
        const { p } = segment.to
        if (!snapMarks.some((m) => m.kind === 'snapPoint' && m.p.x === p.x && m.p.y === p.y))
          mark('anchor', p)
      }
      out.push(...snapMarks)
      return out
    },
  } satisfies Tool
}
