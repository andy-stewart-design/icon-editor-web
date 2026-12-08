import { Popover } from '@base-ui/react/popover'

import { useRef, useState } from 'react'
import { addArtboard } from '../../core'
import type { Session } from '../../platform/persistence'
import DocumentLibraryDialog, { type DocumentLibraryActions } from '../document-library-dialog'
import { useEditor, useEditorStore } from '../../hooks/use-editor'
import Select from '../core/select'
import Checkbox from '../core/checkbox'
import DrawingTools from '../drawing-tools'
import AgentConnectionDialog from '../agent-connection-dialog'
import CopySvgButton from '../copy-svg-button'

import s from './styles.module.css'
import IconMenu from '../core/icons/menu'

const SNAP_INCS = [
  { value: 1, label: 1 },
  { value: 0.5, label: 0.5 },
  { value: 0.25, label: 0.25 },
] as const

// The text is kept as typed, so a half-entered value such as "" or "1." is not overwritten. Each valid
// number goes to the store, clamped to 0 or more. Blur shows the stored value again.
// function RadiusInput({ store }: { store: EditorStore }) {
//   const [text, setText] = useState(() =>
//     String(store.getState().ui.rectRadius),
//   );
//   return (
//     <label className={s.field}>
//       Corner radius
//       <input
//         type="number"
//         className={s.input}
//         min={0}
//         step={0.5}
//         value={text}
//         onChange={(e) => {
//           setText(e.target.value);
//           const n = Number.parseFloat(e.target.value);
//           if (Number.isFinite(n)) store.setUi({ rectRadius: Math.max(0, n) });
//         }}
//         onBlur={() => setText(String(store.getState().ui.rectRadius))}
//       />
//     </label>
//   );
// }

export default function Toolbar({ session }: { session: Session }) {
  const store = useEditorStore()
  const showGrid = useEditor((e) => e.ui.showGrid)
  const showSubgrid = useEditor((e) => e.ui.showSubgrid)
  const snapEnabled = useEditor((e) => e.ui.snapEnabled)
  const snapIncrement = useEditor((e) => e.ui.snapIncrement)
  const zoom = useEditor((e) => e.ui.viewport.zoom)
  const editing = useEditor((e) => e.tx !== null)
  // const activeTool = useEditor((e) => e.ui.activeTool);

  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const popoverRef = useRef<Popover.Root.Actions>(null)

  const menuTrigger = useRef<HTMLButtonElement>(null)
  const libraryRef = useRef<DocumentLibraryActions>(null)

  async function newDocument() {
    setCreating(true)
    setError('')
    try {
      await session.switchDocument(null, () =>
        window.confirm(
          'Storage is unavailable. Start a temporary document and leave this workspace? Unsaved changes will be lost.',
        ),
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create a document. Try again.')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className={s.toolbar} data-mode="elevation">
      <div className={s.column}>
        <Popover.Root actionsRef={popoverRef}>
          <Popover.Trigger ref={menuTrigger} className={s.trigger} aria-label="Open menu">
            <IconMenu size={16} />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner data-editor-portal sideOffset={2} align="start">
              <Popover.Popup className={s.popover} data-mode="overlay">
                <Popover.Viewport className={s.viewport}>
                  <button
                    className={s.action}
                    disabled={editing}
                    onClick={() => {
                      const { doc, activeBoardId } = store.getState()
                      store.dispatch(addArtboard(doc, activeBoardId))
                      popoverRef.current?.close()
                    }}
                  >
                    Add artboard
                  </button>

                  <hr className={s.hr} />

                  <button
                    type="button"
                    className={s.action}
                    disabled={editing}
                    onClick={() => {
                      popoverRef.current?.close()
                      libraryRef.current?.show()
                    }}
                  >
                    All documents
                  </button>
                  <button
                    className={s.action}
                    disabled={editing || creating}
                    onClick={() => {
                      newDocument()
                      popoverRef.current?.close()
                    }}
                  >
                    New document
                  </button>

                  <hr className={s.hr} />

                  <Checkbox
                    label="Show grid"
                    checked={showGrid}
                    onChange={(e) => store.setUi({ showGrid: e.target.checked })}
                  />
                  <Checkbox
                    label="Show subgrid"
                    checked={showSubgrid}
                    onChange={(e) => store.setUi({ showSubgrid: e.target.checked })}
                  />
                  <Checkbox
                    label="Snap to grid"
                    checked={snapEnabled}
                    onChange={(e) => store.setUi({ snapEnabled: e.target.checked })}
                  />
                  <Select
                    label="Snap increment"
                    items={SNAP_INCS}
                    value={snapIncrement}
                    onValueChange={(v) => store.setUi({ snapIncrement: v })}
                  />
                </Popover.Viewport>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
        <DocumentLibraryDialog ref={libraryRef} session={session} />
        {creating && <span role="status">Creating document…</span>}
        {error && (
          <span role="alert" data-mode="alert" className={s.error}>
            {error}
          </span>
        )}
      </div>

      <div className={s.column} role="group" aria-label="Drawing tool">
        <DrawingTools />
        {/*{activeTool === "rect" && <RadiusInput store={store} />}*/}
      </div>

      <div className={s.column}>
        <span className={s.zoom}>{`${Math.round(zoom * 100)}%`}</span>
        <CopySvgButton />
        <AgentConnectionDialog />
      </div>
    </div>
  )
}
