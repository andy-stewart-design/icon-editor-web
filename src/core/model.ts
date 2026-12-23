import { newId } from './ids'

export type Pt = { x: number; y: number }
export type NodeMode = 'corner' | 'smooth' | 'symmetric'

export type PathNode = {
  id: string
  junctionId?: string // same anchor within this shape; handles and topology remain contour-local
  p: Pt // anchor, board-local coordinates
  hIn?: Pt // incoming handle, absolute; absent = at anchor
  hOut?: Pt // outgoing handle, absolute; absent = at anchor
  mode: NodeMode
  cornerRadius?: number // requested radius in document units; absent = inherit the shape default; zero = sharp
}

export type Subpath = { id: string; nodes: PathNode[]; closed: boolean }

export type Linecap = 'butt' | 'round' | 'square'
export type Linejoin = 'miter' | 'round' | 'bevel'

export type Style = {
  strokeWidth?: number // absent = inherit artboard default
  linecap?: Linecap
  linejoin?: Linejoin
  fill?: 'none' // widened post-MVP
}

export type PathShape = {
  id: string
  type: 'path'
  subpaths: Subpath[]
  style: Style
  defaultCornerRadius?: number // requested radius in document units
}
export type Shape = PathShape // union kept for future widening

export type StrokeDefaults = { strokeWidth: number; linecap: Linecap; linejoin: Linejoin }
export type BoardContent = StrokeDefaults & {
  size: number
  shapes: Shape[]
  clipToArtboard: boolean
}
export type Artboard = BoardContent & {
  scaleOnResize: boolean
  id: string
  name: string
  origin: Pt
}
export type IconDoc = { id: string; version: 3; boards: [Artboard, ...Artboard[]] }
export type LegacyIconDoc = Omit<BoardContent, 'clipToArtboard'> & { id: string; version: 1 }

export const CURRENT_VERSION = 3

export const defaultArtboardProperties = () => ({
  strokeWidth: 1.5,
  linecap: 'round' as const,
  linejoin: 'round' as const,
  scaleOnResize: false,
  clipToArtboard: false,
})

export function artboardFor(doc: IconDoc, id?: string): Artboard {
  return doc.boards.find((board) => board.id === id) ?? doc.boards[0]
}

export function boardContent({
  size,
  shapes,
  strokeWidth,
  linecap,
  linejoin,
  clipToArtboard,
}: Artboard): BoardContent {
  return { size, shapes, strokeWidth, linecap, linejoin, clipToArtboard }
}

export type ParseResult =
  | { kind: 'ok'; doc: IconDoc }
  | { kind: 'invalid'; reason: string }
  | { kind: 'newerVersion'; version: number }

export function createDefaultDoc(): IconDoc {
  const id = newId()
  return {
    id,
    version: CURRENT_VERSION,
    boards: [
      {
        id: `${id}:board`,
        name: 'Artboard 1',
        origin: { x: 0, y: 0 },
        size: 24,
        shapes: [],
        ...defaultArtboardProperties(),
      },
    ],
  }
}

class InvalidDoc extends Error {}

