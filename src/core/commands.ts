import { produce } from 'immer'
import {
  emptyHistory,
  emptySelection,
  hasArtworkSelection,
  recordEntry,
  stepBack,
  stepForward,
  type HistoryEntry,
  type Selection,
} from './history'
import { artboardFor, type Artboard, type IconDoc } from './model'
import type { EditorState } from './store'

export type Recipe = (board: Artboard, draft: IconDoc) => void
export type Command = {
  label: string
  recipe: Recipe
  selectionAfter?: Selection
  activeBoardAfter?: string
  selectBoardAfter?: boolean
}

export type GestureFinish = { recipe: Recipe; activeBoardAfter: string }

type StateApi = {
  getState: () => EditorState
  setState: (patch: Partial<EditorState>) => void
}

// Misuse throws: dispatch or update outside a transaction, begin inside one, and dispatch inside one.
// Gesture ends are forgiving: commit or cancel with no open transaction is a no-op.
// undo and redo cancel an open transaction first, so the gesture's pre-drag doc is what gets undone.
export function createCommands(
  api: StateApi,
  notify: (doc: IconDoc) => void,
  selectionFor: (sel: Selection, doc: IconDoc, boardId: string) => Selection,
) {
  // Publish the committed document in the same transition as history, before subscribers run.
  const committed = (doc: IconDoc, replace = false): EditorState['committed'] => {
    const { version, workspace } = api.getState().committed
    return { doc, version: version + 1, workspace: workspace + (replace ? 1 : 0) }
  }

  // Records one entry and notifies, unless the recipe left the doc reference unchanged.
  const record = (entry: HistoryEntry, endGesture = false, selectBoardAfter = false): void => {
    const patch = endGesture ? { tx: null } : {}
    const { history, selectedBoardId } = api.getState()
    const selection = {
      selection: entry.selectionAfter,
      selectedBoardId:
        (selectBoardAfter || selectedBoardId === entry.boardAfterId) &&
        !hasArtworkSelection(entry.selectionAfter)
          ? entry.boardAfterId
          : null,
    }
    if (entry.before === entry.after) {
      api.setState({ ...patch, ...selection })
      return
    }
    api.setState({
      ...patch,
      doc: entry.after,
      committed: committed(entry.after),
      activeBoardId: entry.boardAfterId,
      ...selection,
      history: recordEntry(history, entry),
    })
    notify(entry.after)
  }

  const dispatch = (command: Command): void => {
    const { doc, selection, tx, activeBoardId } = api.getState()
    if (tx) throw new Error(`dispatch("${command.label}") during open transaction "${tx.label}"`)
    const after = produce(doc, (draft) => command.recipe(artboardFor(draft, activeBoardId), draft))
    const selectionBefore = selection
    const boardAfterId = artboardFor(after, command.activeBoardAfter ?? activeBoardId).id
    const selectionAfter = selectionFor(
      command.selectionAfter ?? (boardAfterId === activeBoardId ? selection : emptySelection),
      after,
      boardAfterId,
    )
    record(
      {
        boardBeforeId: activeBoardId,
        boardAfterId,
        label: command.label,
        before: doc,
        after,
        selectionBefore,
        selectionAfter,
      },
      false,
      command.selectBoardAfter,
    )
  }

  const cancel = (): void => {
    const { tx } = api.getState()
    if (!tx) return
    api.setState({ doc: tx.base, tx: null })
  }

  const begin = (label: string): void => {
    const { doc, selection, tx, activeBoardId } = api.getState()
    if (tx) throw new Error(`begin("${label}") while transaction "${tx.label}" is open`)
    api.setState({ tx: { boardId: activeBoardId, label, base: doc, selectionBefore: selection } })
  }

  const update = (recipe: Recipe): void => {
    const { tx } = api.getState()
    if (!tx) throw new Error('update() without an open transaction')
    const doc = produce(tx.base, (draft) => recipe(artboardFor(draft, tx.boardId), draft))
    const { selectedBoardId } = api.getState()
    api.setState({
      doc,
      selectedBoardId: doc.boards.some(({ id }) => id === selectedBoardId) ? selectedBoardId : null,
    })
  }

  const commit = (selectionAfter?: Selection, finish?: GestureFinish): void => {
    const { doc, selection, tx } = api.getState()
    if (!tx) return
    const after = finish
      ? produce(doc, (draft) => finish.recipe(artboardFor(draft, tx.boardId), draft))
      : doc
    const boardAfterId = artboardFor(after, finish?.activeBoardAfter ?? tx.boardId).id
    record(
      {
        boardBeforeId: tx.boardId,
        boardAfterId,
        label: tx.label,
        before: tx.base,
        after,
        selectionBefore: tx.selectionBefore,
        selectionAfter: selectionFor(selectionAfter ?? selection, after, boardAfterId),
      },
      true,
    )
  }

  // Swaps the whole document (New document). Drops any open transaction, history and selection.
  const replaceDocument = (doc: IconDoc): void => {
    api.setState({
      doc,
      committed: committed(doc, true),
      activeBoardId: doc.boards[0].id,
      selectedBoardId: null,
      tx: null,
      history: emptyHistory,
      selection: emptySelection,
    })
    notify(doc)
  }

  const undo = () => {
    cancel()
    const step = stepBack(api.getState().history)
    if (!step) return false
    const { entry } = step
    api.setState({
      doc: entry.before,
      committed: committed(entry.before),
      activeBoardId: entry.boardBeforeId,
      selectedBoardId: null,
      selection: selectionFor(entry.selectionBefore, entry.before, entry.boardBeforeId),
      history: step.history,
    })
    notify(entry.before)
    return true
  }

  const redo = () => {
    cancel()
    const step = stepForward(api.getState().history)
    if (!step) return false
    const { entry } = step
    api.setState({
      doc: entry.after,
      committed: committed(entry.after),
      activeBoardId: entry.boardAfterId,
      selectedBoardId: null,
      selection: selectionFor(entry.selectionAfter, entry.after, entry.boardAfterId),
      history: step.history,
    })
    notify(entry.after)
    return true
  }

  return {
    dispatch,
    updateDoc: (label: string, recipe: Recipe) => dispatch({ label, recipe }),
    replaceDocument,
    begin,
    update,
    commit,
    cancel,
    undo,
    redo,
    canUndo: () => api.getState().history.past.length > 0,
    canRedo: () => api.getState().history.future.length > 0,
  }
}
