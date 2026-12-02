import { projectToSegment, type NearestSegment } from './nodes'
import {
  arcContainsDirection,
  evaluateRoundedSubpath,
  retainedSegment,
  type CornerArc,
  type RetainedPiece,
} from './rounded-path'
import type { PathShape, Pt } from '../model'
import type { Rect } from './bounds'
import { sampleSegment, toBezier, type Segment } from './segments'

const SAMPLES_PER_SEGMENT = 32

function distToLine(a: Pt, b: Pt, p: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
}

// Straight segments are exact. Curves use bezier-js projection (LUT plus local refinement).
export function distanceToSegment(seg: Segment, p: Pt): number {
  if (seg.straight) return distToLine(seg.from.p, seg.to.p, p)
  const q = toBezier(seg).project(p)
  return Math.hypot(q.x - p.x, q.y - p.y)
}

function distanceToArc(arc: CornerArc, p: Pt) {
  const x = p.x - arc.center.x
  const y = p.y - arc.center.y
  const radial = Math.hypot(x, y)
  const endpointDistance = Math.min(
    Math.hypot(p.x - arc.start.x, p.y - arc.start.y),
    Math.hypot(p.x - arc.end.x, p.y - arc.end.y),
  )
  if (radial === 0 || arcContainsDirection(arc, x, y)) {
    return Math.min(Math.abs(radial - arc.radius), endpointDistance)
  }
  return endpointDistance
}

type VisibleHit =
  | ({ kind: 'retained'; piece: RetainedPiece } & NearestSegment)
  | { kind: 'arc'; piece: CornerArc; subpathIndex: number; distance: number }

export function nearestVisiblePiece(shape: PathShape, pt: Pt) {
  let best: VisibleHit | null = null
  for (const [subpathIndex, sp] of shape.subpaths.entries()) {
    for (const piece of evaluateRoundedSubpath(sp, shape.defaultCornerRadius).pieces) {
      if (piece.kind === 'arc') {
        const distance = distanceToArc(piece, pt)
        if (
          !best ||
          distance < best.distance ||
          (distance === best.distance && best.kind === 'retained')
        ) {
          best = { kind: 'arc', piece, subpathIndex, distance }
        }
      } else {
        const seg = retainedSegment(piece)
        const hit = projectToSegment(seg.from, seg.to, pt)
        if (best && hit.distance >= best.distance) continue
        // Insertion takes affine t for lines, whereas evaluator provenance
        // uses the cubic [a,a,b,b] parameter. Convert endpoints before lerping.
        const fraction = (t: number) => t * t * (3 - 2 * t)
        const t = seg.straight
          ? (1 - hit.t) * fraction(piece.t0) + hit.t * fraction(piece.t1)
          : (1 - hit.t) * piece.t0 + hit.t * piece.t1
        best = { ...hit, kind: 'retained', piece, subpathIndex, segIndex: seg.index, t }
      }
    }
  }
  return best
}

// Distance from p to the shape's centreline. Fill is none, so the interior doesn't count.
// Infinity when the shape has no geometry.
export function distanceToShape(shape: PathShape, p: Pt): number {
  let best = Infinity
  for (const sp of shape.subpaths) {
    const { start, pieces } = evaluateRoundedSubpath(sp, shape.defaultCornerRadius)
    if (pieces.length === 0 && start)
      best = Math.min(best, Math.hypot(start.x - p.x, start.y - p.y))
    for (const piece of pieces) {
      best = Math.min(
        best,
        piece.kind === 'arc'
          ? distanceToArc(piece, p)
          : distanceToSegment(retainedSegment(piece), p),
      )
    }
  }
  return best
}

// Liang–Barsky clipping of segment a–b against the rect. Endpoints inside the rect count as intersecting.
export function segmentIntersectsRect(a: Pt, b: Pt, r: Rect): boolean {
  const x0 = r.x
  const x1 = r.x + r.w
  const y0 = r.y
  const y1 = r.y + r.h
  const dx = b.x - a.x
  const dy = b.y - a.y
  const edges: [number, number][] = [
    [-dx, a.x - x0],
    [dx, x1 - a.x],
    [-dy, a.y - y0],
    [dy, y1 - a.y],
  ]
  let t0 = 0
  let t1 = 1
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false
      continue
    }
    const t = q / p
    if (p < 0) {
      if (t > t1) return false
      t0 = Math.max(t0, t)
    } else {
      if (t < t0) return false
      t1 = Math.min(t1, t)
    }
  }
  return true
}

function arcIntersectsRect(arc: CornerArc, r: Rect) {
  if ([arc.start, arc.end].some((p) => segmentIntersectsRect(p, p, r))) return true
  // An arc with neither endpoint inside must cross one of the four sides.
  const { x: cx, y: cy } = arc.center
  for (const vertical of [true, false]) {
    const fixed = vertical ? r.x : r.y
    const span = vertical ? r.w : r.h
    const lo = vertical ? r.y : r.x
    const hi = lo + (vertical ? r.h : r.w)
    for (const edge of [fixed, fixed + span]) {
      const d = edge - (vertical ? cx : cy)
      const ratio = d / arc.radius
      if (Math.abs(ratio) > 1) continue
      const cross = arc.radius * Math.sqrt(1 - ratio * ratio)
      for (const offset of [-cross, cross]) {
        const p = (vertical ? cy : cx) + offset
        if (
          p >= lo &&
          p <= hi &&
          arcContainsDirection(arc, vertical ? d : offset, vertical ? offset : d)
        )
          return true
      }
    }
  }
  return false
}

// Marquee test: true when any part of the centreline meets the rect. Cubics are sampled to a polyline.
export function shapeIntersectsRect(shape: PathShape, r: Rect): boolean {
  for (const sp of shape.subpaths) {
    const { start, pieces } = evaluateRoundedSubpath(sp, shape.defaultCornerRadius)
    if (pieces.length === 0 && start && segmentIntersectsRect(start, start, r)) return true
    for (const piece of pieces) {
      if (piece.kind === 'arc') {
        if (arcIntersectsRect(piece, r)) return true
        continue
      }
      const seg = retainedSegment(piece)
      if (seg.straight) {
        if (segmentIntersectsRect(seg.from.p, seg.to.p, r)) return true
        continue
      }
      const pts = sampleSegment(seg, SAMPLES_PER_SEGMENT)
      for (let i = 0; i + 1 < pts.length; i++) {
        if (segmentIntersectsRect(pts[i], pts[i + 1], r)) return true
      }
    }
  }
  return false
}
