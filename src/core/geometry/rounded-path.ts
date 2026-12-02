import type { PathNode, Pt, Subpath } from '../model'
import { segmentsOf, straightSourceT, type Segment } from './segments'

const ANGLE_EPSILON = 1e-7 // radians, independent of document scale
const EDGE_BUDGET = 1 - 1e-8 // leave a nonzero retained interval even at the cap

function direction(a: Pt, b: Pt) {
  const x = b.x - a.x
  const y = b.y - a.y
  const length = Math.hypot(x, y)
  if (!(length > 0 && Number.isFinite(length))) return undefined
  return { unit: { x: x / length, y: y / length }, length }
}

function joinAt(corner: PathNode | undefined, incoming?: Segment, outgoing?: Segment) {
  if (corner?.mode !== 'corner' || !incoming || !outgoing) return { kind: 'none' } as const
  const a = direction(incoming.from.p, corner.p)
  const b = direction(corner.p, outgoing.to.p)
  if ((incoming.straight && !a) || (outgoing.straight && !b)) return { kind: 'none' } as const
  if (!incoming.straight || !outgoing.straight) return { kind: 'unsupported-curve' } as const
  if (!a || !b) return { kind: 'none' } as const
  const u = a.unit
  const v = b.unit
  const sweep = Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y)
  const turn = Math.abs(sweep)
  if (turn <= ANGLE_EPSILON || Math.PI - turn <= ANGLE_EPSILON) return { kind: 'none' } as const
  return { kind: 'line-line', a, b, sweep } as const
}

function adjacent(segments: Segment[], sp: Subpath, index: number) {
  return [
    segments[index === 0 && sp.closed ? segments.length - 1 : index - 1],
    segments[index],
  ] as const
}

export function classifyCorner(sp: Subpath, nodeIndex: number) {
  return joinAt(sp.nodes[nodeIndex], ...adjacent(segmentsOf(sp), sp, nodeIndex)).kind
}

export type RetainedPiece = {
  kind: 'retained'
  source: Segment
  // Parameters of evalSegment(source, t), NOT affine fractions along a line.
  // For an affine hit on a retained line, interpolate the endpoint fractions
  // t²(3−2t) and invert with straightSourceT, rather than interpolating t.
  t0: number
  t1: number
  start: Pt
  end: Pt
}

// In document coordinates. Sweep is signed radians from start to end;
// positive is clockwise on the canvas (y down), independent of path winding.
export type CornerArc = {
  kind: 'arc'
  cornerId: string
  start: Pt
  end: Pt
  center: Pt
  radius: number
  sweep: number
}

export type CornerFit = {
  cornerId: string
  requestedRadius: number
  fittedRadius: number
  handle: Pt
  // Unit direction into the sector between the sides. Arc midpoint offset
  // from the source anchor is fittedRadius * handleDistancePerRadius.
  handleDirection: Pt
  handleDistancePerRadius: number
}

function offset(p: Pt, u: Pt, distance: number): Pt {
  return { x: p.x + u.x * distance, y: p.y + u.y * distance }
}

type LineJoin = Extract<ReturnType<typeof joinAt>, { kind: 'line-line' }>

export function resolveCornerRadius(node: PathNode, defaultCornerRadius?: number): number {
  return node.cornerRadius ?? defaultCornerRadius ?? 0
}

