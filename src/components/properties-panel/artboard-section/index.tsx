import { useSyncExternalStore } from 'react'
import { useAgentConnection } from '../../../agent/connection'
import Select from '../../../components/core/select'
import {
  activeBoard,
  deleteArtboard,
  duplicateArtboard,
  renameArtboard,
  resizeArtboard,
  setArtboardLinecap,
  setArtboardLinejoin,
  setArtboardStrokeWidth,
  setArtboardScaleOnResize,
  setArtboardClipToArtboard,
  validateArtboardSize,
  validateStrokeWidth,
  type Linecap,
  type Linejoin,
} from '../../../core'
import { useEditor, useEditorStore } from '../../../hooks/use-editor'
import Checkbox from '../../core/checkbox'
import IconDuplicate from '../../core/icons/duplicate'
import IconEdit from '../../core/icons/edit'
import IconTrash from '../../core/icons/trash'
import NumberInput from '../../core/number-input'
import s from './styles.module.css'

const CAPS = [
  { value: 'round', label: 'Round' },
  { value: 'butt', label: 'Butt' },
  { value: 'square', label: 'Square' },
] as const satisfies readonly { value: Linecap; label: string }[]

const JOINS = [
  { value: 'round', label: 'Round' },
  { value: 'miter', label: 'Miter' },
  { value: 'bevel', label: 'Bevel' },
] as const satisfies readonly { value: Linejoin; label: string }[]

function AgentGrant({ boardId }: { boardId: string }) {
  const { agent, state } = useAgentConnection()
  const token = agent?.getToken()
  const checked = useSyncExternalStore(
    agent?.subscribeGrants ?? (() => () => {}),
    () => token !== undefined && (agent?.canEdit(token, boardId) ?? false),
  )
  if (!agent || state.status !== 'connected' || token === undefined) return null
  return (
    <Checkbox
      label="Agent can edit"
      checked={checked}
      onChange={(event) => agent.setGrant(token, boardId, event.target.checked)}
    />
  )
}

export default function ArtboardSection() {
  const store = useEditorStore()
  const board = useEditor(activeBoard)
  const canDelete = useEditor((e) => e.doc.boards.length > 1)
  const editing = useEditor((e) => e.tx !== null)

  return (
    <section className={s.section} aria-labelledby="artboard-section-heading">
      <h2 id="artboard-section-heading" className={s.heading}>
        Artboard
      </h2>
      <div className={s.rows}>
        <div role="group" aria-label="Active artboard" className={s.artboard}>
          <span>{board.name}</span>
          <div className={s.actions}>
            <button
              type="button"
              disabled={editing}
              onClick={() => {
                const name = window.prompt('Artboard name', board.name)
                if (name !== null) store.dispatch(renameArtboard(name))
              }}
              aria-label="Rename"
            >
              <IconEdit size={16} />
            </button>
            <button
              type="button"
              disabled={editing}
              onClick={() => {
                const { doc, activeBoardId } = store.getState()
                store.dispatch(duplicateArtboard(doc, activeBoardId))
              }}
              aria-label="Duplicate"
            >
              <IconDuplicate size={16} />
            </button>
            <button
              type="button"
              disabled={editing || !canDelete}
              onClick={() => store.dispatch(deleteArtboard())}
              aria-label="Delete"
            >
              <IconTrash size={16} />
            </button>
          </div>
        </div>

        <AgentGrant boardId={board.id} />

        <NumberInput
          key={board.id}
          id="artboard-size"
          disabled={editing}
          label="Size"
          value={board.size}
          validate={validateArtboardSize}
          onCommit={(n) => store.dispatch(resizeArtboard(n))}
        />

        <Checkbox
          label="Scale on resize"
          checked={board.scaleOnResize}
          disabled={editing}
          onChange={(e) => store.dispatch(setArtboardScaleOnResize(e.target.checked))}
        />

        <Checkbox
          label="Clip content"
          checked={board.clipToArtboard}
          disabled={editing}
          onChange={(e) => store.dispatch(setArtboardClipToArtboard(e.target.checked))}
        />

        <NumberInput
          key={`${board.id}:stroke`}
          id="artboard-stroke-width"
          disabled={editing}
          step={0.5}
          label="Stroke width"
          value={board.strokeWidth}
          validate={validateStrokeWidth}
          onCommit={(n) => store.dispatch(setArtboardStrokeWidth(n))}
        />

        <Select
          disabled={editing}
          label="Stroke cap"
          items={CAPS}
          value={board.linecap}
          onValueChange={(v) => store.dispatch(setArtboardLinecap(v))}
        />

        <Select
          disabled={editing}
          label="Stroke join"
          items={JOINS}
          value={board.linejoin}
          onValueChange={(v) => store.dispatch(setArtboardLinejoin(v))}
        />
      </div>
    </section>
  )
}
