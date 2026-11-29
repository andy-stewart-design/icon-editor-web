import { zoomAt, type EditorStore, type Pt, type Viewport } from '../core'

const LINE_PX = 16
const ZOOM_RATE = 0.01
const GESTURE_WHEEL_TAIL_MS = 80

// A wheel page is taken as the canvas height.
export function wheelPx(e: WheelEvent, pageHeight: number): Pt {
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? pageHeight : 1
  return { x: e.deltaX * unit, y: e.deltaY * unit }
}

type GestureEvent = Event & Partial<Pick<MouseEvent, 'clientX' | 'clientY'>> & { scale: number }

// Base UI portals stay in their default containers to preserve positioning and stacking.
// Listen in capture so widget handlers cannot swallow a pinch before it reaches the editor.
export function installViewportZoom(
  canvas: HTMLElement,
  shell: HTMLElement,
  store: EditorStore,
  signal: AbortSignal,
) {
  const doc = shell.ownerDocument
  const options = { capture: true, passive: false, signal }
  const owns = (path: EventTarget[]) =>
    path.includes(shell) ||
    path.some((node) => node instanceof Element && node.hasAttribute('data-editor-portal'))

  let pointer: Pt | null = null // in client coordinates, measured against the current canvas rect
  let gesture: { anchor: Pt; viewport: Viewport | null } | null = null
  let gestureEnd = -Infinity

  const anchor = (path: EventTarget[], point: Pt | null) => {
    const rect = canvas.getBoundingClientRect()
    if (path.includes(canvas) && point) {
      return { x: point.x - rect.left, y: point.y - rect.top }
    }
    return { x: rect.width / 2, y: rect.height / 2 }
  }

  doc.addEventListener(
    'pointermove',
    (e) => {
      pointer = e.composedPath().includes(canvas) ? { x: e.clientX, y: e.clientY } : null
    },
    { capture: true, passive: true, signal },
  )

  doc.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return
      const path = e.composedPath()
      if (!owns(path)) return
      e.preventDefault()
      // Safari's cumulative gesture wins over simultaneous wheel events and their trailing ticks.
      if (canvas.dataset.boardDrag || gesture || e.timeStamp - gestureEnd <= GESTURE_WHEEL_TAIL_MS)
        return
      const { viewport, canvasSize } = store.getState().ui
      const { y } = wheelPx(e, canvasSize.height)
      const pt = anchor(path, { x: e.clientX, y: e.clientY })
      store.setUi({ viewport: zoomAt(viewport, viewport.zoom * Math.exp(-y * ZOOM_RATE), pt) })
    },
    options,
  )

  doc.addEventListener(
    'gesturestart',
    (event) => {
      const path = event.composedPath()
      if (!owns(path)) return
      event.preventDefault()
      const { clientX, clientY } = event as GestureEvent
      const point =
        typeof clientX === 'number' &&
        Number.isFinite(clientX) &&
        typeof clientY === 'number' &&
        Number.isFinite(clientY)
          ? { x: clientX, y: clientY }
          : pointer
      gesture = {
        anchor: anchor(path, point),
        viewport: canvas.dataset.boardDrag ? null : store.getState().ui.viewport,
      }
    },
    options,
  )

  doc.addEventListener(
    'gesturechange',
    (event) => {
      if (!gesture || !owns(event.composedPath())) return
      event.preventDefault()
      if (canvas.dataset.boardDrag) gesture.viewport = null
      const { viewport, anchor } = gesture
      const { scale } = event as GestureEvent
      if (!viewport || !Number.isFinite(scale) || scale <= 0) return
      store.setUi({ viewport: zoomAt(viewport, viewport.zoom * scale, anchor) })
    },
    options,
  )

  doc.addEventListener(
    'gestureend',
    (event) => {
      if (!gesture) return
      if (owns(event.composedPath())) event.preventDefault()
      gesture = null
      gestureEnd = event.timeStamp
    },
    options,
  )

  doc.defaultView?.addEventListener(
    'blur',
    () => {
      pointer = null
      gesture = null
      gestureEnd = -Infinity
    },
    { signal },
  )
}
