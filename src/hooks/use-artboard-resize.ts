import { useLayoutEffect, type RefObject } from 'react'
import {
  resizeArtboardFromCorner,
  type ArtboardCorner,
  type EditorStore,
  type Transaction,
} from '../core'
import { isPlainZ } from './region-zoom'
import { useEditorStore } from './use-editor'

const corners = { nw: true, ne: true, sw: true, se: true }

function handleAt(target: EventTarget | null) {
  if (!(target instanceof SVGRectElement)) return
  const corner = target.dataset.resizeCorner
  const boardId = target.dataset.resizeBoard
  if (corner && Object.hasOwn(corners, corner) && boardId)
    return { target, corner: corner as ArtboardCorner, boardId }
}

export function installArtboardResize(canvas: HTMLDivElement, store: EditorStore) {
  const controller = new AbortController()
  const { signal } = controller
  let drag:
    | (NonNullable<ReturnType<typeof handleAt>> & {
        id: number
        x: number
        y: number
        viewport: ReturnType<EditorStore['getState']>['ui']['viewport']
        tx: Transaction | null
      })
    | null = null

  function end(commit = false) {
    const g = drag
    if (!g) return
    drag = null
    delete canvas.dataset.boardDrag
    if (g.target.hasPointerCapture(g.id)) g.target.releasePointerCapture(g.id)
    if (g.tx && store.getState().tx === g.tx) {
      if (commit) store.commit()
      else store.cancel()
    }
  }

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      const handle = handleAt(e.target)
      if (!handle) return
      // The native viewport capture listener runs first. Never fall through to React artwork tools.
      e.stopPropagation()
      const { pan, regionZoom, drawing, boardDrag } = canvas.dataset
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        !e.isPrimary ||
        pan ||
        regionZoom ||
        drawing ||
        boardDrag ||
        store.isArtworkBusy()
      )
        return
      if (store.getState().selectedBoardId !== handle.boardId) return
      // Blur/commit a properties field before taking the transaction base.
      handle.target.focus({ preventScroll: true })
      const state = store.getState()
      if (
        state.selectedBoardId !== handle.boardId ||
        state.activeBoardId !== handle.boardId ||
        store.isArtworkBusy()
      )
        return
      e.preventDefault()
      try {
        handle.target.setPointerCapture(e.pointerId)
      } catch {
        return // The pointer may no longer be active.
      }
      // begin publishes synchronously; set drag after it so the subscriber sees its owned tx.
      canvas.dataset.boardDrag = 'true'
      store.begin('Resize artboard')
      drag = {
        ...handle,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        viewport: state.ui.viewport,
        tx: store.getState().tx,
      }
    },
    { signal },
  )

  function update(e: PointerEvent) {
    const g = drag
    if (!g?.tx || store.getState().tx !== g.tx) return
    const { zoom } = g.viewport
    store.update(
      resizeArtboardFromCorner(g.corner, {
        x: (e.clientX - g.x) / zoom,
        y: (e.clientY - g.y) / zoom,
      }).recipe,
    )
  }

  for (const type of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(
      type,
      (e) => {
        if (drag?.id !== e.pointerId) return
        e.stopPropagation()
        if (type === 'pointercancel' || type === 'lostpointercapture') {
          end()
          return
        }
        // Chorded mouse buttons can release primary in a pointermove, or
        // deliver a final pointerup for a different button.
        const released =
          e.pointerType === 'mouse' ? (e.buttons & 1) === 0 : type === 'pointerup' && e.button === 0
        if (type === 'pointermove' || released) update(e)
        if (released) end(true)
      },
      { signal },
    )
  }
  canvas.addEventListener(
    'dblclick',
    (e) => {
      if (handleAt(e.target)) e.stopPropagation()
    },
    { signal },
  )
  window.addEventListener(
    'keydown',
    (e) => {
      if (!drag || isPlainZ(e) || ['Shift', 'Control', 'Alt', 'Meta', ' '].includes(e.key)) return
      end()
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    },
    { capture: true, signal },
  )
  window.addEventListener('blur', () => end(), { signal })
  const unsubscribe = store.subscribe(() => {
    const state = store.getState()
    if (
      drag &&
      (state.tx !== drag.tx ||
        state.selectedBoardId !== drag.boardId ||
        state.ui.viewport !== drag.viewport)
    )
      end()
  })
  return () => {
    controller.abort()
    unsubscribe()
    end()
  }
}

export function useArtboardResize(ref: RefObject<HTMLDivElement | null>) {
  const store = useEditorStore()
  useLayoutEffect(() => {
    if (ref.current) return installArtboardResize(ref.current, store)
  }, [ref, store])
}
