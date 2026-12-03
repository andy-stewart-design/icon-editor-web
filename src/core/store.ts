import { createStore } from 'zustand/vanilla'
import { createCommands, type Command, type GestureFinish, type Recipe } from './commands'
import {
  emptyHistory,
  emptySelection,
  hasArtworkSelection,
  pruneSelection,
  withoutSegment,
  type HistoryState,
  type Selection,
} from './history'
import { captureClipboard, pasteClipboard, type Clipboard } from './commands/clipboard'
import { deleteArtboard, pasteArtboard } from './commands/artboards'
import { artboardFor, boardContent, type Artboard, type IconDoc } from './model'
import type { LoadResult, SaveStatus } from './persistence'
import { boardViewport, screenToDoc, type Size, type Viewport } from './viewport'

export type ActiveTool = 'select' | 'pen' | 'line' | 'rect' | 'ellipse'
export type EditMode = 'shape' | 'node'
export type SnapIncrement = 1 | 0.5 | 0.25

export type UiState = {
  viewport: Viewport
  canvasSize: Size // measured canvas element size in CSS px; 0 × 0 until the first measurement
  showGrid: boolean
  showSubgrid: boolean
  snapEnabled: boolean
  snapIncrement: SnapIncrement
  mode: EditMode
  activeTool: ActiveTool
  rectRadius: number // requested corner radius for the Rectangle tool, in doc units
  saveStatus: SaveStatus // 'failing' while the last save attempt failed
  loadNotice: LoadResult['notice'] // set on boot when the stored document was replaced
}

// An open gesture: `base` is the doc at begin(), and every update() recomputes from it.
export type Transaction = {
  boardId: string
  label: string
  base: IconDoc
  selectionBefore: Selection
}

export type EditorState = {
  doc: IconDoc
  committed: { doc: IconDoc; version: number; workspace: number }
  activeBoardId: string
  // Explicit label selection is transient; the active board remains the editing context.
  selectedBoardId: string | null
  selection: Selection
  ui: UiState
  history: HistoryState
  tx: Transaction | null
}

export function activeBoard(state: Pick<EditorState, 'doc' | 'activeBoardId'>) {
  return artboardFor(state.doc, state.activeBoardId)
}

export function activeContent(state: Pick<EditorState, 'doc' | 'activeBoardId'>) {
  return boardContent(activeBoard(state))
}

export function activeViewport(state: Pick<EditorState, 'doc' | 'activeBoardId' | 'ui'>) {
  return boardViewport(state.ui.viewport, activeBoard(state).origin)
}

export const defaultUi: UiState = {
  viewport: { zoom: 16, panX: 0, panY: 0 },
  canvasSize: { width: 0, height: 0 },
  showGrid: true,
  showSubgrid: false,
  snapEnabled: true,
  snapIncrement: 0.5,
  mode: 'shape',
  activeTool: 'select',
  rectRadius: 0,
  saveStatus: 'ok',
  loadNotice: null,
}

export const isNodeSelect = (ui: Pick<UiState, 'mode' | 'activeTool'>): boolean =>
  ui.mode === 'node' && ui.activeTool === 'select'

// Routing includes the mode for Select and Pen, but primitives have only a Shape context.
export const toolContext = ({ mode, activeTool }: Pick<UiState, 'mode' | 'activeTool'>) =>
  activeTool === 'select' || activeTool === 'pen' ? (`${mode}-${activeTool}` as const) : activeTool

function updateUi(ui: UiState, patch: Partial<UiState>, selection: Selection): UiState {
  const next = { ...ui, ...patch }
  if (next.activeTool !== 'select' && next.activeTool !== 'pen') {
    if (patch.activeTool !== undefined) next.mode = 'shape'
    else if (next.mode === 'node') next.activeTool = 'select'
  }
  // Only redirect on entry; selection loss must not retire an active Node Pen.
  if (
    selection.shapeIds.length === 0 &&
    toolContext(next) === 'node-pen' &&
    toolContext(ui) !== 'node-pen'
  ) {
    next.mode = 'shape'
  }
  return next
}

export type Listener = (doc: IconDoc) => void

// Deliberately omits setState: documents change only through the command API below.
type HistoryInput = {
  before: (direction: 'undo' | 'redo') => boolean
  after: (applied: boolean, direction: 'undo' | 'redo') => void
}

export type EditorStore = {
  getState: () => EditorState
  subscribe: (listener: () => void) => () => void
  activateBoard: (id: string) => void
  selectBoard: (id: string) => boolean
  clearBoardSelection: () => void
  setSelection: (selection: Selection) => void
  setUi: (patch: Partial<UiState>) => void
  dispatch: (command: Command) => void
  updateDoc: (label: string, recipe: Recipe) => void
  replaceDocument: (doc: IconDoc) => void
  begin: (label: string) => void
  update: (recipe: Recipe) => void
  commit: (selectionAfter?: Selection, finish?: GestureFinish) => void
  cancel: () => void
  bindArtworkActivity: (isActive: () => boolean) => () => void
  isArtworkBusy: () => boolean
  bindHistoryInput: (input: HistoryInput) => () => void
  undo: () => void
  redo: () => void
  clipboard: (action: 'copy' | 'cut' | 'paste') => void
  canUndo: () => boolean
  canRedo: () => boolean
  subscribeCommitted: (listener: Listener) => () => void
}

