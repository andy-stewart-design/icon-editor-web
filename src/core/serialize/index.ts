import { segmentBetween } from '../geometry/segments'
import { evaluateRoundedSubpath, retainedSegment } from '../geometry/rounded-path'
import { formatNumber } from './format'
import type { BoardContent, Pt, Shape, StrokeDefaults, Subpath } from '../model'

// One square board, with paths in paint order and coordinates local to the board.
export type SvgInput = Omit<BoardContent, 'shapes'> & { shapes: readonly Shape[] }

type Attr = [string, string]

// Only numbers and validated enum values reach attributes, but escape anyway so the output is always well-formed.
const escapeAttr = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

const attrString = (attrs: Attr[]): string =>
  attrs.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('')

export function presentationAttributes(defaults: StrokeDefaults): Attr[] {
  return [
    ['fill', 'none'],
    ['stroke', 'currentColor'],
    ['stroke-width', formatNumber(defaults.strokeWidth)],
    ['stroke-linecap', defaults.linecap],
    ['stroke-linejoin', defaults.linejoin],
  ]
}

function subpathData(sp: Subpath, defaultCornerRadius?: number): string {
  const { start, pieces, closed } = evaluateRoundedSubpath(sp, defaultCornerRadius)
  if (!start) return ''
  // Keep the evaluated contour intact, without changing legacy path bytes.
  const number = pieces.some((piece) => piece.kind === 'arc') ? String : formatNumber
  const pt = (p: Pt) => `${number(p.x)} ${number(p.y)}`
  let d = `M${pt(start)}`
  if (pieces.length === 0 && closed) {
    // Preserve the old closed single-node output, including any handles.
    const [node] = sp.nodes
    const seg = segmentBetween(0, node, node)
    if (!seg.straight) d += `C${pt(seg.c1)} ${pt(seg.c2)} ${pt(seg.to.p)}`
  }
  for (const [i, piece] of pieces.entries()) {
    if (piece.kind === 'arc') {
      const r = number(piece.radius)
      d += `A${r} ${r} 0 0 ${piece.sweep > 0 ? 1 : 0} ${pt(piece.end)}`
      continue
    }
    const seg = retainedSegment(piece)
    if (!seg.straight) d += `C${pt(seg.c1)} ${pt(seg.c2)} ${pt(seg.to.p)}`
    // A final straight piece back to the start is implied by Z.
    else if (!closed || i !== pieces.length - 1) d += `L${pt(seg.to.p)}`
  }
  if (closed) d += 'Z'
  return d
}

export function pathData(subpaths: Subpath[], defaultCornerRadius?: number): string {
  return subpaths.map((sp) => subpathData(sp, defaultCornerRadius)).join('')
}

export function shapeAttributes(shape: Shape): Attr[] {
  const attrs: Attr[] = [['d', pathData(shape.subpaths, shape.defaultCornerRadius)]]
  const { strokeWidth, linecap, linejoin } = shape.style
  if (strokeWidth !== undefined) attrs.push(['stroke-width', formatNumber(strokeWidth)])
  if (linecap !== undefined) attrs.push(['stroke-linecap', linecap])
  if (linejoin !== undefined) attrs.push(['stroke-linejoin', linejoin])
  return attrs
}

// One <path/> per shape that has any geometry; shapes with no nodes are skipped.
const pathAttributes = (shapes: readonly Shape[]): Attr[][] =>
  shapes.map(shapeAttributes).filter((attrs) => attrs[0][1] !== '')

const pathElement = (attrs: Attr[]): string => `<path${attrString(attrs)}/>`

// The <path/> elements alone, with no separator and no root <svg>.
export function serializeBody({ shapes }: Pick<SvgInput, 'shapes'>): string {
  return pathAttributes(shapes).map(pathElement).join('')
}

export function serializeSvg(input: SvgInput): string {
  const size = formatNumber(input.size)
  const attrs: Attr[] = [
    ['xmlns', 'http://www.w3.org/2000/svg'],
    ['width', size],
    ['height', size],
    ['viewBox', `0 0 ${size} ${size}`],
    ...presentationAttributes(input),
  ]
  if (!input.clipToArtboard) attrs.push(['overflow', 'visible'])
  const open = `<svg${attrString(attrs)}>`
  const paths = pathAttributes(input.shapes)
  if (paths.length === 0) return `${open}</svg>`
  const body = paths.map((attrs) => `\n  ${pathElement(attrs)}`).join('')
  return `${open}${body}\n</svg>`
}
