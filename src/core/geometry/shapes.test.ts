import { describe, expect, it } from 'vitest'
import type { PathShape, Pt } from '../model'
import { evaluateRoundedSubpath } from './rounded-path'
import { sampleSegment, segmentsOf } from './segments'
import { constrainAngle45, makeEllipse, makeRect } from './shapes'

const subpath = (s: PathShape) => s.subpaths[0]
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)

describe('makeRect (AC7)', () => {
  it('keeps four source anchors and fits oversized requests in the evaluated outline', () => {
    const shape = makeRect(0, 0, 10, 6, 5)
    if (!shape) throw new Error('expected a shape')
    const sp = subpath(shape)
    expect(sp.closed).toBe(true)
    expect(sp.nodes).toEqual(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 6 },
        { x: 0, y: 6 },
      ].map((p) => ({ id: expect.any(String), p, mode: 'corner', cornerRadius: 5 })),
    )
    const evaluated = evaluateRoundedSubpath(sp)
    const arcs = evaluated.pieces.filter((piece) => piece.kind === 'arc')
    expect(arcs).toHaveLength(4)
    for (const arc of arcs) {
      expect(arc.radius).toBeCloseTo(3)
      expect(arc.sweep).toBeCloseTo(Math.PI / 2)
    }
    expect(evaluated.start?.x).toBeCloseTo(3)
    expect(evaluated.start?.y).toBe(0)
  })
})

describe('makeEllipse (AC17)', () => {
  it('r = 8 circle has 4 smooth nodes and radial error under 0.1% at 64 samples per segment', () => {
    const shape = makeEllipse(12, 12, 8, 8)
    if (!shape) throw new Error('expected a shape')
    const { nodes } = subpath(shape)
    expect(nodes).toHaveLength(4)
    expect(nodes.every((n) => n.mode === 'smooth')).toBe(true)

    const centre = { x: 12, y: 12 }
    for (const seg of segmentsOf(subpath(shape))) {
      for (const p of sampleSegment(seg, 64)) {
        expect(Math.abs(dist(p, centre) - 8) / 8).toBeLessThan(0.001)
      }
    }
  })
})

describe('generated ids', () => {
  it('gives the shape, its subpath and every node a distinct non-empty id', () => {
    const shape = makeRect(0, 0, 10, 6, 2)
    if (!shape) throw new Error('expected a shape')
    const ids = [shape.id, shape.subpaths[0].id, ...shape.subpaths[0].nodes.map((n) => n.id)]
    expect(ids.every((id) => id.length > 0)).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('constrainAngle45 (AC13 math)', () => {
  it('snaps a 40° drag to exactly 45° and keeps its length', () => {
    const anchor = { x: 0, y: 0 }
    const p = { x: 10 * Math.cos(Math.PI * (40 / 180)), y: 10 * Math.sin(Math.PI * (40 / 180)) }
    const out = constrainAngle45(anchor, p)
    expect(out.x).toBeCloseTo(10 * Math.SQRT1_2, 12)
    expect(out.y).toBeCloseTo(10 * Math.SQRT1_2, 12)
  })
})
