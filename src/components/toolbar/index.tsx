import { Popover } from "@base-ui/react/popover";

import {
  activeBoard,
  addArtboard,
  workspaceViewport,
  createDefaultDoc,
  fitViewport,
} from "../../core";
import { useEditor, useEditorStore } from "../../hooks/use-editor";
import DrawingTools from "../drawing-tools";
import Select from "../core/select";
import CopySvgButton from "../copy-svg-button";

import s from "./styles.module.css";

const SNAP_INCS = [
  { value: 1, label: 1 },
  { value: 0.5, label: 0.5 },
  { value: 0.25, label: 0.25 },
] as const;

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

export default function Toolbar() {
  const store = useEditorStore();
  const showGrid = useEditor((e) => e.ui.showGrid);
  const showSubgrid = useEditor((e) => e.ui.showSubgrid);
  const snapEnabled = useEditor((e) => e.ui.snapEnabled);
  const snapIncrement = useEditor((e) => e.ui.snapIncrement);
  const zoom = useEditor((e) => e.ui.viewport.zoom);
  const editing = useEditor((e) => e.tx !== null);
  // const activeTool = useEditor((e) => e.ui.activeTool);

  const fit = () => {
    const state = store.getState();
    const { ui } = state;
    const { size, origin } = activeBoard(state);
    store.setUi({
      viewport: workspaceViewport(
        fitViewport(ui.canvasSize, size, size),
        origin,
      ),
    });
  };

  // Autosave persists the replacement through subscribeCommitted.
  const newDocument = () => {
    const msg = "Start a new document? The current one will be replaced.";
    if (!window.confirm(msg)) return;
    store.replaceDocument(createDefaultDoc());
    fit();
  };

  return (
    <div className={s.toolbar}>
      <div className={s.column}>
        <Popover.Root>
          <Popover.Trigger className={s.button}>Menu</Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner sideOffset={2} align="start">
              <Popover.Popup className={s.popover}>
                <Popover.Viewport className={s.viewport}>
                  <button onClick={newDocument}>New document</button>
                  <button
                    disabled={editing}
                    onClick={() => {
                      const { doc, activeBoardId } = store.getState();
                      store.dispatch(addArtboard(doc, activeBoardId));
                    }}
                  >
                    Add artboard
                  </button>
                  <div className={s.row}>
                    <hr />
                  </div>
                  <label className={s.checkbox}>
                    <span>Show grid</span>
                    <input
                      type="checkbox"
                      checked={showGrid}
                      onChange={(e) =>
                        store.setUi({ showGrid: e.target.checked })
                      }
                    />
                  </label>
                  <label className={s.checkbox}>
                    <span>Show subgrid</span>
                    <input
                      type="checkbox"
                      checked={showSubgrid}
                      onChange={(e) =>
                        store.setUi({ showSubgrid: e.target.checked })
                      }
                    />
                  </label>
                  <label className={s.checkbox}>
                    <span>Snap to grid</span>
                    <input
                      type="checkbox"
                      checked={snapEnabled}
                      onChange={(e) =>
                        store.setUi({ snapEnabled: e.target.checked })
                      }
                    />
                  </label>
                  <div className={s.row}>
                    <Select
                      label="Snap increment"
                      items={SNAP_INCS}
                      value={snapIncrement}
                      onValueChange={(
                        inc: (typeof SNAP_INCS)[number]["value"],
                      ) => store.setUi({ snapIncrement: inc })}
                    />
                  </div>
                </Popover.Viewport>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>

      <div className={s.column} role="group" aria-label="Drawing tool">
        <DrawingTools />
        {/*{activeTool === "rect" && <RadiusInput store={store} />}*/}
      </div>

      <div className={s.column}>
        <CopySvgButton />
        <span className={s.zoom}>{`${Math.round(zoom * 100)}%`}</span>
      </div>
    </div>
  );
}
