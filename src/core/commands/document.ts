import type { Command } from '../commands'
import { scaleDoc } from '../geometry/transform'
import { ARTBOARD_MAX, ARTBOARD_MIN, isValidArtboardSize, isValidStrokeWidth } from '../validation'
import { translateRecipe } from './selection'
import type { Linecap, Linejoin, Pt } from '../model'

// Artboard-level defaults. Each one is a single entry. Assigning the same value leaves the doc reference unchanged,
// so dispatch records nothing.
export function setArtboardStrokeWidth(width: number): Command {
  return {
    label: 'Artboard stroke width',
    recipe: (d) => {
      if (!isValidStrokeWidth(width) || d.strokeWidth === width) return
      d.strokeWidth = width
    },
  }
}

export function setArtboardLinecap(cap: Linecap): Command {
  return {
    label: 'Artboard linecap',
    recipe: (d) => {
      if (d.linecap !== cap) d.linecap = cap
    },
  }
}

export function setArtboardLinejoin(join: Linejoin): Command {
  return {
    label: 'Artboard linejoin',
    recipe: (d) => {
      if (d.linejoin !== join) d.linejoin = join
    },
  }
}

export function setArtboardScaleOnResize(scaleOnResize: boolean): Command {
  return {
    label: 'Scale on resize',
    recipe: (board) => {
      board.scaleOnResize = scaleOnResize
    },
  }
}

export function setArtboardClipToArtboard(clipToArtboard: boolean): Command {
  return {
    label: 'Clip to artboard',
    recipe: (board) => {
      board.clipToArtboard = clipToArtboard
    },
  }
}

export type ArtboardCorner = 'nw' | 'ne' | 'sw' | 'se'

// Project the grab displacement onto the corner's diagonal. Use the displacement rather
// than the absolute cursor position so pixel snapping and off-center grabs don't jump.
export function resizeArtboardFromCorner(corner: ArtboardCorner, delta: Pt): Command {
  const west = corner.endsWith('w')
  const north = corner.startsWith('n')
  const change = ((west ? -delta.x : delta.x) + (north ? -delta.y : delta.y)) / 2
  return {
    label: 'Resize artboard',
    recipe: (board, draft) => {
      if (!Number.isFinite(change) || Math.round(change) === 0) return
      // Persisted boards can start outside the Size field's range. Keep that
      // starting edge reachable, without rounding it on a blocked drag.
      const min = Math.min(ARTBOARD_MIN, board.size)
      const max = Math.max(ARTBOARD_MAX, board.size)
      const target = Math.min(max, Math.max(min, board.size + change))
      if (target === board.size) return
      const size = Math.min(max, Math.max(min, Math.round(target)))
      const shift = board.size - size
      resizeArtboardFrame(size, { x: west ? shift : 0, y: north ? shift : 0 }).recipe(board, draft)
    },
  }
}

export function resizeArtboard(size: number): Command {
  return {
    label: 'Resize artboard',
    recipe: (board, draft) => {
      if (isValidArtboardSize(size)) resizeArtboardFrame(size, { x: 0, y: 0 }).recipe(board, draft)
    },
  }
}

function resizeArtboardFrame(size: number, originShift: Pt): Command {
  return {
    label: 'Resize artboard',
    recipe: (board, draft) => {
      if (board.size === size) return
      const { x, y } = originShift
      if (board.scaleOnResize) board.shapes = scaleDoc(board, size).shapes
      else if (x || y)
        translateRecipe(
          board.shapes.map(({ id }) => id),
          -x,
          -y,
        )(board, draft)
      if (x) board.origin.x += x
      if (y) board.origin.y += y
      board.size = size
    },
  }
}
