import {
  artworkRow,
  createAutosave,
  createDefaultDoc,
  createEditorStore,
  CURRENT_KEY,
  describeDocument,
  decodeDocumentRows,
  docKey,
  initialWorkspaceViewport,
  loadDocument,
  readDocument,
  type IconDoc,
  type DocumentRows,
  type DocumentStore,
  type EditorStore,
} from '../core'
import { openIdbStore } from './idb-store'

export type Session = ReturnType<typeof createSession>

export type DeletePlan = {
  id: string
  active: boolean
  destination: { id: string; boards: string[] } | null
}

type DeleteRow = { id: string; boards: string[]; savedEditAt: number }

export function planDeletion<T extends DeleteRow>(
  id: string,
  activeId: string,
  rows: readonly T[],
) {
  const active = id === activeId
  let destination: T | undefined
  if (active) {
    for (const row of rows) {
      // Keep library order when timestamps tie, including legacy rows.
      if (row.id !== id && (!destination || row.savedEditAt > destination.savedEditAt))
        destination = row
    }
  }
  const plan: DeletePlan = {
    id,
    active,
    destination: destination ? { id: destination.id, boards: destination.boards } : null,
  }
  return { plan, destination }
}

export class DeletePlanChangedError extends Error {
  readonly plan: DeletePlan

  constructor(plan: DeletePlan) {
    super('The workspace or destination changed. Review the updated confirmation before deleting.')
    this.plan = plan
  }
}

export class SavedDocumentUnavailableError extends Error {
  constructor() {
    super('This saved document is no longer available.')
  }
}

// Retry opening storage on later reads or saves after a boot failure.
function lazyIdbStore(): DocumentStore {
  let open: Promise<DocumentStore> | null = null
  const ready = () => {
    open ??= openIdbStore().catch((error: unknown) => {
      open = null
      throw error
    })
    return open
  }
  return {
    get: async (key) => (await ready()).get(key),
    set: async (key, value) => (await ready()).set(key, value),
    batch: async (writes, deletes) => (await ready()).batch(writes, deletes),
    documentRows: async () => (await ready()).documentRows(),
    updateDocumentRows: async (update) => (await ready()).updateDocumentRows(update),
  }
}

export async function loadSession(): Promise<Session> {
  const kv = lazyIdbStore()
  try {
    const { doc, notice, restored } = await loadDocument(kv, Date.now)
    const store = createEditorStore(doc)
    store.setUi({ loadNotice: notice })
    const session = createSession(store, kv, restored)
    if (!restored) void session.initialize()
    return session
  } catch {
    const store = createEditorStore(createDefaultDoc())
    store.setUi({ saveStatus: 'failing' })
    return createSession(store, kv, false)
  }
}

