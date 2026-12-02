import type { Pt } from '../model'
import type { Segment } from './segments'
import type { CornerArc, CornerFit } from './rounded-path'

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
const scale = (a: Pt, s: number): Pt => ({ x: a.x * s, y: a.y * s })
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y
const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x
const left = (a: Pt): Pt => ({ x: -a.y, y: a.x })
const length = (a: Pt) => Math.hypot(a.x, a.y)
const mix = (a: Pt, b: Pt, t: number) => add(scale(a, 1 - t), scale(b, t))
const zero = { x: 0, y: 0 }

export function direction(a: Pt, b: Pt) {
  const delta = sub(b, a)
  const size = length(delta)
  if (!(size > 0 && Number.isFinite(size))) return undefined
  return { unit: { x: delta.x / size, y: delta.y / size }, length: size }
}

export function endpointDirection(seg: Segment, start: boolean) {
  const [anchor, near, far, other] = start
    ? [seg.from.p, seg.c1, seg.c2, seg.to.p]
    : [seg.to.p, seg.c2, seg.c1, seg.from.p]
  if (!direction(anchor, other)) return undefined
  for (const p of [near, far, other]) {
    if (p.x !== anchor.x || p.y !== anchor.y)
      return start ? direction(anchor, p) : direction(p, anchor)
  }
}

// Work outward from the corner in both directions, then orient the result in
// path order. At P(t), the center lies one radius along the curve normal
// toward the line and one radius from the supporting line toward the curve.
export function curveFillet(curve: Segment, curveOutgoing: boolean, lineOut: Pt) {
  const [corner, c1, c2, end] = curveOutgoing
    ? [curve.from, curve.c1, curve.c2, curve.to]
    : [curve.to, curve.c2, curve.c1, curve.from]
  const p1 = sub(c1, corner.p)
  const p2 = sub(c2, corner.p)
  const p3 = sub(end.p, corner.p)
  const [d0, d1, d2] = [p1, sub(p2, p1), sub(p3, p2)]
  const initial = endpointDirection(curve, curveOutgoing)!.unit
  const outward = curveOutgoing ? initial : scale(initial, -1)
  const side = Math.sign(cross(lineOut, outward))
  const normal = scale(left(lineOut), side)

  function candidate(t: number) {
    const a = mix(d0, d1, t)
    const next = mix(d1, d2, t)
    const b = mix(a, next, t)
    // The derivative on [0,t] lies in the convex hull of these controls.
    // Keep the entire removed prefix in a forward cone on one side of the
    // line; do not search past a hook, cusp or tangent reversal.
    for (const d of [d0, a, b]) {
      const size = length(d)
      if (size !== 0 && !(dot(d, outward) > size * 0.707 && dot(d, normal) > 0)) return
    }
    const tangent = direction(zero, b)?.unit
    if (!tangent) return
    const p = scale(add(add(d0, a), b), t)
    const sweep = Math.atan2(cross(lineOut, tangent), dot(lineOut, tangent))
    // 1+cos computed from the half angle to avoid cancellation near pi.
    const cos = Math.cos(sweep / 2)
    const radius = dot(p, normal) / (2 * cos * cos)
    // Reject a folded offset: the curve must not bend toward the center
    // more tightly than the circle at the contact point.
    const speed = length(b)
    const curvatureTimesRadius =
      (2 / 3) * (radius / speed) * cross(tangent, scale(sub(next, a), 1 / speed))
    if (!(1 + side * curvatureTimesRadius > 1e-8)) return
    const center = add(p, scale(left(tangent), -side * radius))
    const trim = dot(center, lineOut)
    if (!(radius > 0 && trim > 0 && Number.isFinite(radius) && Number.isFinite(trim))) return
    return { p, center, radius, trim, sweep }
  }

  return (request: number, maxLine: number, maxCurve: number) => {
    let lo = 0
    let hi = maxCurve
    let best: ReturnType<typeof candidate>
    // Approach from the corner rather than picking a remote offset root.
    for (let i = 1; i <= 16; i++) {
      const t = (maxCurve * i) / 16
      const fit = candidate(t)
      if (!fit || fit.radius > request || fit.trim > maxLine) {
        hi = t
        break
      }
      best = fit
      lo = t
    }
    for (let i = 0; i < 52 && lo < hi; i++) {
      const mid = (lo + hi) / 2
      if (mid === lo || mid === hi) break
      const fit = candidate(mid)
      if (fit && fit.radius <= request && fit.trim <= maxLine) {
        best = fit
        lo = mid
      } else hi = mid
    }
    if (!best) return
    const linePoint = add(corner.p, scale(lineOut, best.trim))
    const curvePoint = add(corner.p, best.p)
    const center = add(corner.p, best.center)
    const sweep = curveOutgoing ? best.sweep - side * Math.PI : side * Math.PI - best.sweep
    const [start, end] = curveOutgoing ? [linePoint, curvePoint] : [curvePoint, linePoint]
    const resolution = 8 * Number.EPSILON * Math.max(Math.abs(corner.p.x), Math.abs(corner.p.y))
    if (
      1 - lo === 1 ||
      !(Math.min(best.radius, best.trim, length(sub(end, start))) > resolution) ||
      ![start, end, center].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    )
      return
    const arc: CornerArc = {
      kind: 'arc',
      cornerId: corner.id,
      start,
      end,
      center,
      radius: best.radius,
      sweep,
    }
    const angle = Math.atan2(start.y - center.y, start.x - center.x) + sweep / 2
    const handle = add(center, scale({ x: Math.cos(angle), y: Math.sin(angle) }, best.radius))
    if (!Number.isFinite(handle.x) || !Number.isFinite(handle.y)) return
    const handleOffset = direction(corner.p, handle)
    const info: CornerFit = {
      cornerId: corner.id,
      requestedRadius: request,
      fittedRadius: best.radius,
      handle,
      handleDirection: handleOffset?.unit ?? zero,
      handleDistancePerRadius: (handleOffset?.length ?? 0) / best.radius,
    }
    return { arc, info, trim: best.trim, curveT: lo }
  }
}
