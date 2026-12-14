import type { Command } from '../commands'
import type { Selection } from '../history'
import type { BoardContent, PathShape, StrokeDefaults } from '../model'

const strokeFields = [
  'strokeWidth',
  'linecap',
  'linejoin',
] as const satisfies readonly (keyof StrokeDefaults)[]

// Keep independent contours in stacking order; this doesn't join endpoints or perform a Boolean operation.
export function combinePaths(doc: BoardContent, selection: Selection): Command | undefined {
  const selected = new Set(selection.shapeIds)
  const paths = doc.shapes.filter((shape) => selected.has(shape.id))
  const top = paths.at(-1)
  if (!top || paths.length < 2 || new Set(paths.map(({ id }) => id)).size !== paths.length) return
  if (
    paths.some((path) =>
      strokeFields.some(
        (field) => (path.style[field] ?? doc[field]) !== (top.style[field] ?? doc[field]),
      ),
    )
  )
    return

  // Reserve even the IDs of contours not yet visited so only repeats are renamed.
  const reserved = new Set(paths.flatMap((path) => path.subpaths.map(({ id }) => id)))
  const nextSuffix = new Map<string, number>()
  const contourId = (id: string) => {
    let suffix = nextSuffix.get(id)
    if (suffix === undefined) {
      nextSuffix.set(id, 2)
      return id
    }
    while (reserved.has(`${id}-${suffix}`)) suffix++
    const next = `${id}-${suffix}`
    nextSuffix.set(id, suffix + 1)
    reserved.add(next)
    return next
  }

  // Keep the topmost shape's style and radius default. Override inherited radii only where they'd change.
  const defaultRadius = top.defaultCornerRadius ?? 0
  const combined: PathShape = {
    ...top,
    subpaths: paths.flatMap((path) => {
      const radius = path.defaultCornerRadius ?? 0
      return path.subpaths.map((subpath) => {
        const id = contourId(subpath.id)
        if (radius === defaultRadius) return id === subpath.id ? subpath : { ...subpath, id }
        return {
          ...subpath,
          id,
          nodes: subpath.nodes.map((node) =>
            node.cornerRadius === undefined ? { ...node, cornerRadius: radius } : node,
          ),
        }
      })
    }),
  }
  return {
    label: 'Combine Paths',
    recipe: (board) => {
      board.shapes = board.shapes.flatMap((shape) =>
        shape.id === top.id ? [combined] : selected.has(shape.id) ? [] : [shape],
      )
    },
    selectionAfter: { shapeIds: [combined.id], nodes: [] },
  }
}
