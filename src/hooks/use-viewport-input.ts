import { useEffect, useState, type RefObject } from 'react'
import { installViewportZoom, wheelPx } from './viewport-zoom'
import { isArtboardLabel, isEditable } from './editable'
import type { EditorStore, Pt } from '../core'
import { canHoldRegionZoom, fitRegion, regionRect } from './region-zoom'
import { useEditorStore } from './use-editor'

export function useViewportInput(
  ref: RefObject<HTMLDivElement | null>,
  shellRef: RefObject<HTMLElement | null>,
) {
  const store = useEditorStore()
  const [region, setRegion] = useState<ReturnType<typeof regionRect> | null>(null)
  useEffect(() => {
    const el = ref.current
    const shell = shellRef.current
    if (el && shell) return installViewportInput(el, shell, store, setRegion)
  }, [ref, shellRef, store])
  return region
}

export function installViewportInput(
  el: HTMLDivElement,
  shell: HTMLElement,
  store: EditorStore,
  showRegion: (region: ReturnType<typeof regionRect> | null) => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  installViewportZoom(el, shell, store, signal)

  let spaceHeld = false
  let spacePanned = false
  let zoomKey: string | null = null
  let region: {
    id: number
    start: Pt
    bounds: DOMRect
    ui: ReturnType<EditorStore['getState']>['ui']
  } | null = null
  let zoomPress = false
  let zoomClickChain = false
  let drag: { id: number; x: number; y: number } | null = null

  const panBy = (dx: number, dy: number) => {
    const vp = store.getState().ui.viewport
    store.setUi({ viewport: { ...vp, panX: vp.panX + dx, panY: vp.panY + dy } })
  }

  // A draw in progress (data-drawing, set by use-tool-input) keeps the crosshair. Space then moves the shape.
  const syncCursor = () => {
    if (drag) el.dataset.pan = 'drag'
    else if (spaceHeld && !el.dataset.drawing && !el.dataset.boardDrag) el.dataset.pan = 'space'
    else delete el.dataset.pan
    if (region) el.dataset.regionZoom = 'drag'
    else if (zoomKey && !el.dataset.pan && !el.dataset.drawing && !el.dataset.boardDrag)
      el.dataset.regionZoom = 'held'
    else delete el.dataset.regionZoom
  }

  el.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) return // handled by editor-wide zoom routing
      e.preventDefault()
      if (el.dataset.boardDrag) return
      const { ui } = store.getState()
      const d = wheelPx(e, ui.canvasSize.height)
      panBy(-d.x, -d.y)
    },
    { passive: false, signal },
  )

  const local = (e: PointerEvent, bounds: DOMRect) => ({
    x: e.clientX - bounds.left,
    y: e.clientY - bounds.top,
  })
  const endRegion = (commit?: PointerEvent) => {
    const g = region
    if (!g) return
    region = null
    showRegion(null)
    if (el.hasPointerCapture(g.id)) el.releasePointerCapture(g.id)
    syncCursor()
    if (!commit) return
    const { ui } = store.getState()
    const bounds = el.getBoundingClientRect()
    if (
      ui.viewport !== g.ui.viewport ||
      ui.canvasSize !== g.ui.canvasSize ||
      bounds.left !== g.bounds.left ||
      bounds.top !== g.bounds.top ||
      bounds.width !== g.bounds.width ||
      bounds.height !== g.bounds.height
    )
      return
    const viewport = fitRegion(
      ui.viewport,
      ui.canvasSize,
      regionRect(g.start, local(commit, bounds)),
    )
    if (viewport) store.setUi({ viewport })
  }
  const unsubscribe = store.subscribe(() => {
    const { ui } = store.getState()
    if (region && (ui.viewport !== region.ui.viewport || ui.canvasSize !== region.ui.canvasSize))
      endRegion()
  })

  // Capture before React tools and labels: a zoom press must never focus or activate a label.
  el.addEventListener(
    'pointerdown',
    (e) => {
      if (region) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      zoomPress = false
      if (el.dataset.boardDrag) return
      const spacePan = e.button === 0 && spaceHeld && !el.dataset.drawing
      if (e.button === 1 || spacePan) {
        if (spacePan) spacePanned = true
        e.preventDefault() // stops middle-click autoscroll
        el.setPointerCapture(e.pointerId)
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
      } else {
        if (
          drag ||
          !zoomKey ||
          e.button !== 0 ||
          !e.isPrimary ||
          el.dataset.drawing ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.shiftKey
        )
          return
        const { ui, tx } = store.getState()
        if (tx || !ui.canvasSize.width || !ui.canvasSize.height) return
        e.preventDefault()
        e.stopPropagation()
        const bounds = el.getBoundingClientRect()
        el.setPointerCapture(e.pointerId)
        const start = local(e, bounds)
        region = { id: e.pointerId, start, bounds, ui }
        zoomPress = zoomClickChain = true
        showRegion(regionRect(start, start))
      }
      syncCursor()
    },
    { capture: true, signal },
  )
  // A short or canceled zoom can still produce a click (and be part of a double click).
  el.addEventListener(
    'click',
    (e) => {
      if (e.detail === 0) return // keyboard activation is independent
      if (zoomPress) {
        e.preventDefault()
        e.stopPropagation()
      } else if (e.detail === 1) zoomClickChain = false
    },
    { capture: true, signal },
  )
  el.addEventListener(
    'dblclick',
    (e) => {
      if (zoomClickChain) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    { capture: true, signal },
  )
  el.addEventListener(
    'pointermove',
    (e) => {
      // Keeps the cursor current after a draw ends: the tool clears data-drawing on pointerup, which comes later.
      syncCursor()
      if (region?.id === e.pointerId) {
        showRegion(regionRect(region.start, local(e, region.bounds)))
        return
      }
      if (!drag || e.pointerId !== drag.id) return
      panBy(e.clientX - drag.x, e.clientY - drag.y)
      drag.x = e.clientX
      drag.y = e.clientY
    },
    { signal },
  )
  const endDrag = (e: PointerEvent) => {
    if (region?.id === e.pointerId) {
      if (e.type !== 'pointerup') endRegion()
      else if (e.button === 0) endRegion(e)
      return
    }
    if (!drag || e.pointerId !== drag.id) return
    const id = drag.id
    drag = null
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id)
    syncCursor()
  }
  el.addEventListener('pointerup', endDrag, { signal })
  el.addEventListener('pointercancel', endDrag, { signal })
  el.addEventListener('lostpointercapture', endDrag, { signal })

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && region) {
        e.preventDefault()
        e.stopImmediatePropagation()
        endRegion()
      } else if (!e.repeat && canHoldRegionZoom(e)) {
        e.preventDefault()
        zoomKey = e.code || e.key.toLowerCase()
        syncCursor()
      }
    },
    { capture: true, signal },
  )

  // Space is hold-to-pan, not a shortcut, so it is handled here rather than in use-shortcuts. Ignored in fields
  // and with Cmd, Ctrl or Alt held. Fit, 100% and grid live in the shortcut table.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditable(e.target)) return
      if (e.key !== ' ') return
      if (!isArtboardLabel(e.target)) e.preventDefault() // no page scroll
      if (!e.repeat) {
        spaceHeld = true
        spacePanned = false
        syncCursor()
      }
    },
    { signal },
  )
  window.addEventListener(
    'keyup',
    (e) => {
      if (zoomKey === (e.code || e.key.toLowerCase())) zoomKey = null
      else if (e.code === 'Space') {
        if (spacePanned && isArtboardLabel(e.target)) e.preventDefault()
        spaceHeld = spacePanned = false
      } else return
      syncCursor()
    },
    { signal },
  )
  // Clear held controls if their keyup happens while the window is unfocused.
  window.addEventListener(
    'blur',
    () => {
      spaceHeld = spacePanned = false
      zoomKey = null
      endRegion()
      syncCursor()
    },
    { signal },
  )

  return () => {
    controller.abort()
    unsubscribe()
    endRegion()
    delete el.dataset.regionZoom
    delete el.dataset.pan
  }
}
