import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from 'react'
import {
  DRAG_THRESHOLD_PX,
  docToScreen,
  moveArtboard,
  screenToDoc,
  type Pt,
  type Transaction,
} from '../../core'
import { isPlainZ } from '../../hooks/region-zoom'
import { useEditor, useEditorStore } from '../../hooks/use-editor'
import { snapArtboard, type ArtboardGuide } from '../../core/artboard-snap'
import type { ArtboardState } from './artboard-state'
import s from './styles.module.css'
import overlayStyles from './tool-overlay/styles.module.css'

type Drag = {
  id: number
  target: HTMLButtonElement
  canvas: HTMLDivElement
  start: Pt
  origin: Pt
  board: { id: string; size: number }
  lastClient: Pt
  tx: Transaction | null
}

export default function ArtboardLabels({
  canvasRef,
  boardStates,
}: {
  boardStates: ReadonlyMap<string, ArtboardState>
  canvasRef: RefObject<HTMLDivElement | null>
}) {
  const store = useEditorStore()
  const boards = useEditor((st) => st.doc.boards)
  const viewport = useEditor((st) => st.ui.viewport)
  const drag = useRef<Drag | null>(null)

  const [guides, setGuides] = useState<ArtboardGuide[]>([])

  const release = () => {
    const g = drag.current
    drag.current = null
    if (!g) return
    setGuides([])
    delete g.canvas.dataset.boardDrag
    if (g.target.hasPointerCapture(g.id)) g.target.releasePointerCapture(g.id)
  }

  const move = useCallback(
    (g: Drag, client: Pt, suspendSnap: boolean) => {
      g.lastClient = client
      const { ui, doc } = store.getState()
      const r = g.canvas.getBoundingClientRect()
      const point = screenToDoc(ui.viewport, { x: client.x - r.left, y: client.y - r.top })
      const dx = point.x - g.start.x
      const dy = point.y - g.start.y
      const { zoom } = ui.viewport
      if (!g.tx) {
        if (Math.hypot(dx, dy) * zoom < DRAG_THRESHOLD_PX) return
        store.begin('Move artboard')
        g.tx = store.getState().tx
      }
      const view = {
        ...screenToDoc(ui.viewport, { x: 0, y: 0 }),
        w: r.width / zoom,
        h: r.height / zoom,
      }
      const snapped = snapArtboard(
        { x: g.origin.x + dx, y: g.origin.y + dy },
        g.board,
        doc.boards,
        view,
        zoom,
        ui.snapIncrement,
        // Returning to the exact grab point restores even an off-grid starting origin.

        ui.snapEnabled && !suspendSnap && (dx !== 0 || dy !== 0),
      )
      setGuides(snapped.guides)
      store.update(moveArtboard(snapped.point).recipe)
    },
    [store],
  )

  useEffect(() => {
    const unbindActivity = store.bindArtworkActivity(() => drag.current !== null)
    const cancel = () => {
      const g = drag.current
      if (!g) return
      release()
      if (g.tx && store.getState().tx === g.tx) store.cancel()
    }
    const updateModifier = (e: KeyboardEvent) => {
      const g = drag.current
      if (g?.tx && (e.key === 'Control' || e.key === 'Meta')) {
        move(g, g.lastClient, e.metaKey || e.ctrlKey)
      }
    }
    const keydown = (e: KeyboardEvent) => {
      updateModifier(e)
      if (!drag.current || isPlainZ(e) || ['Shift', 'Control', 'Alt', 'Meta', ' '].includes(e.key))
        return
      cancel()
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    const unsubscribe = store.subscribe(() => {
      const g = drag.current
      if (!g) return
      const { tx, selectedBoardId } = store.getState()
      if (g.tx ? tx !== g.tx : selectedBoardId !== g.board.id) release()
    })
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('keyup', updateModifier, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('keyup', updateModifier, true)
      window.removeEventListener('blur', cancel)
      unsubscribe()
      cancel()
      unbindActivity()
    }
  }, [store, move])

  return (
    <>
      {guides.length > 0 && (
        <svg className={s.overlay} data-mode="information" aria-hidden="true">
          {guides.map(({ axis, from, to }) => {
            const a = docToScreen(viewport, from)
            const b = docToScreen(viewport, to)
            return (
              <line
                key={axis}
                className={overlayStyles.snapLine}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
              />
            )
          })}
        </svg>
      )}
      {boards.map((board) => {
        const { x, y } = docToScreen(viewport, board.origin)
        return (
          <button
            key={board.id}
            type="button"
            className={s.boardLabel}
            data-artboard-label=""
            data-artboard-state={boardStates.get(board.id)}
            data-mode={boardStates.get(board.id) === 'selected' ? 'information' : undefined}
            aria-pressed={boardStates.get(board.id) === 'selected'}
            style={
              {
                left: x,
                top: y,
                '--board-width': `${board.size * viewport.zoom}px`,
              } as CSSProperties
            }
            onClick={(e) => {
              // Pointer activation happens on press; keyboard activation arrives as a zero-detail click.
              const input = canvasRef.current?.dataset
              if (e.detail === 0 && input?.pan !== 'drag' && input?.regionZoom !== 'drag')
                store.selectBoard(board.id)
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              e.stopPropagation()
              const canvas = canvasRef.current
              if (
                !canvas ||
                e.button !== 0 ||
                !e.isPrimary ||
                drag.current ||
                canvas.dataset.pan ||
                canvas.dataset.drawing ||
                store.isArtworkBusy()
              )
                return
              // Let a focused properties field commit against its original board before switching.
              e.currentTarget.focus({ preventScroll: true })
              if (!store.selectBoard(board.id)) return
              const r = canvas.getBoundingClientRect()
              drag.current = {
                id: e.pointerId,
                target: e.currentTarget,
                canvas,
                start: screenToDoc(store.getState().ui.viewport, {
                  x: e.clientX - r.left,
                  y: e.clientY - r.top,
                }),
                board,
                lastClient: { x: e.clientX, y: e.clientY },
                origin: board.origin,
                tx: null,
              }
              canvas.dataset.boardDrag = 'true'
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              e.stopPropagation()
              const g = drag.current
              if (g && e.pointerId === g.id)
                move(g, { x: e.clientX, y: e.clientY }, e.metaKey || e.ctrlKey)
            }}
            onPointerUp={(e) => {
              e.stopPropagation()
              const g = drag.current
              if (!g || e.pointerId !== g.id || e.button !== 0) return
              move(g, { x: e.clientX, y: e.clientY }, e.metaKey || e.ctrlKey)
              release()
              if (g.tx) store.commit()
            }}
            onPointerCancel={cancelPointer}
            onLostPointerCapture={cancelPointer}
          >
            {board.name}
          </button>
        )
      })}
    </>
  )

  function cancelPointer(e: PointerEvent<HTMLButtonElement>) {
    e.stopPropagation()
    const g = drag.current
    if (!g || e.pointerId !== g.id) return
    release()
    if (g.tx) store.cancel()
  }
}
