import {
  createAutosave,
  createDefaultDoc,
  createEditorStore,
  CURRENT_KEY,
  docKey,
  initialWorkspaceViewport,
  listDocuments,
  loadDocument,
  readDocument,
  writeArtwork,
  type DocumentStore,
  type EditorStore,
} from '../core'
import { openIdbStore } from './idb-store'

export type Session = ReturnType<typeof createSession>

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
      if (doc !== saved) await writeArtwork(kv, doc)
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
    if (!installed || doc !== saved) autosave.request(doc)
  })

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
    const replace = (doc: typeof committed.doc) => {
      store.replaceDocument(doc)
      store.setUi({ viewport: initialWorkspaceViewport(store.getState().ui.canvasSize, doc) })
    }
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
    if (repair) autosave.request(store.getState().committed.doc)
    return autosave.flush()
  }

  return {
    store,
    list: async () => {
      await initializing
      return listDocuments(kv)
    },
    switchDocument,
    flush,
    initialize: () => {
      if (initializing) return initializing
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
