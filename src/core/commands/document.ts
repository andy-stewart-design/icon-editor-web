import type { Command } from '../commands'
import { scaleDoc } from '../geometry/transform'
import { isValidArtboardSize, isValidStrokeWidth } from '../validation'
import type { Linecap, Linejoin } from '../model'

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

export function resizeArtboard(size: number): Command {
  return {
    label: 'Resize artboard',
    recipe: (board) => {
      if (!isValidArtboardSize(size) || board.size === size) return
      if (board.scaleOnResize) board.shapes = scaleDoc(board, size).shapes
      board.size = size
    },
  }
}
