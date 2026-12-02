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

// Parameterize each cubic outward from the join, with the anchor as origin.
function cubicSide(seg: Segment, outgoing: boolean, outward: Pt) {
  const [anchor, near, far, end] = outgoing
    ? [seg.from.p, seg.c1, seg.c2, seg.to.p]
    : [seg.to.p, seg.c2, seg.c1, seg.from.p]
  const p2 = sub(far, anchor)
  const d0 = sub(near, anchor)
  const d1 = sub(p2, d0)
  const d2 = sub(sub(end, anchor), p2)
  return (t: number) => {
    const a = mix(d0, d1, t)
    const next = mix(d1, d2, t)
    const b = mix(a, next, t)
    // Reject prefixes that could turn back, pass a cusp, or reach a remote
    // branch. These are the derivative controls of the entire trimmed prefix.
    for (const d of [d0, a, b]) {
      const size = length(d)
      if (size !== 0 && !(dot(d, outward) > size * 0.707)) return
    }
    const velocity = direction(zero, b)
    if (!velocity) return
    return { p: scale(add(add(d0, a), b), t), velocity, delta: sub(next, a) }
  }
}

export function cubicPairFillet(incoming: Segment, outgoing: Segment, u: Pt, v: Pt, sweep: number) {
  const corner = incoming.to
  const sign = Math.sign(sweep)
  const trimPerRadius = Math.tan(Math.abs(sweep) / 2)
  const sides = [cubicSide(incoming, false, scale(u, -1)), cubicSide(outgoing, true, v)] as const
  const resolution = 16 * Number.EPSILON * Math.max(Math.abs(corner.p.x), Math.abs(corner.p.y))
  return (request: number, maxIn: number, maxOut: number) => {
    if (!(request > resolution && maxIn > 0 && maxOut > 0)) return
    // Find a conservative local parameter box, also bounded by the shared
    // budget. A valid derivative cone on a prefix implies it on its subprefixes.
    const caps = [maxIn, maxOut].map((cap, i) => {
      if (sides[i](cap)) return cap
      let lo = 0
      let hi = cap
      for (let j = 0; j < 24; j++) {
        const mid = (lo + hi) / 2
        if (sides[i](mid)) lo = mid
        else hi = mid
      }
      return lo
    })
    const reach = caps.map((t, i) => length(sides[i](t)?.p ?? zero))
    const limit = 2 * (Math.min(...reach) / trimPerRadius)
    const target = Math.min(request, limit)
    if (!(target > resolution)) return

    // Solve equality of the two signed normal offsets in units of radius.
    function solve(radius: number, previous?: { incoming: number; outgoing: number }) {
      const offsetAt = (t: number, i: number) => {
        const sample = sides[i](t)
        if (!sample || !(t > 0 && t <= caps[i])) return
        const { p, velocity, delta } = sample
        const { unit, length: speed } = velocity
        const side = i === 0 ? -sign : sign
        const factor =
          1 -
          (2 / 3) *
            side *
            (radius / speed) *
            cross(unit, { x: delta.x / speed, y: delta.y / speed })
        // Do not use a folded normal offset or a stationary contact.
        if (!(factor > 1e-8 && Number.isFinite(factor))) return
        const center = add({ x: p.x / radius, y: p.y / radius }, scale(left(unit), side))
        return { p, center, unit, speed: 3 * (speed / radius) * factor }
      }
      const floor = previous ? [previous.incoming, previous.outgoing] : [0, 0]
      let ts = previous
        ? floor
        : caps.map((cap, i) => {
            let lo = 0
            let hi = cap
            const distance = Math.min(radius * trimPerRadius, reach[i])
            for (let j = 0; j < 52; j++) {
              const mid = (lo + hi) / 2
              if (length(sides[i](mid)?.p ?? zero) < distance) lo = mid
              else hi = mid
            }
            return hi
          })
      let a = offsetAt(ts[0], 0)
      let b = offsetAt(ts[1], 1)
      for (let iteration = 0; iteration < 20 && a && b; iteration++) {
        const error = sub(a.center, b.center)
        const norm = length(error)
        const tangent = scale(a.unit, -1)
        const turn = Math.atan2(cross(tangent, b.unit), dot(tangent, b.unit))
        if (norm <= 1e-12) {
          if (!(sign * turn > 1e-7 && Math.abs(turn) < Math.PI - 1e-7 && 1 - ts[0] < 1)) break
          const start = add(corner.p, a.p)
          const end = add(corner.p, b.p)
          const center = add(corner.p, scale(a.center, radius))
          const angle = Math.atan2(-sign * tangent.x, sign * tangent.y) + turn / 2
          const handle = add(center, scale({ x: Math.cos(angle), y: Math.sin(angle) }, radius))
          if (
            !(Math.min(length(a.p), length(b.p), length(sub(end, start))) > resolution) ||
            ![start, end, center, handle].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
          )
            break
          // Validate the normals again after translating back; adding a large
          // document origin can quantize an otherwise valid local circle.
          if (
            ![
              [start, tangent],
              [end, b.unit],
            ].every(([point, unit]) => {
              const d = sub(center, point)
              return (
                length(sub({ x: d.x / radius, y: d.y / radius }, scale(left(unit), sign))) <= 1e-7
              )
            })
          )
            break
          const offset = direction(corner.p, handle)
          return {
            incoming: ts[0],
            outgoing: ts[1],
            arc: {
              kind: 'arc',
              cornerId: corner.id,
              start,
              end,
              center,
              radius,
              sweep: turn,
            } satisfies CornerArc,
            info: {
              cornerId: corner.id,
              requestedRadius: request,
              fittedRadius: radius,
              handle,
              handleDirection: offset?.unit ?? zero,
              handleDistancePerRadius: (offset?.length ?? 0) / radius,
            } satisfies CornerFit,
          }
        }
        const det = cross(a.unit, b.unit)
        if (!(Math.abs(det) > 1e-8 && a.speed > 0 && b.speed > 0)) break
        const dt = [-cross(error, b.unit) / det / a.speed, cross(a.unit, error) / det / b.speed]
        let improved = false
        for (let step = 1; step >= 1 / 128; step /= 2) {
          const next = ts.map((t, i) => t + step * dt[i])
          if (next.some((t, i) => t < floor[i])) continue
          const na = offsetAt(next[0], 0)
          const nb = offsetAt(next[1], 1)
          if (!na || !nb || !(length(sub(na.center, nb.center)) < norm)) continue
          ts = next
          a = na
          b = nb
          improved = true
          break
        }
        if (!improved) break
      }
    }

    // Start near the join and grow along the same branch. Checkpoints are
    // based on the geometry, not fractions of the slider request. If the
    // next step leaves the safe branch, narrow that interval from below.
    let lo = 0
    let best: ReturnType<typeof solve>
    let next = Math.min(limit, Math.max(2 * resolution, limit / 1024))
    for (let i = 0; i < 40; i++) {
      if (target < next) {
        const exact = solve(target, best)
        if (exact) return exact
      } else {
        const fit = solve(next, best)
        if (!fit) break
        best = fit
        lo = next
        if (next === target) return best
        next = Math.min(limit, next * 1.25)
        continue
      }
      break
    }
    // Refine the same checkpoint interval for oversized requests so the
    // plateau doesn't depend on the request. Keep a seed below the target
    // in case a smaller continuation step lets us reach it after all.
    let lower = best
    let hi = next
    for (let i = 0; i < 40; i++) {
      const mid = lo + (hi - lo) / 2
      if (!(mid > Math.max(lo, resolution) && mid < hi)) break
      const fit = solve(mid, best)
      if (fit) {
        best = fit
        lo = mid
        if (mid <= target) lower = fit
      } else hi = mid
    }
    if (lo <= target) return best
    return solve(target, lower) ?? lower
  }
}
