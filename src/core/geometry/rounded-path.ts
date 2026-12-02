import { cubicPairFillet, curveFillet, endpointDirection } from './curve-fillet'
import type { PathNode, Pt, Subpath } from '../model'
import { segmentsOf, straightSourceT, toBezier, type Segment } from './segments'

const ANGLE_EPSILON = 1e-7 // radians, independent of document scale
const EDGE_BUDGET = 1 - 1e-8 // leave a nonzero retained interval even at the cap

function joinAt(corner: PathNode | undefined, incoming?: Segment, outgoing?: Segment) {
  if (corner?.mode !== 'corner' || !incoming || !outgoing) return { kind: 'none' } as const
  const a = endpointDirection(incoming, false)
  const b = endpointDirection(outgoing, true)
  if (!a || !b) return { kind: 'none' } as const
  const u = a.unit
  const v = b.unit
  const sweep = Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y)
  const turn = Math.abs(sweep)
  if (turn <= ANGLE_EPSILON || Math.PI - turn <= ANGLE_EPSILON) return { kind: 'none' } as const
  if (!incoming.straight && !outgoing.straight)
    return { kind: 'curve-curve', incoming, outgoing, u, v, sweep } as const
  if (!incoming.straight || !outgoing.straight) {
    const curveOutgoing = incoming.straight
    return {
      kind: 'line-curve',
      curveOutgoing,
      curve: curveOutgoing ? outgoing : incoming,
      line: curveOutgoing ? incoming : outgoing,
      lineOut: curveOutgoing ? { x: -u.x, y: -u.y } : v,
    } as const
  }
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

export function isRoundableCorner(kind: ReturnType<typeof classifyCorner>) {
  return kind !== 'none'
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
  const desired = Math.min(request * trimPerRadius, a.length, b.length)
  return {
    incoming: desired / a.length,
    outgoing: desired / b.length,
    fit(incomingScale: number, outgoingScale: number) {
      const trim = desired * Math.min(incomingScale, outgoingScale)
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

function curveCandidate(
  node: PathNode,
  join: Extract<ReturnType<typeof joinAt>, { kind: 'line-curve' }>,
  radius: number,
) {
  const { curve, curveOutgoing, line, lineOut } = join
  const length = Math.hypot(line.to.p.x - line.from.p.x, line.to.p.y - line.from.p.y)
  const request = Number.isFinite(radius) && radius > 0 ? radius : 0
  const solve = curveFillet(curve, curveOutgoing, lineOut)
  const desired = request > 0 ? solve(request, length, 1) : undefined
  const lineDemand = (desired?.trim ?? 0) / length
  const curveDemand = desired?.curveT ?? 0
  return {
    incoming: curveOutgoing ? lineDemand : curveDemand,
    outgoing: curveOutgoing ? curveDemand : lineDemand,
    fit(incomingScale: number, outgoingScale: number) {
      const lineScale = curveOutgoing ? incomingScale : outgoingScale
      const curveScale = curveOutgoing ? outgoingScale : incomingScale
      const solved =
        lineScale === 1 && curveScale === 1
          ? desired
          : solve(request, (desired?.trim ?? 0) * lineScale, curveDemand * curveScale)
      const localLineT = solved ? straightSourceT(solved.trim / length) : 0
      const fit = 1 - localLineT < 1 ? solved : undefined
      const lineT = fit ? localLineT : 0
      const curveT = fit?.curveT ?? 0
      return {
        arc: fit?.arc,
        incomingT: 1 - (curveOutgoing ? lineT : curveT),
        outgoingT: curveOutgoing ? curveT : lineT,
        info: fit?.info ?? {
          cornerId: node.id,
          requestedRadius: request,
          fittedRadius: 0,
          handle: node.p,
          handleDirection: { x: 0, y: 0 },
          handleDistancePerRadius: 0,
        },
      }
    },
  }
}

function cubicPairCandidate(
  node: PathNode,
  join: Extract<ReturnType<typeof joinAt>, { kind: 'curve-curve' }>,
  radius: number,
) {
  const request = Number.isFinite(radius) && radius > 0 ? radius : 0
  const { incoming, outgoing, u, v, sweep } = join
  const solve = cubicPairFillet(incoming, outgoing, u, v, sweep)
  const desired = solve(request, 1, 1)
  return {
    incoming: desired?.incoming ?? 0,
    outgoing: desired?.outgoing ?? 0,
    fit(incomingScale: number, outgoingScale: number) {
      const fit =
        !desired || (incomingScale === 1 && outgoingScale === 1)
          ? desired
          : solve(
              desired.arc.radius,
              desired.incoming * incomingScale,
              desired.outgoing * outgoingScale,
            )
      return {
        arc: fit?.arc,
        incomingT: 1 - (fit?.incoming ?? 0),
        outgoingT: fit?.outgoing ?? 0,
        info: fit
          ? { ...fit.info, requestedRadius: request }
          : {
              cornerId: node.id,
              requestedRadius: request,
              fittedRadius: 0,
              handle: node.p,
              handleDirection: { x: 0, y: 0 },
              handleDistancePerRadius: 0,
            },
      }
    },
  }
}

export function evaluateRoundedSubpath(sp: Subpath, defaultCornerRadius?: number) {
  const segments = segmentsOf(sp)
  const candidates = sp.nodes.map((node, index) => {
    const join = joinAt(node, ...adjacent(segments, sp, index))
    const radius = resolveCornerRadius(node, defaultCornerRadius)
    if (join.kind === 'line-line') return lineCandidate(node, join, radius)
    if (join.kind === 'line-curve') return curveCandidate(node, join, radius)
    if (join.kind === 'curve-curve') return cubicPairCandidate(node, join, radius)
  })
  // Use affine fractions on lines (preserving proportional line–line
  // budgeting) and source parameter intervals on cubics. Allocate from the
  // original demands simultaneously, then refit inside both caps.
  const incomingScale = candidates.map(() => 1)
  const outgoingScale = candidates.map(() => 1)
  for (const seg of segments) {
    const i = seg.index
    const j = (i + 1) % sp.nodes.length
    const sum = (candidates[i]?.outgoing ?? 0) + (candidates[j]?.incoming ?? 0)
    if (sum <= EDGE_BUDGET) continue
    const scale = EDGE_BUDGET / sum
    outgoingScale[i] = scale
    incomingScale[j] = scale
  }

  const fits = candidates.map((candidate, i) => candidate?.fit(incomingScale[i], outgoingScale[i]))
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

// A retained cubic is the exact Bézier restriction, with local parameter
// s mapping affinely to [t0,t1] on the original segment.
export function retainedSegment({ source, start, end, t0, t1 }: RetainedPiece): Segment {
  if (t0 === 0 && t1 === 1) return source
  const [c1, c2] = source.straight
    ? [start, end]
    : toBezier(source)
        .split(t0, t1)
        .points.slice(1, 3)
        .map(({ x, y }) => ({ x, y }))
  return {
    ...source,
    from: { ...source.from, p: start, hOut: source.straight ? undefined : c1 },
    to: { ...source.to, p: end, hIn: source.straight ? undefined : c2 },
    c1,
    c2,
  }
}

export function arcContainsDirection(arc: CornerArc, x: number, y: number) {
  const start = Math.atan2(arc.start.y - arc.center.y, arc.start.x - arc.center.x)
  const turn = Math.sign(arc.sweep) * (Math.atan2(y, x) - start)
  const full = 2 * Math.PI
  return (turn + full) % full <= Math.abs(arc.sweep)
}
