import { original } from 'immer'
import type { Command, Recipe } from '../commands'
import {
  breakAtNodes,
  cutSegmentAt,
  deleteNodes,
  insertNodeAt,
  moveAnchor,
  moveHandle,
  retractHandles,
  setNodeMode,
} from '../geometry/nodes'
import { classifyCorner, isRoundableCorner, resolveCornerRadius } from '../geometry/rounded-path'
import { isValidCornerRadius } from '../validation'
import { resolveSegment, withoutSegment, type NodeRef, type Selection } from '../history'
import { junctionMoveRefs, pruneJunctions } from '../junctions'
import type { BoardContent, PathNode, PathShape, Pt, Subpath } from '../model'

// Node commands. Each one is a single history entry. Recipes act on the node refs in the selection; a ref that no
// longer exists is skipped. Recipes work on plain copies of the nodes (see plainNode), never on immer drafts, so the
// same recipe can run again from a transaction base during a drag.
// Selection rule: node commands keep selection.shapeIds as they are, and set selection.nodes as described per command.

export type NodePanelMode = 'straight' | 'free' | 'smooth' | 'symmetric'

// A node ref resolved against the doc.
export type ResolvedNode = { ref: NodeRef; shape: PathShape; subpath: Subpath; node: PathNode }

// Panel state for the selected nodes. x and y are 'mixed' when the selected nodes differ on that axis.
// mode is the derived display mode of each node (see nodePanelMode), or 'mixed' when they differ.
export type NodePanelState = {
  count: number
  x: number | 'mixed'
  y: number | 'mixed'
  mode: NodePanelMode | 'mixed'
  hasCornerRadiusOverride: boolean
  cornerRadius: number | 'mixed' | undefined
}

const EPS = 1e-6

const plainPt = (p: Pt): Pt => ({ x: p.x, y: p.y })

// Deep copy of a node, so pure geometry functions and immer drafts never mix.
export function plainNode(n: PathNode): PathNode {
  const out: PathNode = { id: n.id, p: plainPt(n.p), mode: n.mode }
  if (n.junctionId !== undefined) out.junctionId = n.junctionId
  if (n.hIn) out.hIn = plainPt(n.hIn)
  if (n.hOut) out.hOut = plainPt(n.hOut)
  if (n.cornerRadius !== undefined) out.cornerRadius = n.cornerRadius
  return out
}

const plainSubpath = (sp: Subpath): Subpath => ({
  id: sp.id,
  closed: sp.closed,
  nodes: sp.nodes.map(plainNode),
})

// Structural equality for plain JSON-like values, independent of key order.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  const ka = Object.keys(ra)
  if (ka.length !== Object.keys(rb).length) return false
  return ka.every((k) => sameValue(ra[k], rb[k]))
}

// Groups the refs by shape and subpath, then applies f to each subpath that holds one of them. f gets a plain copy
// and returns the new subpath. A subpath is replaced only when its content changed, so a no-op edit keeps the doc
// reference and records no history entry.
function editSubpaths(
  refs: readonly NodeRef[],
  f: (sp: Subpath, nodeIds: ReadonlySet<string>) => Subpath,
  moveJunctions = false,
): Recipe {
  return (doc) => {
    const wanted = new Map<string, Set<string>>()
    for (const r of moveJunctions ? junctionMoveRefs(doc.shapes, refs) : refs) {
      const key = `${r.shapeId}\u0000${r.subpathId}`
      const set = wanted.get(key) ?? new Set<string>()
      set.add(r.nodeId)
      wanted.set(key, set)
    }
    for (const shape of doc.shapes) {
      shape.subpaths.forEach((sp, i) => {
        const ids = wanted.get(`${shape.id}\u0000${sp.id}`)
        if (!ids) return
        const before = plainSubpath(sp)
        const after = f(before, ids)
        if (!sameValue(before, after)) shape.subpaths[i] = after
      })
    }
  }
}

// Sets the anchor and handles of each listed node to the given anchor. Handles follow (see moveAnchor).
function moveNodesWith(
  sp: Subpath,
  ids: ReadonlySet<string>,
  target: (n: PathNode) => Pt,
): Subpath {
  return { ...sp, nodes: sp.nodes.map((n) => (ids.has(n.id) ? moveAnchor(n, target(n)) : n)) }
}

