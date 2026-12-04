import { expect, it } from 'vitest'
import {
  createDefaultDoc,
  createEditorStore,
  CURRENT_KEY,
  docKey,
  type DocumentStore,
} from '../core'
import {
  createSession,
  DeletePlanChangedError,
  planDeletion,
  SavedDocumentUnavailableError,
} from './persistence'

function setup(restored = true) {
  const initial = createDefaultDoc()
  const target = createDefaultDoc()
  const rows = new Map<string, unknown>([[docKey(target.id), target]])
  if (restored) {
    rows.set(CURRENT_KEY, initial.id)
    rows.set(docKey(initial.id), initial)
  }
  const writes: string[] = []
  const kv: DocumentStore = {
    get: async (key) => rows.get(key),
    set: async (key, value) => {
      writes.push(key)
      rows.set(key, value)
    },
    batch: async (entries, deletes = []) => {
      for (const [key, value] of entries) {
        writes.push(key)
        rows.set(key, value)
      }
      for (const key of deletes) rows.delete(key)
    },
    documentRows: async () => [...rows],
    updateDocumentRows: async (update) => {
      const { writes, deletes } = update([...rows])
      await kv.batch(writes, deletes)
    },
  }
  const store = createEditorStore(initial)
  return { initial, target, kv, rows, writes, store, session: createSession(store, kv, restored) }
}

it('retries failed outgoing saves and changes current only once the outgoing artwork is saved', async () => {
  const { initial, target, rows, writes, kv, store, session } = setup()
  const set = kv.set
  kv.set = async () => {
    throw new Error('blocked')
  }
  store.updateDoc('Rename board', (board) => {
    board.name = 'Outgoing edit'
  })
  const edited = store.getState().doc
  await expect(session.switchDocument(target.id)).rejects.toThrow('Could not save')
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(store.getState().doc).toBe(edited)
  kv.set = set
  await session.switchDocument(target.id)
  expect(writes).toEqual([docKey(initial.id), CURRENT_KEY])
  expect(rows.get(docKey(initial.id))).toMatchObject(edited)
  expect(rows.get(CURRENT_KEY)).toBe(target.id)
  expect(store.getState().doc.id).toBe(target.id)
  expect(store.canUndo()).toBe(false)
})

it('keeps the old workspace on pointer failure and does not resend clean artwork on retry', async () => {
  const { initial, target, rows, writes, kv, store, session } = setup()
  const set = kv.set
  kv.set = async (key, value) => {
    if (key === CURRENT_KEY) throw new Error('blocked')
    await set(key, value)
  }
  await expect(session.switchDocument(target.id)).rejects.toThrow('current')
  expect(store.getState().doc).toBe(initial)
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  kv.set = set
  await session.switchDocument(target.id)
  expect(writes).toEqual([CURRENT_KEY])
})

it('keeps commits made while the pointer is being written and restores the outgoing pointer', async () => {
  const { initial, target, rows, writes, kv, store, session } = setup()
  const set = kv.set
  kv.set = async (key, value) => {
    if (key === CURRENT_KEY && value === target.id) {
      store.updateDoc('Rename board', (board) => {
        board.name = 'Late edit'
      })
    }
    await set(key, value)
  }
  await expect(session.switchDocument(target.id)).rejects.toThrow('workspace changed')
  await session.flush()
  expect(writes).toEqual([CURRENT_KEY, CURRENT_KEY, docKey(initial.id)])
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(rows.get(docKey(initial.id))).toMatchObject(store.getState().doc)
  expect(store.getState().doc.boards[0].name).toBe('Late edit')
})

it('retries startup pointer initialization without rewriting artwork', async () => {
  const { initial, kv, session, rows, writes } = setup(false)
  const set = kv.set
  kv.set = async (key, value) => {
    if (key === CURRENT_KEY) throw new Error('blocked')
    await set(key, value)
  }
  expect(await session.initialize()).toBe(false)
  kv.set = set
  expect(await session.initialize()).toBe(true)
  expect(writes).toEqual([docKey(initial.id), CURRENT_KEY])
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
})

it('fetches the library again after a scan failure', async () => {
  const { initial, target, kv, session } = setup()
  const scan = kv.documentRows
  kv.documentRows = async () => {
    throw new Error('scan failed')
  }
  await expect(session.list()).rejects.toThrow('scan failed')
  kv.documentRows = scan
  expect((await session.list()).map((row) => row.id)).toEqual([target.id, initial.id])
})

