export const documentLabel = ({ id, boards }: { id: string; boards: string[] }) =>
  `Untitled (${boards.join(', ')} · ${id.slice(0, 8)})`
