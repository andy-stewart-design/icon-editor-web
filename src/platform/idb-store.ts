import type { DocumentRows, DocumentStore } from '../core'

// One object store with out-of-line keys. Each get/set is its own transaction; set resolves only after commit.
export function openIdbStore(dbName = 'icon-editor', storeName = 'kv'): Promise<DocumentStore> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))
      return
    }
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(dbName, 1)
    } catch (error) {
      reject(error)
      return
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName)
    }
    let blocked = false
    req.onblocked = () => {
      blocked = true
      reject(new Error('IndexedDB open blocked'))
    }
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
    req.onsuccess = () => {
      const db = req.result
      if (blocked) {
        db.close()
        return
      }
      // Release the connection when another tab upgrades or deletes the database, so it isn't blocked.
      db.onversionchange = () => db.close()

      const run = <T>(
        mode: IDBTransactionMode,
        op: (store: IDBObjectStore) => IDBRequest<T>,
      ): Promise<T> =>
        new Promise((done, fail) => {
          const tx = db.transaction(storeName, mode)
          const result = op(tx.objectStore(storeName))
          tx.oncomplete = () => done(result.result)
          tx.onerror = () => fail(tx.error ?? new Error('IndexedDB transaction failed'))
          tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted'))
        })

      function scan(
        mode: IDBTransactionMode,
        update?: Parameters<DocumentStore['updateDocumentRows']>[0],
      ) {
        return new Promise<DocumentRows>((done, fail) => {
          const tx = db.transaction(storeName, mode)
          const store = tx.objectStore(storeName)
          const rows: [string, unknown][] = []
          const cursor = store.openCursor(IDBKeyRange.bound('doc:', 'doc;', false, true))
          cursor.onsuccess = () => {
            const row = cursor.result
            if (row) {
              if (typeof row.key === 'string') rows.push([row.key, row.value])
              row.continue()
            } else if (update) {
              try {
                // Queue writes while the transaction is active, not after awaiting the scan.
                const { writes, deletes } = update(rows)
                for (const [key, value] of writes) store.put(value, key)
                for (const key of deletes) store.delete(key)
              } catch (error) {
                tx.abort()
                fail(error)
              }
            }
          }
          tx.oncomplete = () => done(rows)
          tx.onabort = () => fail(tx.error ?? new Error('IndexedDB scan aborted'))
        })
      }

      resolve({
        batch: (writes, deletes = []) =>
          new Promise<void>((done, fail) => {
            const tx = db.transaction(storeName, 'readwrite')
            tx.oncomplete = () => done()
            tx.onabort = () => fail(tx.error ?? new Error('IndexedDB batch aborted'))
            const store = tx.objectStore(storeName)
            try {
              for (const [key, value] of writes) store.put(value, key)
              for (const key of deletes) store.delete(key)
            } catch (error) {
              tx.abort()
              fail(error)
            }
          }),
        documentRows: () => scan('readonly'),
        updateDocumentRows: async (update) => {
          await scan('readwrite', update)
        },
        get: (key) => run('readonly', (store) => store.get(key)),
        set: async (key, value) => {
          await run('readwrite', (store) => store.put(value, key))
        },
      })
    }
  })
}
