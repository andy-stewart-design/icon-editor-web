import { pathData } from '../serialize'
import { nearestVisiblePiece, shapeIntersectsRect } from './hit'
import { subpathBounds } from './bounds'
import { describe, expect, it } from 'vitest'
import type { PathShape, Pt, Subpath } from '../model'
import { classifyCorner, evaluateRoundedSubpath, retainedSegment } from './rounded-path'
import { evalSegment, straightSourceT, toBezier } from './segments'

function path(points: number[][], closed = false): Subpath {
  return {
    id: 'subpath',
    closed,
    nodes: points.map(([x, y, cornerRadius], index) => ({
      id: `n${index}`,
      mode: 'corner',
      p: { x, y },
      cornerRadius,
    })),
  }
}

function closePoint(actual: Pt, expected: Pt) {
  expect(actual.x).toBeCloseTo(expected.x, 10)
  expect(actual.y).toBeCloseTo(expected.y, 10)
}

describe('rounded subpaths', () => {
  it('uses the default only on eligible corners with no explicit override', () => {
    const sp = path([
      [0, 0],
      [10, 0],
      [10, 10],
    ])
    expect(evaluateRoundedSubpath(sp, 2).corners).toMatchObject([{ requestedRadius: 2 }])
    sp.nodes[1].cornerRadius = 3
    expect(evaluateRoundedSubpath(sp, 2).corners).toMatchObject([{ requestedRadius: 3 }])
    sp.nodes[1].cornerRadius = 0
    const sharp = evaluateRoundedSubpath(sp, 2)
    expect(sharp.corners).toMatchObject([{ requestedRadius: 0, fittedRadius: 0 }])
    expect(sharp.pieces.every((piece) => piece.kind === 'retained')).toBe(true)
    delete sp.nodes[1].cornerRadius
    sp.nodes[1].mode = 'smooth'
    expect(evaluateRoundedSubpath(sp, 2).corners).toEqual([])
  })

  it('classifies actual joins and reactivates a request after ineligibility', () => {
    const sp = path([
      [0, 0],
      [4, 0, 1],
      [4, 5],
    ])
    expect(sp.nodes.map((_, index) => classifyCorner(sp, index))).toEqual([
      'none',
      'line-line',
      'none',
    ])
    const original = evaluateRoundedSubpath(sp)
    expect(original.pieces.map((p) => p.kind)).toEqual(['retained', 'arc', 'retained'])
    sp.nodes[0].hOut = { x: 1, y: 2 }
    sp.nodes[2].hIn = { x: 4, y: 3 }
    expect(classifyCorner(sp, 1)).toBe('curve-curve')
    delete sp.nodes[2].hIn
    delete sp.nodes[0].hOut
    for (const mode of ['smooth', 'symmetric'] as const) {
      sp.nodes[1].mode = mode
      expect(classifyCorner(sp, 1)).toBe('none')
      expect(evaluateRoundedSubpath(sp).pieces).toHaveLength(2)
    }
    expect(sp.nodes[1].cornerRadius).toBe(1)
    sp.nodes[1].mode = 'corner'
    expect(evaluateRoundedSubpath(sp)).toEqual(original)
    for (const p of [
      [8, 0],
      [0, 0],
      [4, 0],
      [8, 1e-9],
      [0, 1e-9],
    ]) {
      sp.nodes[2].p = { x: p[0], y: p[1] }
      expect(classifyCorner(sp, 1)).toBe('none')
    }
    expect(evaluateRoundedSubpath(path([[4, 5, 1]]))).toMatchObject({
      start: { x: 4, y: 5 },
      closed: false,
      pieces: [],
      corners: [],
    })
    expect(evaluateRoundedSubpath(path([])).start).toBeUndefined()
  })

  it('budgets an acute and concave pair across the closed seam and preserves provenance', () => {
    const fixture = (scale: number) =>
      path(
        [
          [0, 0, 2],
          [4 * scale, 0],
          [4 * scale, 4 * scale],
          [2 * scale, 1 * scale, 2],
        ],
        true,
      )
    const sp = fixture(1)
    const saved = fixture(1)
    const evaluated = evaluateRoundedSubpath(sp)
    const { pieces } = evaluated
    const corners = evaluated.corners.filter((c) => c.requestedRadius > 0)
    expect(evaluateRoundedSubpath(sp)).toEqual(evaluated)
    expect(sp).toEqual(saved)
    expect(evaluated).toMatchObject({ subpathId: sp.id, closed: true, start: pieces.at(-1)?.end })
    expect(pieces.map((p) => (p.kind === 'arc' ? p.cornerId : p.source.index))).toEqual([
      0,
      1,
      2,
      'n3',
      3,
      'n0',
    ])
    for (const fit of corners) {
      expect(fit).toMatchObject({ requestedRadius: 2 })
      expect(fit.fittedRadius).toBeGreaterThan(0)
      expect(fit.fittedRadius).toBeLessThan(2)
    }
    for (const [i, piece] of pieces.entries()) {
      expect(piece.end).toEqual(pieces[(i + 1) % pieces.length].start)
      if (piece.kind === 'retained') {
        expect(piece.source.from).toBe(sp.nodes[piece.source.index])
        expect(piece.t0).toBeGreaterThanOrEqual(0)
        expect(piece.t1).toBeLessThanOrEqual(1)
        expect(piece.t0).toBeLessThan(piece.t1)
        closePoint(evalSegment(piece.source, piece.t0), piece.start)
        closePoint(evalSegment(piece.source, piece.t1), piece.end)
        const fraction = (t: number) => t * t * (3 - 2 * t)
        const midpointT = straightSourceT((fraction(piece.t0) + fraction(piece.t1)) / 2)
        closePoint(evalSegment(piece.source, midpointT), {
          x: (piece.start.x + piece.end.x) / 2,
          y: (piece.start.y + piece.end.y) / 2,
        })
        continue
      }
      expect(Math.sign(piece.sweep)).toBe(piece.cornerId === 'n0' ? 1 : -1)
      const before = pieces[i - 1]
      const after = pieces[(i + 1) % pieces.length]
      for (const [point, edge] of [
        [piece.start, before],
        [piece.end, after],
      ] as const) {
        if (edge.kind !== 'retained') throw new Error('expected retained edge')
        const dx = edge.source.to.p.x - edge.source.from.p.x
        const dy = edge.source.to.p.y - edge.source.from.p.y
        const length = Math.hypot(dx, dy)
        const sign = Math.sign(piece.sweep)
        closePoint(piece.center, {
          x: point.x - (dy / length) * sign * piece.radius,
          y: point.y + (dx / length) * sign * piece.radius,
        })
      }
      const fit = corners.find((c) => c.cornerId === piece.cornerId)!
      expect(Math.hypot(fit.handle.x - piece.center.x, fit.handle.y - piece.center.y)).toBeCloseTo(
        piece.radius,
        10,
      )
    }
    const roomier = evaluateRoundedSubpath(fixture(10))
    expect(roomier.corners.map((c) => c.fittedRadius)).toEqual([2, 0, 0, 2])
  })

  it('keeps scale-independent eligibility and falls back when a request is not representable', () => {
    for (const scale of [1e-150, 1, 1e150]) {
      const sp = path([
        [0, 0],
        [4 * scale, 0, scale],
        [4 * scale, 5 * scale],
      ])
      expect(evaluateRoundedSubpath(sp).corners[0].fittedRadius / scale).toBeCloseTo(1)
    }
    const x = 1e15
    const sp = path([
      [x - 4, x],
      [x, x, 0.001],
      [x, x + 5],
    ])
    expect(classifyCorner(sp, 1)).toBe('line-line')
    const result = evaluateRoundedSubpath(sp)
    expect(result.pieces).toHaveLength(2)
    expect(result.corners[0]).toMatchObject({
      fittedRadius: 0,
      requestedRadius: 0.001,
      handle: sp.nodes[1].p,
    })
    sp.nodes[1].cornerRadius = 0
    expect(evaluateRoundedSubpath(sp).corners[0]).toMatchObject({
      fittedRadius: 0,
      requestedRadius: 0,
      handle: sp.nodes[1].p,
    })
  })
})

