import { useId, useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject } from 'react'
import { activeBoard, boardContent, initialWorkspaceViewport } from '../../core'
import { useEditor, useEditorStore } from '../../hooks/use-editor'
import { useArtboardResize } from '../../hooks/use-artboard-resize'
import { useToolInput } from '../../hooks/use-tool-input'
import { useViewportInput } from '../../hooks/use-viewport-input'
import { artboardState } from './artboard-state'
import ArtboardLabels from './artboard-labels'
import { ArtworkInk } from './artwork-ink'

import ContentLayer from './content-layer'
import GridLayer from './grid-layer'
import NodeOverlay from './node-overlay'
import SelectionOutline from './selection-outline'
import SelectionOverlay from './selection-overlay'
import ToolOverlay from './tool-overlay'
import s from './styles.module.css'

export default function Canvas({ shellRef }: { shellRef: RefObject<HTMLElement | null> }) {
  const store = useEditorStore()
  const ref = useRef<HTMLDivElement>(null)
  const zoomRegion = useViewportInput(ref, shellRef)
  // Tool handlers coexist with the viewport handlers: viewport pan takes the pointer when it starts first.
  const tools = useToolInput(ref)
  useArtboardResize(ref)
  const doc = useEditor((st) => st.doc)
  const board = useEditor(activeBoard)
  const inkId = useId()
  const selectedBoardId = useEditor((st) => st.selectedBoardId)
  const boardStates = new Map(
    doc.boards.map((item) => [item.id, artboardState(item.id, board.id, selectedBoardId)]),
  )
  const preview = tools.primitives.find((p) => p.kind === 'contourPreview')
  // Use the same temporary geometry for the styled path and its selection outline.
  // Nothing outside these render layers reads the preview as document state.
  const displayDoc = useMemo(() => {
    const content = boardContent(board)
    if (!preview) return content
    return {
      ...content,
      shapes: content.shapes.map((shape) =>
        shape.id === preview.shapeId && shape.subpaths.includes(preview.previous)
          ? {
              ...shape,
              subpaths: shape.subpaths.map((sp) => (sp === preview.previous ? preview.next : sp)),
            }
          : shape,
      ),
    }
  }, [board, preview])
  // The first non-zero measurement frames the workspace, so a measured canvas means a fitted view.
  // Layers stay unrendered until then, so the default viewport never paints.
  const ready = useEditor((st) => st.ui.canvasSize.width > 0 && st.ui.canvasSize.height > 0)

  // Layout effect: the first measurement and fit happen before the browser paints, so the default
  // viewport never flashes on load. The ResizeObserver then handles later size changes.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (width: number, height: number) => {
      const { doc, ui } = store.getState()
      const prev = ui.canvasSize
      if (width === prev.width && height === prev.height) return
      const canvasSize = { width, height }
      // The first non-zero measurement fits the workspace; later resizes keep the current view.
      const first = prev.width === 0 && prev.height === 0 && width > 0 && height > 0
      store.setUi(
        first
          ? { canvasSize, viewport: initialWorkspaceViewport(canvasSize, doc) }
          : { canvasSize },
      )
    }
    const rect = el.getBoundingClientRect()
    measure(rect.width, rect.height)
    const observer = new ResizeObserver(([entry]) =>
      measure(entry.contentRect.width, entry.contentRect.height),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [store])

  return (
    <div
      ref={ref}
      className={s.canvas}
      style={{ '--tool-cursor': tools.cursor } as CSSProperties}
      data-mode="inset"
      {...tools.handlers}
    >
      {ready && (
        <>
          {doc.boards.map((item) => (
            <GridLayer key={item.id} board={item} visualState={boardStates.get(item.id)} />
          ))}
          <GridLayer board={board} gridOnly />
          <ArtworkInk id={inkId} boards={doc.boards} />
          {doc.boards.map((item) => (
            <ContentLayer
              key={item.id}
              origin={item.origin}
              inkSource={inkId}
              doc={item === board ? displayDoc : boardContent(item)}
            />
          ))}
          <SelectionOutline doc={displayDoc} />
          <SelectionOverlay />
          <NodeOverlay />
          <ToolOverlay primitives={tools.primitives} inkSource={inkId} />
          <ArtboardLabels canvasRef={ref} boardStates={boardStates} />
          {zoomRegion && (
            <svg className={`${s.overlay} ${s.regionZoomOverlay}`} aria-hidden="true">
              <rect {...zoomRegion} data-mode="information" />
            </svg>
          )}
        </>
      )}
    </div>
  )
}