it('does not switch during an in-progress gesture, including gestures without a transaction', async () => {
  const { target, store, session, writes } = setup()
  const unbind = store.bindArtworkActivity(() => true)
  await expect(session.switchDocument(target.id)).rejects.toThrow('Finish the current edit')
  expect(writes).toEqual([])
  unbind()
  await expect(session.switchDocument(target.id)).resolves.toBe(true)
})

it('creates a new saved workspace without overwriting the previous document', async () => {
  const { initial, rows, store, session } = setup()
  await session.switchDocument(null)
  const next = store.getState().doc
  expect(next.id).not.toBe(initial.id)
  expect(rows.get(docKey(initial.id))).toBe(initial)
  expect(rows.get(docKey(next.id))).toBe(next)
  expect(rows.get(CURRENT_KEY)).toBe(next.id)
})

it('allows a temporary new workspace with consent if storage could not be opened', async () => {
  const { initial, store, session, kv } = setup(false)
  kv.get = kv.set = async () => {
    throw new Error('unavailable')
  }
  expect(await session.switchDocument(null, () => false)).toBe(false)
  expect(store.getState().doc).toBe(initial)
  expect(await session.switchDocument(null, () => true)).toBe(true)
  expect(store.getState().doc.id).not.toBe(initial.id)
  expect(await session.flush()).toBe(false)
  expect(store.getState().ui.saveStatus).toBe('failing')
})

it.each(['flush', 'switch', 'autosave'] as const)(
  'repairs a failed startup pointer rollback through %s',
  async (retry) => {
    const { initial, target, rows, kv, store, session } = setup()
    const set = kv.set
    let blocked = true
    kv.set = async (key, value) => {
      if (key === CURRENT_KEY && value === target.id && blocked) {
        store.updateDoc('Late edit', (board) => {
          board.name = 'Late edit'
        })
      }
      if (key === CURRENT_KEY && value === initial.id && blocked) throw new Error('blocked')
      await set(key, value)
    }
    await expect(session.switchDocument(target.id)).rejects.toThrow('could not be restored')
    expect(rows.get(CURRENT_KEY)).toBe(target.id)
    expect(await session.flush()).toBe(false)
    expect(rows.get(docKey(initial.id))).toMatchObject(store.getState().doc)
    expect(store.getState().ui.saveStatus).toBe('failing')
    blocked = false
    if (retry === 'switch') await expect(session.switchDocument(initial.id)).resolves.toBe(true)
    else if (retry === 'flush') expect(await session.flush()).toBe(true)
    else {
      store.updateDoc('Another edit', (board) => {
        board.name = 'Another edit'
      })
      await expect.poll(() => rows.get(CURRENT_KEY)).toBe(initial.id)
    }
    expect(rows.get(CURRENT_KEY)).toBe(initial.id)
    expect(rows.get(docKey(initial.id))).toMatchObject(store.getState().doc)
    expect(store.getState().ui.saveStatus).toBe('ok')
  },
)

it('does not leave a New row when the atomic write fails', async () => {
  const { initial, rows, kv, store, session } = setup()
  const before = [...rows]
  kv.batch = async () => {
    throw new Error('transaction aborted')
  }
  await expect(session.switchDocument(null)).rejects.toThrow('current')
  expect([...rows]).toEqual(before)
  expect(store.getState().doc).toBe(initial)
})

it('removes the New row when repairing a failed rollback', async () => {
  const { initial, rows, kv, store, session } = setup()
  const batch = kv.batch
  let blocked = true
  kv.batch = async (entries, deletes) => {
    if (deletes && blocked) throw new Error('blocked')
    if (!deletes)
      store.updateDoc('Late edit', (board) => {
        board.name = 'Late edit'
      })
    await batch(entries, deletes)
  }
  await expect(session.switchDocument(null)).rejects.toThrow('could not be restored')
  const staged = rows.get(CURRENT_KEY)
  expect(typeof staged).toBe('string')
  expect(rows.has(`doc:${staged}`)).toBe(true)
  blocked = false
  expect(await session.flush()).toBe(true)
  expect(rows.has(`doc:${staged}`)).toBe(false)
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(rows.get(docKey(initial.id))).toMatchObject(store.getState().doc)
})

