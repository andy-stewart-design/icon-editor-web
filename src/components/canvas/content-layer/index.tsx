import { useId, useLayoutEffect, useRef } from 'react'
import {
  docToScreen,
  presentationAttributes,
  serializeBody,
  type BoardContent,
  type Pt,
} from '../../../core'
import { useEditor } from '../../../hooks/use-editor'
import { LocalArtworkInk } from '../artwork-ink'
import s from './styles.module.css'

export default function ContentLayer({
  doc,
  origin,
  inkSource,
}: {
  doc: BoardContent
  origin: Pt
  inkSource: string
}) {
  const vp = useEditor((e) => e.ui.viewport)
  const ref = useRef<SVGGElement>(null)
  const inkId = useId()

  // Share paint and paths with export; the editor owns layout and overflow.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    for (const [name, value] of presentationAttributes(doc)) {
      el.setAttribute(name, value)
    }
    el.innerHTML = serializeBody(doc)
  }, [doc])

  const screen = docToScreen(vp, origin)
  const px = doc.size * vp.zoom

  return (
    <svg
      className={s.content}
      overflow={doc.clipToArtboard ? 'hidden' : 'visible'}
      viewBox={`0 0 ${doc.size} ${doc.size}`}
      style={{ left: screen.x, top: screen.y, width: px, height: px }}
    >
      {!doc.clipToArtboard && (
        <LocalArtworkInk id={inkId} source={inkSource} screen={screen} zoom={vp.zoom} />
      )}
      <g
        ref={ref}
        style={doc.clipToArtboard ? undefined : { stroke: `url("#${inkId}") currentColor` }}
      />
    </svg>
  )
}
