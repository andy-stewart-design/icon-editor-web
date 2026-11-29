import { useEffect, type RefObject } from 'react'
import { installViewportZoom, wheelPx } from './viewport-zoom'
import { isEditable } from './editable'
import { useEditorStore } from './use-editor'

export function useViewportInput(
  ref: RefObject<HTMLDivElement | null>,
  shellRef: RefObject<HTMLElement | null>,
): void {
  const store = useEditorStore()

  useEffect(() => {
    const el = ref.current
    const shell = shellRef.current
    if (!el || !shell) return
    const controller = new AbortController()
    const { signal } = controller
    installViewportZoom(el, shell, store, signal)

    let spaceHeld = false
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

    el.addEventListener(
      'pointerdown',
      (e) => {
        // Space + press during a draw moves the shape instead of panning, so it never starts a pan.
        if (el.dataset.boardDrag) return
        const spacePan = e.button === 0 && spaceHeld && !el.dataset.drawing
        if (!(e.button === 1 || spacePan)) return
        e.preventDefault() // stops middle-click autoscroll
        el.setPointerCapture(e.pointerId)
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
        syncCursor()
      },
      { signal },
    )
    el.addEventListener(
      'pointermove',
      (e) => {
        // Keeps the cursor current after a draw ends: the tool clears data-drawing on pointerup, which comes later.
        syncCursor()
        if (!drag || e.pointerId !== drag.id) return
        panBy(e.clientX - drag.x, e.clientY - drag.y)
        drag.x = e.clientX
        drag.y = e.clientY
      },
      { signal },
    )
    const endDrag = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return
      const id = drag.id
      drag = null
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id)
      syncCursor()
    }
    el.addEventListener('pointerup', endDrag, { signal })
    el.addEventListener('pointercancel', endDrag, { signal })
    el.addEventListener('lostpointercapture', endDrag, { signal })

    // Space is hold-to-pan, not a shortcut, so it is handled here rather than in use-shortcuts. Ignored in fields
    // and with Cmd, Ctrl or Alt held. Fit, 100% and grid live in the shortcut table.
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey || isEditable(e.target)) return
        if (e.key !== ' ') return
        e.preventDefault() // no page scroll
        if (!e.repeat) {
          spaceHeld = true
          syncCursor()
        }
      },
      { signal },
    )
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.code !== 'Space') return
        spaceHeld = false
        syncCursor()
      },
      { signal },
    )
    // A Space keyup missed while the window is unfocused would leave the pan cursor stuck on.
    window.addEventListener(
      'blur',
      () => {
        spaceHeld = false
        syncCursor()
      },
      { signal },
    )

    return () => {
      controller.abort()
      delete el.dataset.pan
    }
  }, [ref, shellRef, store])
}
