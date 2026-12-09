import { boardContent, createDefaultDoc, parseIconDoc, type IconDoc } from './model'
import { serializeSvg } from './serialize'

// Minimal async key-value port; the browser adapter (IndexedDB) lives in src/platform.
export interface KeyValueStore {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export type DocumentRows = readonly (readonly [string, unknown])[]
export type DocumentBatch = { writes: DocumentRows; deletes: readonly string[] }

export interface DocumentStore extends KeyValueStore {
  // Apply all writes and deletions in a single transaction.
  batch(writes: readonly (readonly [string, unknown])[], deletes?: readonly string[]): Promise<void>
  documentRows(): Promise<DocumentRows>
  // Choose changes synchronously from the snapshot within the same read/write transaction.
  updateDocumentRows(update: (rows: DocumentRows) => DocumentBatch): Promise<void>
}

function decodeRow(key: string, raw: unknown) {
  const parsed = parseIconDoc(raw)
  return parsed.kind === 'ok' && docKey(parsed.doc.id) === key ? parsed.doc : null
}

// Metadata lives alongside the document in the same row and is ignored by the document parser.
export const artworkRow = (doc: IconDoc) => ({ ...doc, savedEditAt: Date.now() })

export async function validDocumentRows(kv: Pick<DocumentStore, 'documentRows'>) {
  return decodeDocumentRows(await kv.documentRows())
}

export function decodeDocumentRows(rows: DocumentRows) {
  return rows.flatMap(([key, raw]) => {
    const doc = key.startsWith('doc:') ? decodeRow(key, raw) : null
    if (!doc) return []
    const time = (raw as { savedEditAt?: unknown }).savedEditAt
    return [
      { doc, savedEditAt: typeof time === 'number' && Number.isFinite(time) ? time : -Infinity },
    ]
  })
}

export function describeDocument(doc: IconDoc) {
  // An open single-node subpath only moves the pen; it draws nothing.
  const firstArtwork = doc.boards.find((board) =>
    board.shapes.some((shape) =>
      shape.subpaths.some(({ nodes, closed }) => nodes.length > 1 || (closed && nodes.length > 0)),
    ),
  )
  return {
    id: doc.id,
    boards: doc.boards.map((board) => board.name),
    previewSvg: firstArtwork ? serializeSvg(boardContent(firstArtwork)) : null,
  }
}

export async function listDocuments(kv: Pick<DocumentStore, 'documentRows'>) {
  return (await validDocumentRows(kv)).map(({ doc }) => describeDocument(doc))
}

export async function readDocument(kv: KeyValueStore, id: string) {
  const key = docKey(id)
  return decodeRow(key, await kv.get(key))
}

export const CURRENT_KEY = 'current'
export const docKey = (id: string): string => `doc:${id}`
const backupKey = (id: string | null, timestamp: number): string =>
  `backup:${id ?? 'unknown'}:${timestamp}`

export type LoadResult = { doc: IconDoc; notice: null | 'recovered'; restored: boolean }

// Resolves with a document in every recoverable case. Rejects only when storage itself fails.
export async function loadDocument(kv: KeyValueStore, now: () => number): Promise<LoadResult> {
  const fresh = (notice: LoadResult['notice']): LoadResult => ({
    doc: createDefaultDoc(),
    notice,
    restored: false,
  })

  // Keeps the unreadable value under a fresh backup key, probing past existing keys so nothing is overwritten.
  // If the backup fails we still open a new doc: its id is new, so no stored record is overwritten either way.
  const recover = async (id: string | null, raw: unknown): Promise<LoadResult> => {
    try {
      const base = backupKey(id, now())
      let key = base
      for (let n = 1; (await kv.get(key)) !== undefined; n++) key = `${base}:${n}`
      await kv.set(key, raw)
    } catch {
      // Backup write failed: the notice still tells the user, and the stored data is left as-is.
    }
    return fresh('recovered')
  }

  const currentId = await kv.get(CURRENT_KEY)
  if (currentId === undefined) return fresh(null)
  if (typeof currentId !== 'string') return recover(null, currentId)

  const raw = await kv.get(docKey(currentId))
  if (raw === undefined) return fresh(null)
  const doc = decodeRow(docKey(currentId), raw)
  if (doc) return { doc, notice: null, restored: true }
  return recover(currentId, raw)
}

export async function saveDocument(kv: KeyValueStore, doc: IconDoc): Promise<void> {
  await writeArtwork(kv, doc)
  await kv.set(CURRENT_KEY, doc.id)
}

export const writeArtwork = (kv: KeyValueStore, doc: IconDoc) => kv.set(docKey(doc.id), doc)

export type SaveStatus = 'ok' | 'failing'

export type AutosaveOptions = {
  kv: KeyValueStore
  schedule: (fn: () => void, ms: number) => () => void // returns a cancel function
  write?: (doc: IconDoc) => Promise<void>
  delayMs?: number
  onStatus: (status: SaveStatus) => void
}

export type Autosave = {
  request: (doc: IconDoc) => void
  flush: () => Promise<boolean>
  markSaved: () => void
  discardPending: () => Promise<boolean>
  dispose: () => void
}

export function createAutosave({
  kv,
  schedule,
  write = (doc) => writeArtwork(kv, doc),
  delayMs = 400,
  onStatus,
}: AutosaveOptions): Autosave {
  let pending: IconDoc | null = null
  let cancelTimer: (() => void) | null = null
  let status: SaveStatus | null = null
  let disposed = false
  let chain = Promise.resolve(true) // serialises writes so an older doc never lands after a newer one

  const setStatus = (next: SaveStatus): void => {
    if (next === status) return
    status = next
    onStatus(next)
  }

  // A failed save drops the doc. The next request() schedules a fresh save of the newest doc, which is the retry.
  const save = async (doc: IconDoc) => {
    try {
      await write(doc)
      setStatus('ok')
      return true
    } catch {
      setStatus('failing')
      return false
    }
  }

  const enqueue = () => {
    const doc = pending
    pending = null
    if (doc) chain = chain.then(() => save(doc))
    return chain
  }

  return {
    request: (doc) => {
      if (disposed) return
      pending = doc
      cancelTimer?.()
      cancelTimer = schedule(() => {
        cancelTimer = null
        void enqueue()
      }, delayMs)
    },
    flush: () => {
      cancelTimer?.()
      cancelTimer = null
      return enqueue()
    },
    // Called after draining the queue and committing a replacement outside autosave.
    markSaved: () => {
      chain = Promise.resolve(true)
      setStatus('ok')
    },
    discardPending: () => {
      cancelTimer?.()
      cancelTimer = null
      pending = null
      return chain
    },
    dispose: () => {
      cancelTimer?.()
      cancelTimer = null
      pending = null
      disposed = true
    },
  }
}
