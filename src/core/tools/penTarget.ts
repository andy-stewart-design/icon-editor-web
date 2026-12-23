import { nearestVisiblePiece } from '../geometry/hit'
import { insertNodeAt } from '../geometry/nodes'
import { evaluateRoundedSubpath, resolveCornerRadius } from '../geometry/rounded-path'
import type { BoardContent, PathNode, PathShape, Pt, Subpath } from '../model'
import { HIT_TOLERANCE_PX } from './selectTool'

type ContourEnd = 'head' | 'tail'
type PenEndpoint = { subpath: Subpath; end: ContourEnd; node: PathNode }

// Handles are absolute control points; traversing from the head swaps their roles,
// not their coordinates. The model stores independent (Free) handles as corner mode.
export function withContinuationHandle(node: PathNode, end: ContourEnd, handle: Pt): PathNode {
  const side = end === 'head' ? 'hIn' : 'hOut'
  const previous = node[side]
  if (node.mode === 'corner' && previous?.x === handle.x && previous.y === handle.y) return node
  return { ...node, mode: 'corner', [side]: handle }
}

// The caller supplies its one eligible shape and the raw (unsnapped) pointer.
// Nearest wins; exact ties keep subpath order, then head before tail.
export function resolvePenEndpoint(shape: PathShape, pt: Pt, zoom: number): PenEndpoint | null {
  if (!Number.isFinite(zoom) || zoom <= 0) return null
  const tolerance = HIT_TOLERANCE_PX / zoom
  let best: PenEndpoint | null = null
  let nearest = Infinity
  for (const subpath of shape.subpaths) {
    if (subpath.closed || subpath.nodes.length === 0) continue
    const consider = (end: ContourEnd, node: PathNode): void => {
      const distance = Math.hypot(pt.x - node.p.x, pt.y - node.p.y)
      if (distance <= tolerance && distance < nearest) {
        best = { subpath, end, node }
        nearest = distance
      }
    }
    consider('head', subpath.nodes[0])
    if (subpath.nodes.length > 1) consider('tail', subpath.nodes[subpath.nodes.length - 1])
  }
  return best
}

// A source split preserves the lines and cubics, but may change an arc fit
// (for example, by shortening an edge that limits a large corner radius).
function preservesRoundedGeometry(shape: PathShape, sp: Subpath, segIndex: number, t: number) {
  const radius = shape.defaultCornerRadius
  if (!sp.nodes.some((node) => resolveCornerRadius(node, radius) > 0)) return true
  const split = insertNodeAt(sp, segIndex, t, 'pen-split-preview')
  const arcs = (contour: Subpath) =>
    evaluateRoundedSubpath(contour, radius).pieces.filter((piece) => piece.kind === 'arc')
  const before = arcs(sp)
  const after = arcs(split)
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-7
  const samePoint = (a: Pt, b: Pt) => near(a.x, b.x) && near(a.y, b.y)
  return (
    before.length === after.length &&
    before.every((arc, i) => {
      const next = after[i]
      return (
        arc.cornerId === next.cornerId &&
        near(arc.radius, next.radius) &&
        near(arc.sweep, next.sweep) &&
        samePoint(arc.center, next.center) &&
        samePoint(arc.start, next.start) &&
        samePoint(arc.end, next.end)
      )
    })
  )
}

// Idle Node Pen uses the raw pointer for both the cue and the press. Prefer
// the nearest anchor, favoring endpoint resumption at a coincident junction.
export function idlePenTarget(
  shape: PathShape,
  pt: Pt,
  zoom: number,
  board: Pick<BoardContent, 'size' | 'strokeWidth' | 'clipToArtboard'>,
) {
  if (!Number.isFinite(zoom) || zoom <= 0) return { kind: 'empty' } as const
  const endpoint = resolvePenEndpoint(shape, pt, zoom)
  const distance = (p: Pt) => Math.hypot(pt.x - p.x, pt.y - p.y)
  const tolerance = HIT_TOLERANCE_PX / zoom
  let nearest = endpoint ? distance(endpoint.node.p) : Infinity
  let junction: PathNode | undefined
  for (const sp of shape.subpaths) {
    for (const [i, node] of sp.nodes.entries()) {
      if (!sp.closed && (i === 0 || i === sp.nodes.length - 1)) continue
      const d = distance(node.p)
      if (d <= tolerance && d < nearest) {
        nearest = d
        junction = node
      }
    }
  }
  if (junction) return { kind: 'branch', node: junction } as const
  if (endpoint) return { kind: 'resume', endpoint } as const
  // Editing anchors remain visible outside the board; path segments do not.
  if (board.clipToArtboard && (pt.x < 0 || pt.y < 0 || pt.x > board.size || pt.y > board.size))
    return { kind: 'empty' } as const
  const hit = nearestVisiblePiece(shape, pt)
  if (!hit || hit.distance > tolerance + (shape.style.strokeWidth ?? board.strokeWidth) / 2)
    return { kind: 'empty' } as const
  if (hit.kind === 'arc' || !(hit.t > 0 && hit.t < 1)) return { kind: 'blocked' } as const
  const contour = shape.subpaths[hit.subpathIndex]
  // Insertion and node selection both resolve by ID. A duplicate makes this hit ambiguous.
  if (shape.subpaths.some((sp, i) => i !== hit.subpathIndex && sp.id === contour.id))
    return { kind: 'blocked' } as const
  if (!preservesRoundedGeometry(shape, contour, hit.segIndex, hit.t))
    return { kind: 'blocked' } as const
  return { kind: 'insert', hit } as const
}

// Placed nodes are in drawing order, excluding both existing endpoints.
// For closure, wrapping the assembled node list connects to the original opposite endpoint.
export function extendPenContour(
  contour: Subpath,
  end: ContourEnd,
  placed: readonly PathNode[],
  close: boolean,
): Subpath {
  if (contour.closed || contour.nodes.length === 0) return contour
  const closed = close && contour.nodes.length + placed.length >= 2
  if (placed.length === 0) return closed ? { ...contour, closed } : contour
  const nodes =
    end === 'tail'
      ? [...contour.nodes, ...placed]
      : [
          ...placed.toReversed().map(({ hIn, hOut, ...node }) => ({
            ...node,
            hIn: hOut,
            hOut: hIn,
          })),
          ...contour.nodes,
        ]
  return { ...contour, nodes, closed }
}
