import type { Rect } from './geometry/bounds'
import type { Artboard, Pt } from './model'
import { boundsLines, snapToGrid, snapToleranceDoc, type SnapLine } from './snap'

type Board = Pick<Artboard, 'id' | 'origin' | 'size'>
export type ArtboardGuide = { axis: SnapLine['axis']; from: Pt; to: Pt }

export function snapArtboard(
  proposed: Pt,
  moving: Pick<Board, 'id' | 'size'>,
  boards: readonly Board[],
  view: Rect,
  zoom: number,
  increment: number,
  enabled: boolean,
) {
  const guides: ArtboardGuide[] = []
  if (!enabled) return { point: proposed, guides }

  const point = { x: snapToGrid(proposed.x, increment), y: snapToGrid(proposed.y, increment) }
  const offsets = boundsLines([{ x: 0, y: 0, w: moving.size, h: moving.size }])
  const best: Partial<Record<SnapLine['axis'], { delta: number; line: SnapLine; board: Board }>> =
    {}
  const tolerance = snapToleranceDoc(zoom)
  for (const board of boards) {
    const { x, y } = board.origin
    const { size } = board
    if (
      board.id === moving.id ||
      x + size <= view.x ||
      y + size <= view.y ||
      x >= view.x + view.w ||
      y >= view.y + view.h
    )
      continue
    for (const line of boundsLines([{ x, y, w: size, h: size }])) {
      const { axis } = line
      for (const offset of offsets) {
        if (offset.axis !== axis) continue
        const origin = line.value - offset.value
        const delta = Math.abs(origin - proposed[axis])
        const current = best[axis]
        if (delta > tolerance || (current && delta >= current.delta)) continue
        best[axis] = { delta, line, board }
        point[axis] = origin
      }
    }
  }

  // Span both boards using the final position after both axes have resolved.
  for (const axis of ['x', 'y'] as const) {
    const hit = best[axis]
    if (!hit) continue
    const cross = axis === 'x' ? 'y' : 'x'
    const start = Math.min(point[cross], hit.board.origin[cross])
    const end = Math.max(point[cross] + moving.size, hit.board.origin[cross] + hit.board.size)
    const { value } = hit.line
    guides.push({
      axis,
      from: axis === 'x' ? { x: value, y: start } : { x: start, y: value },
      to: axis === 'x' ? { x: value, y: end } : { x: end, y: value },
    })
  }
  return { point, guides }
}