it('waits for background initialization before scanning or switching', async () => {
  const { target, rows, kv, session } = setup(false)
  const set = kv.set
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  kv.set = async (key, value) => {
    await promise
    await set(key, value)
  }
  const scan = kv.documentRows
  let scanned = false
  kv.documentRows = () => {
    scanned = true
    return scan()
  }
  const init = session.initialize()
  const listing = session.list()
  const switching = session.switchDocument(target.id)
  await Promise.resolve()
  expect(scanned).toBe(false)
  expect(rows.has(CURRENT_KEY)).toBe(false)
  resolve()
  expect(await init).toBe(true)
  expect(await listing).toHaveLength(2)
  expect(await switching).toBe(true)
})

it.each(['missing', 'mismatched', 'undecodable'] as const)(
  'signals that a previously listed document is unavailable when it is %s',
  async (reason) => {
    const { initial, target, rows, store, session, writes } = setup()
    expect((await session.list()).map((row) => row.id)).toContain(target.id)
    const key = docKey(target.id)
    if (reason === 'missing') rows.delete(key)
    else rows.set(key, reason === 'mismatched' ? initial : {})

    await expect(session.switchDocument(target.id)).rejects.toBeInstanceOf(
      SavedDocumentUnavailableError,
    )
    expect((await session.list()).map((row) => row.id)).toEqual([initial.id])
    expect(store.getState().doc).toBe(initial)
    expect(writes).toEqual([])
  },
)

it('reports storage read failures separately and allows retrying the same open', async () => {
  const { target, kv, session } = setup()
  const get = kv.get
  kv.get = async () => {
    throw new Error('read failed')
  }
  await expect(session.switchDocument(target.id)).rejects.not.toBeInstanceOf(
    SavedDocumentUnavailableError,
  )
  kv.get = get
  await expect(session.switchDocument(target.id)).resolves.toBe(true)
})

it('deletes an inactive document without switching or losing pending edits', async () => {
  const { initial, target, rows, store, session } = setup()
  store.updateDoc('Edit', (board) => {
    board.name = 'Keep me'
  })
  const workspace = store.getState().committed
  const plan = planDeletion(target.id, initial.id, await session.list()).plan
  expect(plan).toMatchObject({ active: false, destination: null })
  await session.deleteDocument(plan)
  expect(store.getState().committed).toBe(workspace)
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(rows.has(docKey(target.id))).toBe(false)
  await session.flush()
  expect(rows.get(docKey(initial.id))).toMatchObject(workspace.doc)
})

it('waits out in-flight autosave and discards pending work when deleting active', async () => {
  const { initial, target, kv, rows, writes, store, session } = setup()
  const plan = planDeletion(initial.id, initial.id, await session.list()).plan
  expect(plan.destination?.id).toBe(target.id)
  const set = kv.set
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const saving = new Promise<void>((resolve) => {
    started = resolve
  })
  kv.set = async (key, value) => {
    started()
    await gate
    await set(key, value)
  }
  store.updateDoc('Edit', (board) => {
    board.name = 'In flight'
  })
  const save = session.flush()
  await saving
  store.updateDoc('Edit again', (board) => {
    board.name = 'Pending'
  })
  const deleting = session.deleteDocument(plan)
  expect(store.isArtworkBusy()).toBe(true)
  await expect(session.switchDocument(null)).rejects.toThrow('progress')
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  release()
  await Promise.all([save, deleting])
  await session.flush()
  expect(writes).toEqual([docKey(initial.id), CURRENT_KEY])
  expect(rows.has(docKey(initial.id))).toBe(false)
  expect(rows.get(CURRENT_KEY)).toBe(target.id)
  expect(store.getState().doc.id).toBe(target.id)
  expect(store.canUndo()).toBe(false)
  expect(store.isArtworkBusy()).toBe(false)
})