export function createSession(store: EditorStore, kv: DocumentStore, restored: boolean) {
  let currentId = restored ? store.getState().doc.id : null
  let saved = restored ? store.getState().committed.doc : null
  let switching = false
  let deletingActive = false
  let installed = false
  let repair: { id: string; discard?: string } | null = null
  let pointerWrite: Promise<void> | null = null
  let initializing: Promise<boolean> | null = null
  const repairPointer = async () => {
    if (!repair) return
    const { id, discard } = repair
    if (discard) await kv.batch([[CURRENT_KEY, id]], [discard])
    else await kv.set(CURRENT_KEY, id)
    currentId = id
    repair = null
  }
  const autosave = createAutosave({
    kv,
    schedule: (fn, ms) => {
      const id = setTimeout(fn, ms)
      return () => clearTimeout(id)
    },
    write: async (doc) => {
      await pointerWrite
      if (doc !== saved) await kv.set(docKey(doc.id), artworkRow(doc))
      saved = doc
      if (repair) {
        await repairPointer()
        // The immediate rollback reports failure outside autosave's status tracker.
        store.setUi({ saveStatus: 'ok' })
      }
      // Only initialize a missing pointer, never advance it to another workspace.
      if (currentId === null && store.getState().committed.doc.id === doc.id) {
        await kv.set(CURRENT_KEY, doc.id)
        currentId = doc.id
      }
    },
    onStatus: (saveStatus) => {
      store.setUi({ saveStatus })
    },
  })
  store.subscribeCommitted((doc) => {
    if (!deletingActive && (!installed || doc !== saved)) autosave.request(doc)
  })

  const replace = (doc: ReturnType<typeof createDefaultDoc>) => {
    store.replaceDocument(doc)
    store.setUi({ viewport: initialWorkspaceViewport(store.getState().ui.canvasSize, doc) })
  }

  const libraryRows = (raw: DocumentRows) =>
    decodeDocumentRows(raw).filter(({ doc }) => docKey(doc.id) !== repair?.discard)

  async function deleteDocument(expected: DeletePlan) {
    if (switching) throw new Error('Another document operation is in progress. Try again.')
    const { committed } = store.getState()
    const active = committed.doc.id === expected.id
    if (active && store.isArtworkBusy())
      throw new Error('Finish the current edit before deleting the active document.')
    // The stacked modal blocks local input; the activity guard blocks app-bridge writes.
    const unbind = active ? store.bindArtworkActivity(() => true) : undefined
    switching = true
    deletingActive = active
    let discarded = false
    try {
      await initializing
      if (!active && repair && !(await flush()))
        throw new Error('Could not restore the startup document. Try again.')
      if (active) {
        discarded = true
        // Let already queued writes settle; don't save pending work just to delete it.
        await autosave.discardPending()
      }
      const { id } = expected
      let result:
        | {
            replacement: IconDoc
            blank: (ReturnType<typeof describeDocument> & { savedEditAt: number }) | null
          }
        | undefined
      await kv.updateDocumentRows((raw) => {
        const rows = libraryRows(raw).map(({ doc, savedEditAt }) => ({
          doc,
          savedEditAt,
          id: doc.id,
          boards: doc.boards.map(({ name }) => name),
        }))
        if (!rows.some((row) => row.id === id)) throw new SavedDocumentUnavailableError()
        const { plan, destination } = planDeletion(id, committed.doc.id, rows)
        if (JSON.stringify(plan) !== JSON.stringify(expected))
          throw new DeletePlanChangedError(plan)
        const deletes = [docKey(id)]
        const writes: [string, unknown][] = []
        if (active) {
          if (store.getState().committed !== committed)
            throw new Error('The workspace changed. Try again.')
          const replacement = destination?.doc ?? createDefaultDoc()
          result = { replacement, blank: null }
          writes.push([CURRENT_KEY, replacement.id])
          if (!destination) {
            result.blank = { ...describeDocument(replacement), savedEditAt: -Infinity }
            writes.push([docKey(replacement.id), replacement])
          }
          if (repair?.discard) deletes.push(repair.discard)
        }
        return { writes, deletes }
      })
      if (!result) return null
      const { replacement, blank } = result
      repair = null
      currentId = replacement.id
      saved = replacement
      replace(replacement)
      autosave.markSaved()
      store.setUi({ saveStatus: 'ok' })
      return blank
    } catch (error) {
      if (discarded) autosave.request(store.getState().committed.doc)
      if (error instanceof DeletePlanChangedError || error instanceof SavedDocumentUnavailableError)
        throw error
      throw new Error('Could not delete the document. Try again.', { cause: error })
    } finally {
      deletingActive = false
      unbind?.()
      switching = false
    }
  }

  async function switchDocument(id: string | null, allowUnsavedNew?: () => boolean) {
    const { committed } = store.getState()
    if (switching) throw new Error('Another document switch is in progress. Try again.')
    if (store.isArtworkBusy())
      throw new Error('Finish the current edit before switching documents.')
    if (id === committed.doc.id && !repair) return true
    switching = true
    const unchanged = () => {
      const state = store.getState()
      return state.committed === committed && !store.isArtworkBusy()
    }
    const changedMessage = 'The workspace changed while switching. Your edits were kept; try again.'
    try {
      await initializing
      if (repair && !(await flush()))
        throw new Error('Could not restore the startup document. Try again.')
      if (!unchanged()) throw new Error(changedMessage)
      if (id === committed.doc.id) return true
      let next
      if (id !== null) {
        next = await readDocument(kv, id).catch(() => {
          throw new Error('Could not read the document. Try again.')
        })
        if (!next) throw new SavedDocumentUnavailableError()
      } else {
        next = createDefaultDoc()
        // Only use a temporary workspace when storage cannot even be read, and with consent.
        if (allowUnsavedNew && currentId === null) {
          const readable = await kv.get(CURRENT_KEY).then(
            () => true,
            () => false,
          )
          if (!readable) {
            if (!unchanged()) throw new Error(changedMessage)
            if (!allowUnsavedNew()) return false
            replace(next)
            store.setUi({ saveStatus: 'failing' })
            return true
          }
        }
      }
      if (!unchanged()) throw new Error(changedMessage)
      if (saved !== committed.doc || currentId === null) autosave.request(committed.doc)
      if (!(await autosave.flush()))
        throw new Error('Could not save the current document. Try again.')
      if (!unchanged()) throw new Error(changedMessage)
      // Pause artwork writes until the pointer is committed or its rollback is recorded.
      let release!: () => void
      pointerWrite = new Promise<void>((resolve) => {
        release = resolve
      })
      try {
        try {
          if (id === null)
            await kv.batch([
              [docKey(next.id), next],
              [CURRENT_KEY, next.id],
            ])
          else await kv.set(CURRENT_KEY, next.id)
        } catch (error) {
          if (!unchanged()) throw new Error(changedMessage)
          throw new Error('Could not make the new workspace current. Try again.', { cause: error })
        }
        if (!unchanged()) {
          repair = { id: committed.doc.id, discard: id === null ? docKey(next.id) : undefined }
          try {
            await repairPointer()
          } catch {
            store.setUi({ saveStatus: 'failing' })
            throw new Error(
              'Your edits were kept, but the startup document could not be restored. Try again.',
            )
          }
          throw new Error(changedMessage)
        }
        currentId = next.id
      } finally {
        pointerWrite = null
        release()
      }
      saved = next
      installed = true
      try {
        replace(next)
      } finally {
        installed = false
      }
      store.setUi({ saveStatus: 'ok' })
      return true
    } finally {
      switching = false
    }
  }

  async function flush() {
    if (pointerWrite) await pointerWrite
    if (deletingActive) return false
    if (repair) autosave.request(store.getState().committed.doc)
    return autosave.flush()
  }

  return {
    store,
    list: async () => {
      await initializing
      return libraryRows(await kv.documentRows()).map(({ doc, savedEditAt }) => ({
        ...describeDocument(doc),
        savedEditAt,
      }))
    },
    switchDocument,
    deleteDocument,
    flush,
    initialize: () => {
      if (initializing) return initializing
      if (switching) return Promise.resolve(false)
      autosave.request(store.getState().committed.doc)
      initializing = autosave.flush().finally(() => {
        initializing = null
      })
      return initializing
    },
  }
}

export function watchPageVisibility(session: Session) {
  const flush = () => void session.flush()
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flush()
  }
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('visibilitychange', onVisibility)
    flush()
  }
}