function lineCandidate(corner: PathNode, { a, b, sweep }: LineJoin, requestedRadius: number) {
  const half = Math.abs(sweep) / 2
  const sin = Math.sin(half)
  const cos = Math.cos(half)
  const trimPerRadius = sin / cos
  const sign = Math.sign(sweep)
  const bisector = {
    x: -sin * a.unit.x - sign * cos * a.unit.y,
    y: -sin * a.unit.y + sign * cos * a.unit.x,
  }
  const request = Number.isFinite(requestedRadius) && requestedRadius > 0 ? requestedRadius : 0
  return {
    desired: Math.min(request * trimPerRadius, a.length, b.length),
    // Local solver: the path budget supplies a cap on both sides. A future
    // curved solver can use source-interval budgets and emit the same pieces.
    fit(trim: number) {
      const incomingT = 1 - straightSourceT(trim / a.length)
      const outgoingT = straightSourceT(trim / b.length)
      const radius = Math.min(request, trim / trimPerRadius)
      const start = offset(corner.p, a.unit, -trim)
      const end = offset(corner.p, b.unit, trim)
      const center = offset(start, { x: -sign * a.unit.y, y: sign * a.unit.x }, radius)
      const distancePerRadius = (sin * sin) / (cos * (1 + cos))
      const handle = offset(corner.p, bisector, radius * distancePerRadius)
      // At large translations or underflow, the nominal fit can collapse in
      // document coordinates. Reject rather than emit an unrepresentable arc.
      const resolution = 8 * Number.EPSILON * Math.max(Math.abs(corner.p.x), Math.abs(corner.p.y))
      const arc =
        incomingT < 1 &&
        outgoingT > 0 &&
        Math.min(trim, radius, Math.hypot(end.x - start.x, end.y - start.y)) > resolution &&
        [start, end, center, handle].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
          ? ({
              kind: 'arc',
              cornerId: corner.id,
              start,
              end,
              center,
              radius,
              sweep,
            } satisfies CornerArc)
          : undefined
      const info: CornerFit = {
        cornerId: corner.id,
        requestedRadius: request,
        fittedRadius: arc ? radius : 0,
        handle: arc ? handle : corner.p,
        handleDirection: bisector,
        handleDistancePerRadius: distancePerRadius,
      }
      return {
        arc,
        info,
        incomingT: arc ? incomingT : 1,
        outgoingT: arc ? outgoingT : 0,
      }
    },
  }
}

export function evaluateRoundedSubpath(sp: Subpath, defaultCornerRadius?: number) {
  const segments = segmentsOf(sp)
  const candidates = sp.nodes.map((node, index) => {
    const join = joinAt(node, ...adjacent(segments, sp, index))
    return join.kind === 'line-line'
      ? lineCandidate(node, join, resolveCornerRadius(node, defaultCornerRadius))
      : undefined
  })
  const trims = candidates.map((candidate) => candidate?.desired ?? 0)
  // Divide contested edges proportionally using the original local demands,
  // not already-capped neighbors. Each corner uses the tighter of its two
  // caps. This is traversal-independent, but can leave some room unused.
  for (const seg of segments) {
    const i = seg.index
    const j = (i + 1) % sp.nodes.length
    const length = Math.hypot(seg.to.p.x - seg.from.p.x, seg.to.p.y - seg.from.p.y)
    if (!(length > 0 && Number.isFinite(length))) continue
    const sum = (candidates[i]?.desired ?? 0) / length + (candidates[j]?.desired ?? 0) / length
    if (sum <= EDGE_BUDGET) continue
    const scale = EDGE_BUDGET / sum
    trims[i] = Math.min(trims[i], (candidates[i]?.desired ?? 0) * scale)
    trims[j] = Math.min(trims[j], (candidates[j]?.desired ?? 0) * scale)
  }

  const fits = candidates.map((candidate, i) => candidate?.fit(trims[i]))
  const pieces: (RetainedPiece | CornerArc)[] = []
  for (const source of segments) {
    const from = fits[source.index]
    const to = fits[(source.index + 1) % sp.nodes.length]
    pieces.push({
      kind: 'retained',
      source,
      t0: from?.outgoingT ?? 0,
      t1: to?.incomingT ?? 1,
      start: from?.arc?.end ?? source.from.p,
      end: to?.arc?.start ?? source.to.p,
    })
    if (to?.arc) pieces.push(to.arc)
  }
  return {
    subpathId: sp.id,
    closed: sp.closed,
    start: pieces[0]?.start ?? sp.nodes[0]?.p,
    pieces,
    corners: fits.flatMap((fit) => (fit ? [fit.info] : [])),
  }
}

// Only straight pieces can be clipped by the line–line evaluator. Keep the
// original handles and cubic parameterization for all untrimmed curves.
export function retainedSegment({ source, start, end }: RetainedPiece): Segment {
  if (!source.straight) return source
  return {
    ...source,
    from: { ...source.from, p: start },
    to: { ...source.to, p: end },
    c1: start,
    c2: end,
  }
}

export function arcContainsDirection(arc: CornerArc, x: number, y: number) {
  const start = Math.atan2(arc.start.y - arc.center.y, arc.start.x - arc.center.x)
  const turn = Math.sign(arc.sweep) * (Math.atan2(y, x) - start)
  const full = 2 * Math.PI
  return (turn + full) % full <= Math.abs(arc.sweep)
}
