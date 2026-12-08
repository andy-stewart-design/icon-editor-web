import { docToScreen, type Artboard, type Pt } from '../../core'
import { useEditor } from '../../hooks/use-editor'

// A paint server, not a second geometry pass: all boards contribute to the same ink map.
// Use screen pixels to match the rounded GridLayer edges, including on overlapping boards.
export function ArtworkInk({ id, boards }: { id: string; boards: readonly Artboard[] }) {
  const viewport = useEditor((st) => st.ui.viewport)
  const { width, height } = useEditor((st) => st.ui.canvasSize)
  return (
    <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
      <defs>
        <pattern id={id} patternUnits="userSpaceOnUse" width={width} height={height}>
          <rect width={width} height={height} fill="var(--editor-color-workspace-artwork)" />
          {boards.map((board) => {
            const { x, y } = docToScreen(viewport, board.origin)
            const extent = board.size * viewport.zoom
            const left = Math.round(x)
            const top = Math.round(y)
            return (
              <rect
                key={board.id}
                x={left}
                y={top}
                width={Math.round(x + extent) - left}
                height={Math.round(y + extent) - top}
                fill="var(--editor-color-artwork)"
              />
            )
          })}
        </pattern>
      </defs>
    </svg>
  )
}

// Undo the board-local transform so the paint stays fixed to the workspace.
export function LocalArtworkInk({
  id,
  source,
  screen,
  zoom,
}: {
  id: string
  source: string
  screen: Pt
  zoom: number
}) {
  return (
    <defs>
      <pattern
        id={id}
        href={`#${source}`}
        patternTransform={`scale(${1 / zoom}) translate(${-screen.x} ${-screen.y})`}
      />
    </defs>
  )
}
