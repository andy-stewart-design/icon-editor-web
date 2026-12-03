import type { EditorState } from '../../core/store'

export type ArtboardState = 'inactive' | 'active' | 'selected'

export function artboardState(
  boardId: string,
  gridBoardId: string,
  selectedBoardId: EditorState['selectedBoardId'],
): ArtboardState {
  if (boardId === selectedBoardId) return 'selected'
  return boardId === gridBoardId ? 'active' : 'inactive'
}
