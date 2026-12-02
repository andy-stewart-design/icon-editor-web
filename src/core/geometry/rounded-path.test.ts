import { describe, expect, it } from 'vitest'
import type { Pt, Subpath } from '../model'
import { classifyCorner, evaluateRoundedSubpath } from './rounded-path'
import { evalSegment, straightSourceT } from './segments'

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
    expect(classifyCorner(sp, 1)).toBe('unsupported-curve')
    expect(evaluateRoundedSubpath(sp).pieces[0]).toMatchObject({
      kind: 'retained',
      t0: 0,
      t1: 1,
      source: { straight: false, c1: { x: 1, y: 2 } },
    })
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
