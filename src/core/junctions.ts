import type { NodeRef } from './history'
import type { PathShape, Subpath } from './model'

// Expand anchor movement, not selection: handles and topology still belong to individual nodes.
export function junctionMoveRefs(
  shapes: readonly PathShape[],
  refs: readonly NodeRef[],
): NodeRef[] {
  const out = [...refs]
  for (const shape of shapes) {
    const picked = refs.filter((ref) => ref.shapeId === shape.id)
    if (!picked.length) continue
    const groups = new Set<string>()
    for (const ref of picked) {
      const id = shape.subpaths
        .find((sp) => sp.id === ref.subpathId)
        ?.nodes.find((node) => node.id === ref.nodeId)?.junctionId
      if (id !== undefined) groups.add(id)
    }
    if (!groups.size) continue
    for (const sp of shape.subpaths) {
      for (const node of sp.nodes) {
        if (node.junctionId !== undefined && groups.has(node.junctionId))
          out.push({ shapeId: shape.id, subpathId: sp.id, nodeId: node.id })
      }
    }
  }
  return out // consumers build sets, so explicitly selected aliases still move only once
}

// Removing a contour member doesn't disconnect the other surviving members.
export function pruneJunctions(subpaths: Subpath[]): Subpath[] {
  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const { nodes } of subpaths) {
    for (const { junctionId } of nodes) {
      if (junctionId === undefined) continue
      if (seen.has(junctionId)) shared.add(junctionId)
      seen.add(junctionId)
    }
  }
  if (seen.size === shared.size) return subpaths
  const orphan = (id?: string) => id !== undefined && !shared.has(id)
  return subpaths.map((sp) =>
    sp.nodes.some((node) => orphan(node.junctionId))
      ? {
          ...sp,
          nodes: sp.nodes.map((node) => {
            if (!orphan(node.junctionId)) return node
            const next = { ...node }
            delete next.junctionId
            return next
          }),
        }
      : sp,
  )
}