function moveAnchors(refs: readonly NodeRef[], target: (n: PathNode) => Pt): Recipe {
  return editSubpaths(refs, (sp, ids) => moveNodesWith(sp, ids, target), true)
}

// Translates each listed node by (dx, dy) relative to the doc the recipe is applied to. Handles move with the anchor.
export function moveNodesRecipe(refs: readonly NodeRef[], dx: number, dy: number): Recipe {
  if (dx === 0 && dy === 0) return () => {}
  return moveAnchors(refs, (n) => ({ x: n.p.x + dx, y: n.p.y + dy }))
}

// Moves one handle of a node to pt. The node's mode is applied to the opposite handle (see moveHandle).
export function setNodeHandleRecipe(
  ref: NodeRef,
  which: 'in' | 'out',
  pt: Pt,
  modeBasis?: PathNode,
): Recipe {
  return editSubpaths([ref], (sp, ids) => ({
    ...sp,
    nodes: sp.nodes.map((n) => (ids.has(n.id) ? moveHandle(modeBasis ?? n, which, pt) : n)),
  }))
}

// Translates the selected nodes by (dx, dy). One entry. Used by nudging in node mode.
export function translateNodes(
  sel: Selection,
  dx: number,
  dy: number,
  label = 'Move nodes',
): Command {
  return { label, recipe: moveNodesRecipe(sel.nodes, dx, dy), selectionAfter: sel }
}

// Sets the X and/or Y of every selected node to the given value. An omitted axis keeps each node's own value, so
// with several nodes selected, X = 5 puts all of them at x = 5 and leaves their Y values alone. Handles follow.
export function setNodePosition(sel: Selection, pos: { x?: number; y?: number }): Command {
  return {
    label: 'Set node position',
    recipe: moveAnchors(sel.nodes, (n) => ({ x: pos.x ?? n.p.x, y: pos.y ?? n.p.y })),
    selectionAfter: sel,
  }
}

// Edit only eligible nodes, evaluating the recipe's current source geometry.
function editCornerRadius(refs: readonly NodeRef[], radius: number | undefined): Recipe {
  return editSubpaths(refs, (sp, ids) => ({
    ...sp,
    nodes: sp.nodes.map((node, index) => {
      if (
        !ids.has(node.id) ||
        node.cornerRadius === radius ||
        !isRoundableCorner(classifyCorner(sp, index))
      )
        return node
      const next = { ...node }
      if (radius === undefined) delete next.cornerRadius
      else next.cornerRadius = radius
      return next
    }),
  }))
}

export function setCornerRadiusRecipe(refs: readonly NodeRef[], radius: number): Recipe {
  return isValidCornerRadius(radius) ? editCornerRadius(refs, radius) : () => {}
}

export function resetSelectedCornerRadius(sel: Selection): Command {
  return {
    label: 'Reset node corner radius',
    recipe: editCornerRadius(sel.nodes, undefined),
    selectionAfter: sel,
  }
}

export function setSelectedCornerRadius(sel: Selection, radius: number): Command {
  return {
    label: 'Set corner radius',
    recipe: setCornerRadiusRecipe(sel.nodes, radius),
    selectionAfter: sel,
  }
}

// Sets the panel mode of every selected node. The panel's four modes map to stored modes like this:
// - straight: mode corner with both handles removed.
// - free: mode corner. A node showing as straight (no real handles) gets handles first, the same ones smooth would
//   create, so Free does something visible; a node that already has handles keeps them untouched.
// - smooth and symmetric: setNodeMode, which creates handles on a handle-less node and aligns existing ones.
export function setSelectedNodesMode(sel: Selection, mode: NodePanelMode): Command {
  return {
    label: 'Set node mode',
    recipe: editSubpaths(sel.nodes, (sp, ids) => {
      let out = sp
      for (const id of ids) {
        if (mode === 'smooth' || mode === 'symmetric') {
          out = setNodeMode(out, id, mode)
        } else {
          if (mode === 'free') {
            const cur = out.nodes.find((n) => n.id === id)
            if (cur && nodePanelMode(cur) === 'straight') {
              out = setNodeMode(
                { ...out, nodes: out.nodes.map((n) => (n.id === id ? retractHandles(n) : n)) },
                id,
                'smooth',
              )
            }
          }
          out = {
            ...out,
            nodes: out.nodes.map((n) =>
              n.id !== id
                ? n
                : mode === 'straight'
                  ? { ...retractHandles(n), mode: 'corner' }
                  : { ...n, mode: 'corner' },
            ),
          }
        }
      }
      return out
    }),
    selectionAfter: sel,
  }
}