function check(cond: unknown, reason: string): asserts cond {
  if (!cond) throw new InvalidDoc(reason)
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isPosNum = (v: unknown): v is number => isNum(v) && v > 0
const oneOf =
  <T extends string>(vals: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === 'string' && (vals as readonly string[]).includes(v)
const isLinecap = oneOf(['butt', 'round', 'square'] as const)
const isLinejoin = oneOf(['miter', 'round', 'bevel'] as const)
const isNodeMode = oneOf(['corner', 'smooth', 'symmetric'] as const)

function checkPt(v: unknown, where: string): void {
  check(isObj(v) && isNum(v.x) && isNum(v.y), `${where}: expected finite {x, y}`)
}

function checkNode(v: unknown, where: string): asserts v is PathNode {
  check(isObj(v) && isId(v.id), `${where}: expected node with non-empty id`)
  if (v.junctionId !== undefined) check(isId(v.junctionId), `${where}.junctionId: invalid id`)
  checkPt(v.p, `${where}.p`)
  if (v.hIn !== undefined) checkPt(v.hIn, `${where}.hIn`)
  if (v.hOut !== undefined) checkPt(v.hOut, `${where}.hOut`)
  if (v.cornerRadius !== undefined)
    check(
      isNum(v.cornerRadius) && v.cornerRadius >= 0,
      `${where}.cornerRadius: expected finite nonnegative number`,
    )
  check(isNodeMode(v.mode), `${where}.mode: invalid mode`)
}

function checkStyle(v: unknown, where: string): void {
  check(isObj(v), `${where}: expected object`)
  if (v.strokeWidth !== undefined)
    check(isPosNum(v.strokeWidth), `${where}.strokeWidth: expected positive number`)
  if (v.linecap !== undefined) check(isLinecap(v.linecap), `${where}.linecap: invalid value`)
  if (v.linejoin !== undefined) check(isLinejoin(v.linejoin), `${where}.linejoin: invalid value`)
  if (v.fill !== undefined) check(v.fill === 'none', `${where}.fill: invalid value`)
}

function checkShape(v: unknown, where: string): void {
  check(isObj(v) && isId(v.id), `${where}: expected shape with non-empty id`)
  check(v.type === 'path', `${where}.type: expected 'path'`)
  check(Array.isArray(v.subpaths), `${where}.subpaths: expected array`)
  const junctions = new Map<string, Pt>()
  for (const [i, sp] of v.subpaths.entries()) {
    const w = `${where}.subpaths[${i}]`
    check(isObj(sp) && isId(sp.id), `${w}: expected subpath with non-empty id`)
    check(Array.isArray(sp.nodes), `${w}.nodes: expected array`)
    for (const [j, n] of sp.nodes.entries()) {
      const nodeWhere = `${w}.nodes[${j}]`
      checkNode(n, nodeWhere)
      if (n.junctionId === undefined) continue
      const anchor = junctions.get(n.junctionId)
      check(
        !anchor || (anchor.x === n.p.x && anchor.y === n.p.y),
        `${nodeWhere}.junctionId: anchors in a junction must share coordinates`,
      )
      junctions.set(n.junctionId, n.p)
    }
    check(typeof sp.closed === 'boolean', `${w}.closed: expected boolean`)
  }
  if (v.defaultCornerRadius !== undefined)
    check(
      isNum(v.defaultCornerRadius) && v.defaultCornerRadius >= 0,
      `${where}.defaultCornerRadius: expected finite nonnegative number`,
    )
  checkStyle(v.style, `${where}.style`)
}

function checkContent(v: Record<string, unknown>, where: string): void {
  // Stored sizes retain v1's positive finite range; the resize field is deliberately stricter.
  check(isPosNum(v.size), `${where}.size: expected positive number`)
  check(Array.isArray(v.shapes), `${where}.shapes: expected array`)
  for (const [i, shape] of v.shapes.entries()) checkShape(shape, `${where}.shapes[${i}]`)
}

function readStrokeDefaults(
  { strokeWidth, linecap, linejoin }: Record<string, unknown>,
  where: string,
) {
  check(isPosNum(strokeWidth), `${where}.strokeWidth: expected positive number`)
  check(isLinecap(linecap), `${where}.linecap: invalid value`)
  check(isLinejoin(linejoin), `${where}.linejoin: invalid value`)
  return { strokeWidth, linecap, linejoin }
}

export function parseIconDoc(input: unknown): ParseResult {
  if (isObj(input) && typeof input.version === 'number' && input.version > CURRENT_VERSION) {
    return { kind: 'newerVersion', version: input.version }
  }
  try {
    check(isObj(input), 'expected object')
    const { id, version } = input
    check(isId(id), 'id: expected non-empty string')
    check(version === 1 || version === 2 || version === CURRENT_VERSION, 'unsupported version')
    // The old checkbox was in-memory UI state, not part of saved workspaces.
    // Honor a legacy record that supplies the old UI field, otherwise use the app default.
    const legacyProperties =
      version === CURRENT_VERSION
        ? undefined
        : {
            ...readStrokeDefaults(input, 'document'),
            scaleOnResize: input.artboardResizeMode === 'scale',
          }
    if (version === 1 && legacyProperties) {
      checkContent(input, 'document')
      const { size, shapes } = input as LegacyIconDoc
      return {
        kind: 'ok',
        doc: {
          id,
          version: CURRENT_VERSION,
          boards: [
            {
              id: `${id}:board`,
              name: 'Artboard 1',
              origin: { x: 0, y: 0 },
              size,
              shapes,
              ...legacyProperties,
              clipToArtboard: false,
            },
          ],
        },
      }
    }
    check(Array.isArray(input.boards) && input.boards.length > 0, 'boards: expected nonempty array')
    const ids = new Set<string>()
    const shapeOwners = new Map<string, string>()
    for (const board of input.boards as unknown[]) {
      check(
        isObj(board) && isId(board.id) && !ids.has(board.id),
        'boards: expected unique board id',
      )
      ids.add(board.id)
      check(typeof board.name === 'string', 'board.name: expected string')
      checkPt(board.origin, 'board.origin')
      checkContent(board, 'board')
      check(
        board.clipToArtboard === undefined || typeof board.clipToArtboard === 'boolean',
        'board.clipToArtboard: expected boolean',
      )
      if (version === CURRENT_VERSION) {
        readStrokeDefaults(board, 'board')
        check(typeof board.scaleOnResize === 'boolean', 'board.scaleOnResize: expected boolean')
      }
      for (const shape of (board as Artboard).shapes) {
        const owner = shapeOwners.get(shape.id)
        check(owner === undefined || owner === board.id, 'shape id belongs to multiple boards')
        shapeOwners.set(shape.id, board.id)
      }
    }
    const [first, ...rest] = (input as IconDoc).boards
    const migrateBoard = (board: Artboard) =>
      legacyProperties || board.clipToArtboard === undefined
        ? { ...board, ...legacyProperties, clipToArtboard: board.clipToArtboard ?? false }
        : board
    return {
      kind: 'ok',
      doc: {
        id,
        version: CURRENT_VERSION,
        boards: [migrateBoard(first), ...rest.map(migrateBoard)],
      },
    }
  } catch (e) {
    if (e instanceof InvalidDoc) return { kind: 'invalid', reason: e.message }
    throw e
  }
}