export function createEditorStore(initialDoc: IconDoc): EditorStore {
  const api = createStore<EditorState>()(() => ({
    doc: initialDoc,
    committed: { doc: initialDoc, version: 0, workspace: 0 },
    activeBoardId: initialDoc.boards[0].id,
    selectedBoardId: null,
    selection: emptySelection,
    ui: defaultUi,
    history: emptyHistory,
    tx: null,
  }))
  const listeners = new Set<Listener>()
  const selectionFor = (sel: Selection, doc: IconDoc, boardId: string) =>
    pruneSelection(
      isNodeSelect(api.getState().ui) ? sel : withoutSegment(sel),
      artboardFor(doc, boardId),
    )
  const commands = createCommands(api, (doc) => listeners.forEach((l) => l(doc)), selectionFor)
  const artworkActivity = new Set<() => boolean>()
  let historyInput: HistoryInput | undefined
  let navigating = false
  const navigate = (direction: 'undo' | 'redo') => {
    if (navigating) return
    navigating = true
    const input = historyInput
    let applied = false
    try {
      applied = !input?.before(direction) && commands[direction]()
    } finally {
      try {
        if (historyInput === input) input?.after(applied, direction)
      } finally {
        navigating = false
      }
    }
  }
  let clipboard: Clipboard | { kind: 'board'; board: Artboard } | undefined
  // Preserve the distinction between an invalid node pick and a whole-shape pick for copy/cut.
  // Paste still uses the live, pruned selection to pick its destination.
  const invalidNodePicks = new WeakSet<Selection>()
  const setUi: EditorStore['setUi'] = (patch) => {
    const { ui, selection } = api.getState()
    const next = updateUi(ui, patch, selection)
    api.setState({
      ui: next,
      selection: isNodeSelect(next) ? selection : withoutSegment(selection),
    })
  }
  const isArtworkBusy = () => {
    if (api.getState().tx) return true
    for (const isActive of artworkActivity) if (isActive()) return true
    return false
  }
  return {
    getState: api.getState,
    subscribe: api.subscribe,
    activateBoard: (id) => {
      const { doc, tx, activeBoardId } = api.getState()
      if (!tx && id !== activeBoardId && doc.boards.some((board) => board.id === id)) {
        api.setState({ activeBoardId: id, selectedBoardId: null, selection: emptySelection })
      }
    },
    selectBoard: (id) => {
      if (isArtworkBusy() || !api.getState().doc.boards.some((board) => board.id === id))
        return false
      api.setState({ activeBoardId: id, selectedBoardId: id, selection: emptySelection })
      return true
    },
    clearBoardSelection: () => {
      if (api.getState().selectedBoardId !== null) api.setState({ selectedBoardId: null })
    },
    setSelection: (selection) => {
      const { doc, activeBoardId } = api.getState()
      const next = selectionFor(selection, doc, activeBoardId)
      if (selection.nodes.length && !next.nodes.length) invalidNodePicks.add(next)
      api.setState({ selection: next, ...(hasArtworkSelection(next) && { selectedBoardId: null }) })
    },
    setUi,
    clipboard: (action) => {
      const state = api.getState()
      const { selection, ui, tx } = state
      if (tx || (state.selectedBoardId !== null && isArtworkBusy())) return
      if (action === 'paste' && clipboard?.kind === 'board') {
        if (!isArtworkBusy())
          commands.dispatch(pasteArtboard(state.doc, state.activeBoardId, clipboard.board))
        return
      }
      if (action !== 'paste' && state.selectedBoardId !== null) {
        if (action === 'cut' && state.doc.boards.length === 1) return
        const board = state.doc.boards.find(({ id }) => id === state.selectedBoardId)
        if (!board) return
        // Committed boards are immutable snapshots, including their nested artwork.
        clipboard = { kind: 'board', board }
        if (action === 'cut') commands.dispatch(deleteArtboard())
        return
      }
      // Artwork payloads paste into the active board, even with explicit board selection.
      // Empty artwork selections on copy/cut leave the existing clipboard intact.
      const doc = activeContent(state)
      const nodeSelect = isNodeSelect(ui)
      if (action === 'paste') {
        if (!clipboard || clipboard.kind === 'board') return
        const payload = clipboard
        const { width, height } = ui.canvasSize
        // Keep the original placement until the canvas has a visible area.
        const center =
          width > 0 && height > 0
            ? screenToDoc(activeViewport(state), { x: width / 2, y: height / 2 })
            : undefined
        const command = pasteClipboard(doc, selection, nodeSelect, payload, center)
        if (!command) return
        commands.dispatch(command)
        if (payload.kind === 'points' && !nodeSelect) setUi({ activeTool: 'select', mode: 'node' })
      } else {
        if (nodeSelect && invalidNodePicks.has(selection)) return
        const captured = captureClipboard(doc, selection, nodeSelect, action === 'cut')
        if (!captured) return
        clipboard = captured.payload
        if (captured.command) commands.dispatch({ ...captured.command, label: 'Cut' })
      }
    },
    ...commands,
    bindArtworkActivity: (isActive) => {
      artworkActivity.add(isActive)
      return () => {
        artworkActivity.delete(isActive)
      }
    },
    isArtworkBusy,
    bindHistoryInput: (input) => {
      historyInput = input
      return () => {
        if (historyInput === input) historyInput = undefined
      }
    },
    undo: () => navigate('undo'),
    redo: () => navigate('redo'),
    subscribeCommitted: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