it('fits a Straight node on a cubic with a coincident endpoint control, in both orders', () => {
  const sp = path([
    [0, 0],
    [10, 0],
    [7, 10],
  ])
  sp.nodes[2].hIn = { x: 8, y: 6 }
  const request = 2
  const forward = evaluateRoundedSubpath(sp, request)
  const reverse = {
    ...sp,
    nodes: [...sp.nodes].reverse().map((n) => ({ ...n, hIn: n.hOut, hOut: n.hIn })),
  }
  for (const subpath of [sp, reverse]) {
    expect(classifyCorner(subpath, 1)).toBe('line-curve')
    const { pieces } = evaluateRoundedSubpath(subpath, request)
    const [first, arc, last] = pieces
    if (first?.kind !== 'retained' || arc?.kind !== 'arc' || last?.kind !== 'retained')
      throw new Error('expected a fillet')
    expect(arc.radius).toBeCloseTo(request, 10)
    closePoint(arc.center, (forward.pieces[1] as typeof arc).center)
    for (const [piece, at] of [
      [first, 1],
      [last, 0],
    ] as const) {
      const sliced = retainedSegment(piece)
      const endpoint = at ? arc.start : arc.end
      const sourceT = at ? piece.t1 : piece.t0
      closePoint(evalSegment(piece.source, sourceT), endpoint)
      expect(Math.hypot(endpoint.x - arc.center.x, endpoint.y - arc.center.y)).toBeCloseTo(
        request,
        10,
      )
      const d = sliced.straight
        ? { x: sliced.to.p.x - sliced.from.p.x, y: sliced.to.p.y - sliced.from.p.y }
        : toBezier(sliced).derivative(at)
      const sign = Math.sign(arc.sweep)
      closePoint(
        { x: d.x / Math.hypot(d.x, d.y), y: d.y / Math.hypot(d.x, d.y) },
        {
          x: (sign * (arc.center.y - endpoint.y)) / arc.radius,
          y: (sign * (endpoint.x - arc.center.x)) / arc.radius,
        },
      )
      if (!sliced.straight) {
        const t = (piece.t0 + piece.t1) / 2
        const midpoint = evalSegment(piece.source, t)
        closePoint(evalSegment(sliced, 0.5), midpoint)
        const shape: PathShape = {
          id: 'shape',
          type: 'path',
          subpaths: [subpath],
          style: {},
          defaultCornerRadius: request,
        }
        const hit = nearestVisiblePiece(shape, midpoint)
        expect(hit?.kind).toBe('retained')
        if (hit?.kind === 'retained') expect(hit.t).toBeCloseTo(t, 3)
        const { x, y } = subpath.nodes[1].p
        expect(shapeIntersectsRect(shape, { x: x - 0.01, y: y - 0.01, w: 0.02, h: 0.02 })).toBe(
          false,
        )
        expect(subpathBounds(subpath, request)?.w).toBeLessThan(x)
        const midpointAngle =
          Math.atan2(arc.start.y - arc.center.y, arc.start.x - arc.center.x) + arc.sweep / 2
        expect(
          nearestVisiblePiece(shape, {
            x: arc.center.x + arc.radius * Math.cos(midpointAngle),
            y: arc.center.y + arc.radius * Math.sin(midpointAngle),
          }),
        ).toMatchObject({ kind: 'arc', piece: { cornerId: subpath.nodes[1].id } })
        const cubic = `C${sliced.c1.x} ${sliced.c1.y} ${sliced.c2.x} ${sliced.c2.y} ${sliced.to.p.x} ${sliced.to.p.y}`
        expect(pathData([subpath], request)).toContain(cubic)
      }
    }
  }
  expect(evaluateRoundedSubpath(sp, Number.MIN_VALUE).corners).toMatchObject([
    { requestedRadius: Number.MIN_VALUE, fittedRadius: 0 },
  ])
  sp.nodes[2].hIn = { x: 13, y: 0 }
  expect(classifyCorner(sp, 1)).toBe('none')
  sp.nodes[2].p = { ...sp.nodes[1].p }
  expect(classifyCorner(sp, 1)).toBe('none')
})

