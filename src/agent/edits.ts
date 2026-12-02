import { z } from 'zod'
import type { Command } from '../core/commands'
import { makeEllipse, makeLine, makeRect } from '../core/geometry/shapes'
import { newId } from '../core/ids'
import type { Artboard, PathShape, Pt, Style, Subpath } from '../core/model'
import { ARTBOARD_MAX, ARTBOARD_MIN } from '../core/validation'

const id = z.string().min(1).max(256)
const name = z.string().max(80).trim().min(1)
const target = { boardId: id, revision: id }
export const createArtboardInput = z.strictObject({
  name,
  size: z.number().int().min(ARTBOARD_MIN).max(ARTBOARD_MAX),
})
export const duplicateArtboardInput = z.strictObject({ ...target, name: name.optional() })

// Board-local values can extend beyond the artboard. Handles are absolute, not offsets.
const coord = z.number().min(-4096).max(4096)
const extent = z.number().min(0).max(4096)
const point = z.strictObject({ x: coord, y: coord })
const path = z
  .array(
    z.strictObject({
      closed: z.boolean(),
      nodes: z
        .array(
          z.strictObject({
            p: point,
            hIn: point.optional(),
            hOut: point.optional(),
            mode: z.enum(['corner', 'smooth', 'symmetric']).default('corner'),
          }),
        )
        .min(2)
        .max(64),
    }),
  )
  .min(1)
  .max(4)
const stroke = z.strictObject({
  strokeWidth: z.number().positive().max(256).nullish(),
  linecap: z.enum(['butt', 'round', 'square']).nullish(),
  linejoin: z.enum(['miter', 'round', 'bevel']).nullish(),
})
const style = { stroke: stroke.optional() }
const edit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('line'), from: point, to: point, ...style }),
  z.strictObject({
    kind: z.literal('rectangle'),
    x: coord,
    y: coord,
    width: extent,
    height: extent,
    radius: extent.optional(),
    ...style,
  }),
  z.strictObject({ kind: z.literal('ellipse'), center: point, rx: extent, ry: extent, ...style }),
  z.strictObject({ kind: z.literal('path'), subpaths: path, ...style }),
  z.strictObject({ kind: z.literal('replace-path'), pathId: id, subpaths: path }),
  z.strictObject({ kind: z.literal('set-stroke'), pathId: id, stroke }),
  z.strictObject({ kind: z.literal('remove'), pathId: id }),
])
// The bridge advertises structural checks; the controller also enforces the aggregate budget.
export const applyEditsToolInput = z.strictObject({ ...target, edits: z.array(edit).max(32) })
export const applyEditsInput = applyEditsToolInput.refine(
  ({ edits }) =>
    edits.reduce(
      (total, op) =>
        total +
        ('subpaths' in op ? op.subpaths.reduce((nodes, sub) => nodes + sub.nodes.length, 0) : 0),
      0,
    ) <= 256,
  'A batch may supply at most 256 path nodes',
)

// Missing fields leave overrides alone; null resets a field to the artboard default.
function patchStroke(original: Style, patch: z.output<typeof stroke>) {
  const result = { ...original }
  const { strokeWidth, linecap, linejoin } = patch
  if (strokeWidth === null) delete result.strokeWidth
  else if (strokeWidth !== undefined) result.strokeWidth = strokeWidth
  if (linecap === null) delete result.linecap
  else if (linecap !== undefined) result.linecap = linecap
  if (linejoin === null) delete result.linejoin
  else if (linejoin !== undefined) result.linejoin = linejoin
  return result
}

const samePoint = (a?: Pt, b?: Pt) => a?.x === b?.x && a?.y === b?.y
function sameGeometry(a: Subpath[], b: z.output<typeof path>) {
  return (
    a.length === b.length &&
    a.every((sub, i) => {
      const other = b[i]
      return (
        sub.closed === other.closed &&
        sub.nodes.length === other.nodes.length &&
        sub.nodes.every(({ p, hIn, hOut, mode }, j) => {
          const n = other.nodes[j]
          return (
            mode === n.mode && samePoint(p, n.p) && samePoint(hIn, n.hIn) && samePoint(hOut, n.hOut)
          )
        })
      )
    })
  )
}

const allocatePath = (subpaths: z.output<typeof path>): Subpath[] =>
  subpaths.map(({ closed, nodes }) => ({
    id: newId(),
    closed,
    nodes: nodes.map((node) => ({ ...node, id: newId() })),
  }))

function addPath(op: Exclude<z.output<typeof edit>, { pathId: string }>): PathShape | null {
  switch (op.kind) {
    case 'line':
      return makeLine(op.from, op.to)
    case 'rectangle':
      return makeRect(op.x, op.y, op.width, op.height, op.radius)
    case 'ellipse':
      return makeEllipse(op.center.x, op.center.y, op.rx, op.ry)
    case 'path':
      return { id: newId(), type: 'path', subpaths: allocatePath(op.subpaths), style: {} }
  }
}

export function prepareEdits(board: Artboard, edits: z.output<typeof applyEditsInput>['edits']) {
  const shapes = [...board.shapes]
  const indices = new Map<string, number>()
  shapes.forEach(({ id }, i) => indices.set(id, indices.has(id) ? -1 : i))
  const removed = new Set<number>()
  const added: string[] = []
  for (const op of edits) {
    if (!('pathId' in op)) {
      const shape = addPath(op)
      if (shape) {
        if (op.stroke) shape.style = patchStroke(shape.style, op.stroke)
        shapes.push(shape)
        added.push(shape.id)
      }
      continue
    }
    const i = indices.get(op.pathId)
    if (i === undefined || i < 0 || removed.has(i)) return { status: 'missing-path' } as const
    const shape = shapes[i]
    if (op.kind === 'remove') removed.add(i)
    else if (op.kind === 'set-stroke')
      shapes[i] = { ...shape, style: patchStroke(shape.style, op.stroke) }
    else if (!sameGeometry(shape.subpaths, op.subpaths)) {
      const original = board.shapes[i].subpaths
      const subpaths = sameGeometry(original, op.subpaths) ? original : allocatePath(op.subpaths)
      shapes[i] = { ...shape, subpaths }
    }
  }
  const changed =
    removed.size > 0 ||
    added.length > 0 ||
    shapes.some((shape, i) => {
      const original = board.shapes[i]
      return (
        shape !== original &&
        (shape.subpaths !== original.subpaths ||
          shape.style.strokeWidth !== original.style.strokeWidth ||
          shape.style.linecap !== original.style.linecap ||
          shape.style.linejoin !== original.style.linejoin)
      )
    })
  if (!changed) return { status: 'unchanged' } as const
  const command: Command = {
    label: 'Apply agent edits',
    recipe: (_, draft) => {
      const target = draft.boards.find(({ id }) => id === board.id)
      if (target) target.shapes = shapes.filter((_, i) => !removed.has(i))
    },
  }
  return { status: 'changed', command, added } as const
}