// Inserts a node on segment segIndex of the subpath at parameter t, shape preserved (see insertNodeAt). The new node
// is selected (selectionAfter.nodes). An invalid segment or t leaves the doc unchanged and selects nothing new.
export function insertNode(
  doc: BoardContent,
  sel: Selection,
  at: { shapeId: string; subpathId: string; segIndex: number; t: number },
): Command {
  const shape = doc.shapes.find((s) => s.id === at.shapeId)
  const sp = shape?.subpaths.find((x) => x.id === at.subpathId)
  // Computed here, not in the recipe, so the new node's id is known when the command is built.
  const next = sp ? insertNodeAt(sp, at.segIndex, at.t) : undefined
  const known = new Set(sp?.nodes.map((n) => n.id))
  const added = next?.nodes.find((n) => !known.has(n.id))
  return {
    label: 'Insert node',
    recipe: (d) => {
      if (!added || !next) return
      const target = d.shapes.find((s) => s.id === at.shapeId)
      const idx = target?.subpaths.findIndex((x) => x.id === at.subpathId) ?? -1
      if (!target || idx < 0) return
      target.subpaths[idx] = plainSubpath(next)
    },
    selectionAfter: added
      ? {
          shapeIds: sel.shapeIds,
          nodes: [{ shapeId: at.shapeId, subpathId: at.subpathId, nodeId: added.id }],
        }
      : sel,
  }
}

// Deletes the selected nodes in one of two ways. 'break' (plain Delete) leaves the path open where the nodes were
// (see breakAtNodes). 'join' (Shift+Delete) reconnects the neighbours (see deleteNodes). A subpath with fewer than
// two nodes left is removed, and a shape with no subpaths left is removed from the doc. Removed shapes drop out of
// selection.shapeIds through dispatch's pruning, and selection.nodes is cleared.
export type DeleteNodesMode = 'break' | 'join'

export function deleteSelectedNodes(sel: Selection, mode: DeleteNodesMode): Command {
  const byShape = new Map<string, Map<string, Set<string>>>()
  for (const r of sel.nodes) {
    const paths = byShape.get(r.shapeId) ?? new Map<string, Set<string>>()
    const ids = paths.get(r.subpathId) ?? new Set<string>()
    ids.add(r.nodeId)
    paths.set(r.subpathId, ids)
    byShape.set(r.shapeId, paths)
  }
  const apply = mode === 'break' ? breakAtNodes : deleteNodes
  return {
    label: 'Delete nodes',
    recipe: (d) => {
      let changed = false
      const next: PathShape[] = []
      for (const shape of d.shapes) {
        const paths = byShape.get(shape.id)
        if (!paths) {
          next.push(shape)
          continue
        }
        let touched = false
        const subpaths = shape.subpaths.flatMap((sp) => {
          const ids = paths.get(sp.id)
          if (!ids || !sp.nodes.some((n) => ids.has(n.id))) return [sp]
          touched = true
          const before = {
            id: shape.id,
            type: shape.type,
            style: { ...shape.style },
            subpaths: [plainSubpath(sp)],
          }
          return apply(before, ids)?.subpaths ?? []
        })
        if (!touched) next.push(shape)
        else {
          changed = true
          if (subpaths.length) next.push({ ...shape, subpaths: pruneJunctions(subpaths) })
        }
      }
      if (changed) d.shapes = next
    },
    selectionAfter: { shapeIds: sel.shapeIds, nodes: [] },
  }
}

export function cutSelectedSegment(sel: Selection): Command {
  const ref = sel.segment
  return {
    label: 'Cut segment',
    recipe: (doc) => {
      if (!ref || sel.nodes.length || !sel.shapeIds.includes(ref.shapeId)) return
      const resolved = resolveSegment(doc, ref)
      if (!resolved) return
      const i = doc.shapes.findIndex((s) => s.id === ref.shapeId)
      const shape = doc.shapes[i]
      const { subpaths } = shape
      const j = subpaths.findIndex((sp) => sp.id === ref.subpathId)
      const runs = cutSegmentAt(plainSubpath(resolved.subpath), resolved.segment.index)
      subpaths.splice(j, 1, ...runs)
      if (!subpaths.length) doc.shapes.splice(i, 1)
      else {
        const pruned = pruneJunctions(subpaths)
        if (pruned !== subpaths) shape.subpaths = pruned
      }
    },
    selectionAfter: withoutSegment(sel),
  }
}