it('shares the cubic and a neighboring straight edge without overlapping trims', () => {
  const sp = path([
    [0, 20],
    [0, 0, 100],
    [20, 0, 100],
    [20, 10, 100],
    [40, 10],
  ])
  sp.nodes[1].hOut = { x: 7, y: 0.2 }
  sp.nodes[2].hIn = { x: 13, y: 0.2 }
  const outline = evaluateRoundedSubpath(sp)
  expect(evaluateRoundedSubpath(sp)).toEqual(outline)
  expect(outline.pieces.filter((p) => p.kind === 'arc')).toHaveLength(3)
  for (const piece of outline.pieces) {
    if (piece.kind === 'retained') expect(piece.t1).toBeGreaterThan(piece.t0)
  }
  const shared = outline.pieces.find((p) => p.kind === 'retained' && p.source.index === 1)
  expect(shared).toMatchObject({ t0: expect.any(Number), t1: expect.any(Number) })
  if (shared?.kind !== 'retained') throw new Error('expected shared cubic')
  expect(shared.t0).toBeGreaterThan(0)
  expect(shared.t1).toBeLessThan(1)
  expect(outline.corners.map((c) => c.requestedRadius)).toEqual([100, 100, 100])
  sp.nodes[2].cornerRadius = 0
  expect(evaluateRoundedSubpath(sp).corners[0].fittedRadius).toBeGreaterThan(
    outline.corners[0].fittedRadius,
  )
})

