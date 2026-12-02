import type { PathShape } from '../model'

// A rotated right angle: clipping removes the source y minimum, and the
// arc's visible y minimum is interior (neither tangent endpoint).
export const radius = 3 * Math.SQRT2
export const arcApex = { x: 10, y: 6 - radius }
export const arcNearEdge = { x: 10 - radius * 0.6, y: 6 - radius * 0.8 }
export const retainedPoint = { x: 6, y: 4 }
export const roundedCornerShape: PathShape = {
  id: 'rounded',
  type: 'path',
  style: {},
  subpaths: [
    {
      id: 'contour',
      closed: false,
      nodes: [
        { id: 'start', p: { x: 0, y: 10 }, mode: 'corner' },
        { id: 'corner', p: { x: 10, y: 0 }, mode: 'corner', cornerRadius: radius },
        { id: 'end', p: { x: 20, y: 10 }, mode: 'corner' },
      ],
    },
  ],
}

export const inheritedCornerShape: PathShape = {
  ...roundedCornerShape,
  defaultCornerRadius: radius,
  subpaths: roundedCornerShape.subpaths.map((sp) => ({
    ...sp,
    nodes: sp.nodes.map((node) => {
      const inherited = { ...node }
      delete inherited.cornerRadius
      return inherited
    }),
  })),
}