it('rechecks the destination and prefers the most recently saved valid document', async () => {
  const { initial, target, rows, store, session } = setup()
  const legacy = createDefaultDoc()
  const recent = createDefaultDoc()
  rows.set(docKey(legacy.id), legacy)
  const original = planDeletion(initial.id, initial.id, await session.list()).plan
  expect(original.destination?.id).toBe(target.id)
  rows.set(docKey(recent.id), { ...recent, savedEditAt: 20 })
  rows.set(docKey('invalid'), { ...recent, savedEditAt: 30 })
  const changed = await session.deleteDocument(original).catch((error: unknown) => error)
  expect(changed).toBeInstanceOf(DeletePlanChangedError)
  if (!(changed instanceof DeletePlanChangedError)) throw changed
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(store.getState().doc.id).toBe(initial.id)
  const updated = changed.plan
  expect(updated.destination?.id).toBe(recent.id)
  await session.deleteDocument(updated)
  expect(rows.get(CURRENT_KEY)).toBe(recent.id)
})

it('keeps the last workspace and pending edits after a failed batch, then retries into a persisted blank', async () => {
  const { initial, target, kv, rows, store, session } = setup()
  rows.delete(docKey(target.id))
  rows.set(docKey('invalid'), { version: 99 })
  const batch = kv.batch
  kv.batch = async () => {
    throw new Error('blocked')
  }
  store.updateDoc('Edit', (board) => {
    board.name = 'Unsaved'
  })
  const workspace = store.getState().committed
  const plan = planDeletion(initial.id, initial.id, await session.list()).plan
  expect(plan.destination).toBeNull()
  await expect(session.deleteDocument(plan)).rejects.toThrow('Could not delete')
  expect(store.getState().committed).toBe(workspace)
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(rows.get(docKey(initial.id))).toBe(initial)
  await session.flush()
  expect(rows.get(docKey(initial.id))).toMatchObject(workspace.doc)
  kv.batch = batch
  const blank = await session.deleteDocument(plan)
  expect(blank?.id).not.toBe(initial.id)
  expect(rows.get(CURRENT_KEY)).toBe(blank?.id)
  expect(rows.get(docKey(blank!.id))).toBe(store.getState().doc)
  expect(rows.has(docKey(initial.id))).toBe(false)
  expect(rows.has(docKey('invalid'))).toBe(true)
})

it('deletes active without saving pending edits after a failed New rollback', async () => {
  const { initial, target, rows, writes, kv, store, session } = setup()
  const batch = kv.batch
  let blocked = true
  kv.batch = async (entries, deletes) => {
    if (deletes && blocked) throw new Error('blocked')
    if (!deletes)
      store.updateDoc('Late edit', (board) => {
        board.name = 'Discard me'
      })
    await batch(entries, deletes)
  }
  kv.set = async (key) => {
    writes.push(key)
    throw new Error('artwork writes unavailable')
  }
  await expect(session.switchDocument(null)).rejects.toThrow('could not be restored')
  const staged = rows.get(CURRENT_KEY) as string
  rows.set(docKey(staged), { ...(rows.get(docKey(staged)) as object), savedEditAt: 20 })
  writes.length = 0
  const workspace = store.getState().committed
  const plan = planDeletion(initial.id, initial.id, await session.list()).plan
  expect((await session.list()).map(({ id }) => id)).not.toContain(staged)
  expect(plan.destination?.id).toBe(target.id)

  await expect(session.deleteDocument(plan)).rejects.toThrow('Could not delete')
  expect(store.getState().committed).toBe(workspace)
  expect(rows.get(CURRENT_KEY)).toBe(staged)
  expect(rows.has(docKey(staged))).toBe(true)
  expect(rows.get(docKey(initial.id))).toBe(initial)

  blocked = false
  await expect(session.deleteDocument(plan)).resolves.toBeNull()
  expect(await session.flush()).toBe(true)
  expect(writes).toEqual([CURRENT_KEY])
  expect(rows.has(docKey(staged))).toBe(false)
  expect(rows.has(docKey(initial.id))).toBe(false)
  expect(rows.get(CURRENT_KEY)).toBe(target.id)
  expect(store.getState().doc.id).toBe(target.id)
})

it('keeps the workspace when the selected row disappears after the confirmation opens', async () => {
  const { initial, target, rows, store, session } = setup()
  const { plan } = planDeletion(initial.id, initial.id, await session.list())
  rows.delete(docKey(initial.id))
  const workspace = store.getState().committed
  await expect(session.deleteDocument(plan)).rejects.toBeInstanceOf(SavedDocumentUnavailableError)
  expect(store.getState().committed).toBe(workspace)
  expect(rows.get(CURRENT_KEY)).toBe(initial.id)
  expect(rows.has(docKey(target.id))).toBe(true)
})