// Resolves the selected node refs against the doc. Refs that no longer exist are dropped.
export function selectedNodes(doc: BoardContent, sel: Selection): ResolvedNode[] {
  const out: ResolvedNode[] = []
  for (const ref of sel.nodes) {
    const shape = doc.shapes.find((s) => s.id === ref.shapeId)
    const subpath = shape?.subpaths.find((sp) => sp.id === ref.subpathId)
    const node = subpath?.nodes.find((n) => n.id === ref.nodeId)
    if (shape && subpath && node) out.push({ ref, shape, subpath, node })
  }
  return out
}

// Display mode of one node. A corner node with no non-zero handle reads as straight, a corner node with any
// non-zero handle as free, and smooth and symmetric nodes as stored.
export function nodePanelMode(node: PathNode): NodePanelMode {
  if (node.mode !== 'corner') return node.mode
  const bent = [node.hIn, node.hOut].some(
    (h) => h !== undefined && Math.hypot(h.x - node.p.x, h.y - node.p.y) > 0,
  )
  return bent ? 'free' : 'straight'
}

// Panel state for the selection, or null when no selected node exists in the doc.
export function nodePanelState(doc: BoardContent, sel: Selection): NodePanelState | null {
  const picked = selectedNodes(doc, sel)
  if (picked.length === 0) return null
  const axis = (vals: number[]): number | 'mixed' =>
    vals.every((v) => Math.abs(v - vals[0]) < EPS) ? vals[0] : 'mixed'
  const modes = picked.map((r) => nodePanelMode(r.node))
  const requests: number[] = []
  let hasCornerRadiusOverride = false
  for (const { node, subpath, shape } of picked) {
    const kind = classifyCorner(subpath, subpath.nodes.indexOf(node))
    if (isRoundableCorner(kind)) {
      requests.push(resolveCornerRadius(node, shape.defaultCornerRadius))
      hasCornerRadiusOverride ||= node.cornerRadius !== undefined
    }
  }
  return {
    count: picked.length,
    hasCornerRadiusOverride,
    cornerRadius: requests.some((r) => r !== requests[0]) ? 'mixed' : requests.at(0),
    x: axis(picked.map((r) => r.node.p.x)),
    y: axis(picked.map((r) => r.node.p.y)),
    mode: modes.every((m) => m === modes[0]) ? modes[0] : 'mixed',
  }
}

// Build the edit only while the pinned geometry is current. The store uses immutable snapshots;
// comparing the subpaths reference allows unrelated changes (including style) to survive.
export function drawContour(
  doc: BoardContent,
  pinned: PathShape,
  next: Subpath,
  previous?: Subpath,
  edit: 'draw' | 'continuation' = 'draw',
  branchSource?: PathNode,
): Command | null {
  const target = doc.shapes.find((s) => s.id === pinned.id)
  if (!target || target.subpaths !== pinned.subpaths || next === previous) return null
  const index = previous ? target.subpaths.indexOf(previous) : -1
  if (previous && index < 0) return null
  const junctionId = next.nodes[0]?.junctionId
  const sourceIndex = branchSource
    ? target.subpaths.findIndex((sp) => sp.nodes.includes(branchSource))
    : -1
  if (branchSource && (index >= 0 || sourceIndex < 0 || junctionId === undefined)) return null
  const nodeIndex = branchSource ? target.subpaths[sourceIndex].nodes.indexOf(branchSource) : -1
  return {
    label: edit === 'continuation' ? 'Set continuation handle' : 'Draw contour',
    recipe: (draft) => {
      const shape = draft.shapes.find((s) => s.id === pinned.id)
      if (!shape || original(shape)?.subpaths !== pinned.subpaths) return
      if (branchSource && branchSource.junctionId !== junctionId)
        shape.subpaths[sourceIndex].nodes[nodeIndex].junctionId = junctionId
      if (index < 0) shape.subpaths.push(next)
      else shape.subpaths[index] = next
    },
    selectionAfter: edit === 'draw' ? { shapeIds: [pinned.id], nodes: [] } : undefined,
  }
}