it('fits two cubic sides in either order and budgets their shared cubic together', () => {
  const sp = path([
    [0, 20],
    [0, 0],
    [20, 0],
    [20, 20],
  ])
  sp.nodes[1].hIn = { x: -1, y: 7 }
  sp.nodes[1].hOut = { x: 7, y: 0.2 }
  sp.nodes[2].hIn = { x: 13, y: 0.2 }
  sp.nodes[2].hOut = { x: 21, y: 7 }
  const reverse = {
    ...sp,
    nodes: [...sp.nodes].reverse().map((n) => ({ ...n, hIn: n.hOut, hOut: n.hIn })),
  }
  const saved = JSON.stringify(sp)
  for (const request of [2, 100]) {
    const forward = evaluateRoundedSubpath(sp, request)
    for (const subpath of [sp, reverse]) {
      expect(classifyCorner(subpath, 1)).toBe('curve-curve')
      const outline = evaluateRoundedSubpath(subpath, request)
      expect(evaluateRoundedSubpath(subpath, request)).toEqual(outline)
      const [first, a, shared, b, last] = outline.pieces
      if (
        first.kind !== 'retained' ||
        a.kind !== 'arc' ||
        shared.kind !== 'retained' ||
        b.kind !== 'arc' ||
        last.kind !== 'retained'
      )
        throw new Error('expected two arcs separated by a retained cubic')
      expect(shared.t0).toBeGreaterThan(0)
      expect(shared.t1).toBeLessThan(1)
      expect(shared.t1).toBeGreaterThan(shared.t0)
      for (const [before, arc, after] of [
        [first, a, shared],
        [shared, b, last],
      ] as const) {
        const match = forward.pieces.find((p) => p.kind === 'arc' && p.cornerId === arc.cornerId)
        if (match?.kind !== 'arc') throw new Error('missing corresponding arc')
        closePoint(arc.center, match.center)
        expect(arc.radius).toBeGreaterThan(0)
        if (request === 2) expect(arc.radius).toBe(2)
        else expect(arc.radius).toBeLessThan(request)
        for (const [piece, t, contact] of [
          [before, before.t1, arc.start],
          [after, after.t0, arc.end],
        ] as const) {
          closePoint(evalSegment(piece.source, t), contact)
          const d = toBezier(piece.source).derivative(t)
          const k = (Math.sign(arc.sweep) * arc.radius) / Math.hypot(d.x, d.y)
          closePoint(arc.center, { x: contact.x - k * d.y, y: contact.y + k * d.x })
        }
      }
    }
  }
  expect(JSON.stringify(sp)).toBe(saved)
  const crowded = evaluateRoundedSubpath(sp, 100)
  sp.nodes[2].cornerRadius = 0
  const released = evaluateRoundedSubpath(sp, 100)
  expect(released.corners[0].fittedRadius).toBeGreaterThan(crowded.corners[0].fittedRadius)
  expect(released.corners[0].requestedRadius).toBe(100)
  expect(released.corners[1].fittedRadius).toBe(0)
})

