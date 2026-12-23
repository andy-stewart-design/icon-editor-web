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

  // Reserve even IDs not yet visited so only repeats are renamed.
  const contourId = uniqueIds(paths.flatMap((path) => path.subpaths.map(({ id }) => id)))
  const junctionId = uniqueIds(
    paths.flatMap((path) =>
      path.subpaths.flatMap((sp) =>
        sp.nodes.flatMap((node) => (node.junctionId === undefined ? [] : [node.junctionId])),
      ),
    ),
  )

  // Keep the topmost shape's style and radius default. Override inherited radii only where they'd change.
  const defaultRadius = top.defaultCornerRadius ?? 0
  const combined: PathShape = {
    ...top,
    subpaths: paths.flatMap((path) => {
      const radius = path.defaultCornerRadius ?? 0
      const remapped = new Map<string, string>()
      return path.subpaths.map((subpath) => {
        const id = contourId(subpath.id)
        const nodes = subpath.nodes.map((node) => {
          const old = node.junctionId
          const link = old === undefined ? undefined : (remapped.get(old) ?? junctionId(old))
          if (old !== undefined && link !== undefined) remapped.set(old, link)
          const inherit = radius !== defaultRadius && node.cornerRadius === undefined
          if (!inherit && link === old) return node
          return {
            ...node,
            ...(inherit && { cornerRadius: radius }),
            ...(link !== old && { junctionId: link }),
          }
        })
        if (nodes.some((node, i) => node !== subpath.nodes[i])) return { ...subpath, id, nodes }
        return id === subpath.id ? subpath : { ...subpath, id }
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

function uniqueIds(ids: string[]) {
  const reserved = new Set(ids)
  const nextSuffix = new Map<string, number>()
  return (id: string) => {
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
}
