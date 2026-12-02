import { useMemo } from 'react'
import {
  isNodeSelect,
  nodePanelState,
  resetSelectedCornerRadius,
  setNodePosition,
  setSelectedNodesMode,
  setSelectedCornerRadius,
  validateCornerRadius,
  validateBoundsCoord,
  type NodePanelMode,
} from '../../../core'
import { useEditor, useEditorStore, useActiveContent } from '../../../hooks/use-editor'
import NumberInput from '../../core/number-input'
import s from './styles.module.css'
import Select from '../../core/select'

const MODES = [
  { value: 'straight', label: 'Straight' },
  { value: 'free', label: 'Free' },
  { value: 'smooth', label: 'Smooth' },
  { value: 'symmetric', label: 'Symmetric' },
] as const satisfies readonly { value: NodePanelMode; label: string }[]

// Shown with the Node tool when nodes are selected. X and Y set the selected nodes' anchors (an axis shows Mixed when
// the nodes differ). The mode control sets the mode of every selected node.
export default function NodeSection() {
  const store = useEditorStore()
  const active = useEditor((e) => isNodeSelect(e.ui))
  const doc = useActiveContent()
  const selection = useEditor((e) => e.selection)

  const state = useMemo(
    () => (active ? nodePanelState(doc, selection) : null),
    [active, doc, selection],
  )
  if (!state) return null

  const mode = state.mode === 'mixed' ? undefined : state.mode

  return (
    <section className={s.section} aria-labelledby="node-section-heading">
      <h2 id="node-section-heading" className={s.heading}>
        Node
        <span className={s.count}>{state.count} selected</span>
      </h2>
      <div className={s.rows}>
        <div className={s.pair}>
          <NumberInput
            id="node-x"
            label="X"
            value={state.x}
            validate={validateBoundsCoord}
            onCommit={(n) => store.dispatch(setNodePosition(store.getState().selection, { x: n }))}
          />
          <NumberInput
            id="node-y"
            label="Y"
            value={state.y}
            validate={validateBoundsCoord}
            onCommit={(n) => store.dispatch(setNodePosition(store.getState().selection, { y: n }))}
          />
        </div>

        <Select
          label="Handle mode"
          items={MODES}
          value={mode}
          onValueChange={(v) => store.dispatch(setSelectedNodesMode(store.getState().selection, v))}
        />
        {state.cornerRadius !== undefined && (
          <NumberInput
            id="node-corner-radius"
            label="Corner radius"
            value={state.cornerRadius}
            exact
            commitUnchanged
            overridden={state.hasCornerRadiusOverride}
            onReset={() => store.dispatch(resetSelectedCornerRadius(store.getState().selection))}
            validate={validateCornerRadius}
            onCommit={(radius) =>
              store.dispatch(setSelectedCornerRadius(store.getState().selection, radius))
            }
          />
        )}
        {state.hasUnsupportedCurve && (
          <p className={s.label}>Corner radius is not supported where two curves meet.</p>
        )}
      </div>
    </section>
  )
}