it('keeps an unrepresentable curved request sharp and excludes a smooth Free join', () => {
  const x = 1e15
  const sp = path([
    [x - 20, x],
    [x, x, 0.001],
    [x, x + 20],
  ])
  sp.nodes[1].hIn = { x: x - 7, y: x - 1 }
  sp.nodes[1].hOut = { x: x + 1, y: x + 7 }
  expect(classifyCorner(sp, 1)).toBe('curve-curve')
  const unfit = evaluateRoundedSubpath(sp)
  expect(unfit.corners).toMatchObject([{ requestedRadius: 0.001, fittedRadius: 0 }])
  expect(unfit.pieces).toMatchObject([
    { kind: 'retained', start: sp.nodes[0].p, end: sp.nodes[1].p, t0: 0, t1: 1 },
    { kind: 'retained', start: sp.nodes[1].p, end: sp.nodes[2].p, t0: 0, t1: 1 },
  ])
  sp.nodes[1].hOut = { x: x + 7, y: x + 1 }
  expect(classifyCorner(sp, 1)).toBe('none')
  expect(evaluateRoundedSubpath(sp, 10).corners).toEqual([])
  expect(sp.nodes[1].cornerRadius).toBe(0.001)
})

it('clamps an isolated cubic pair without snapping back as the requested radius increases', () => {
  const sp = path([
    [24.3, -9.2],
    [38, -27],
    [48.7, -9.2],
  ])
  sp.nodes[1].hIn = { x: 26.3, y: -17.9 }
  sp.nodes[1].hOut = { x: 52.2, y: -15.3 }
  let previous = [0, 0, 0]
  for (const request of [...Array.from({ length: 81 }, (_, i) => 8 + i / 10), 100, 1000]) {
    const { pieces } = evaluateRoundedSubpath(sp, request)
    const [before, arc, after] = pieces
    if (before?.kind !== 'retained' || arc?.kind !== 'arc' || after?.kind !== 'retained')
      throw new Error(`missing fillet at ${request}`)
    const fit = [arc.radius, 1 - before.t1, after.t0]
    fit.forEach((value, i) =>
      expect(value + 1e-10, `request ${request}`).toBeGreaterThanOrEqual(previous[i]),
    )
    expect(arc.radius).toBeLessThanOrEqual(request)
    if (request <= 11.4) expect(arc.radius).toBe(request)
    if (request >= 100) expect(fit).toEqual(previous)
    for (const [piece, t, contact] of [
      [before, before.t1, arc.start],
      [after, after.t0, arc.end],
    ] as const) {
      closePoint(evalSegment(piece.source, t), contact)
      const d = toBezier(piece.source).derivative(t)
      const k = (Math.sign(arc.sweep) * arc.radius) / Math.hypot(d.x, d.y)
      closePoint(arc.center, { x: contact.x - k * d.y, y: contact.y + k * d.x })
    }
    previous = fit
  }
})
