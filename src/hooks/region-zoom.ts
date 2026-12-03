import {
  DRAG_THRESHOLD_PX,
  fitViewport,
  screenToDoc,
  workspaceViewport,
  type Pt,
  type Size,
  type Viewport,
} from '../core'
import { isActivatable, isArtboardLabel, isEditable, isKeyboardWidget } from './editable'

export const regionRect = (a: Pt, b: Pt) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
})

export function fitRegion(viewport: Viewport, size: Size, rect: ReturnType<typeof regionRect>) {
  if (Math.min(rect.width, rect.height) < DRAG_THRESHOLD_PX) return null
  const origin = screenToDoc(viewport, rect)
  const padding = Math.min(24, size.width / 8, size.height / 8)
  return workspaceViewport(
    fitViewport(size, rect.width / viewport.zoom, rect.height / viewport.zoom, padding),
    origin,
  )
}

export const isPlainZ = (e: KeyboardEvent) =>
  e.key.toLowerCase() === 'z' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey

export const canHoldRegionZoom = (e: KeyboardEvent) =>
  isPlainZ(e) &&
  !e.defaultPrevented &&
  !e.isComposing &&
  !isEditable(e.target) &&
  (!isActivatable(e.target) || isArtboardLabel(e.target)) &&
  !isKeyboardWidget(e.target)
