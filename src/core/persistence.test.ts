import { activeBoard, createEditorStore } from './store'
import { createSelectTool } from './tools/selectTool'
import type { ToolEvent } from './tools/types'

import { serializeSvg } from './serialize'
import { artboardWorkspace, contentOfFirstBoard } from './test-fixtures/artboard-workspace'
import { describe, expect, it } from 'vitest'
import { boardContent, createDefaultDoc, type Artboard, type IconDoc } from './model'
import {
  CURRENT_KEY,
  createAutosave,
  docKey,
  loadDocument,
  listDocuments,
  readDocument,
  saveDocument,
  type KeyValueStore,
  type SaveStatus,
} from './persistence'
import { legacyIconDoc, legacyIconSvg } from './test-fixtures/legacy-icon-doc'

class MemoryKV implements KeyValueStore {
  data = new Map<string, unknown>()
  writes: string[] = []
  failSet = false
  async get(key: string): Promise<unknown> {
    return this.data.get(key)
  }
  async set(key: string, value: unknown): Promise<void> {
    if (this.failSet) throw new Error('storage unavailable')
    this.writes.push(key)
    this.data.set(key, value)
  }
}

// Holds at most one pending timer; run() fires it synchronously.
function manualTimer() {
  let timer: (() => void) | null = null
  return {
    schedule: (fn: () => void) => {
      timer = fn
      return () => {
        if (timer === fn) timer = null
      }
    },
    run: () => {
      const fn = timer
      timer = null
      fn?.()
    },
  }
}

const docWith = (id: string): IconDoc => ({ ...createDefaultDoc(), id })
const now = () => 1000

describe('loadDocument', () => {
  it('restores the exact legacy record selected by current without rewriting storage', async () => {
    const kv = new MemoryKV()
    kv.data.set('doc:other', docWith('other'))
    kv.data.set('doc:legacy-icon', JSON.parse(JSON.stringify(legacyIconDoc)))
    kv.data.set('current', legacyIconDoc.id)

    const { doc, notice, restored } = await loadDocument(kv, now)
    expect(notice).toBeNull()
    expect(restored).toBe(true)
    expect(doc.boards).toEqual([
      {
        id: 'legacy-icon:board',
        name: 'Artboard 1',
        origin: { x: 0, y: 0 },
        size: legacyIconDoc.size,
        strokeWidth: legacyIconDoc.strokeWidth,
        linecap: legacyIconDoc.linecap,
        linejoin: legacyIconDoc.linejoin,
        scaleOnResize: false,
        clipToArtboard: false,
        shapes: legacyIconDoc.shapes,
      },
    ])
    expect(serializeSvg(contentOfFirstBoard(doc))).toBe(legacyIconSvg)
    expect(kv.writes).toEqual([])
  })

  it.each(['scale', undefined])(
    'migrates v2 shared stroke defaults and legacy resize mode %s',
    async (artboardResizeMode) => {
      const kv = new MemoryKV()
      const stroke = { strokeWidth: 3, linecap: 'square', linejoin: 'bevel' } as const
      const boards = artboardWorkspace.boards.map(({ id, name, origin, size, shapes }) => ({
        id,
        name,
        origin,
        size,
        shapes: shapes.map((shape, i) =>
          i === 0 ? { ...shape, style: { strokeWidth: 5 } } : shape,
        ),
      }))
      const raw = { id: artboardWorkspace.id, version: 2, boards, ...stroke, artboardResizeMode }
      kv.data.set(CURRENT_KEY, raw.id)
      kv.data.set(docKey(raw.id), raw)
      const result = await loadDocument(kv, now)
      expect(result).toEqual({
        restored: true,
        notice: null,
        doc: {
          id: raw.id,
          version: 3,
          boards: boards.map((board) => ({
            ...board,
            ...stroke,
            scaleOnResize: artboardResizeMode === 'scale',
            clipToArtboard: false,
          })),
        },
      })
      for (const [i, board] of result.doc.boards.entries()) {
        expect(serializeSvg(board)).toBe(
          serializeSvg({ ...boards[i], ...stroke, clipToArtboard: false }),
        )
      }
      expect(kv.writes).toEqual([])
    },
  )

  it('restores a saved document', async () => {
    const kv = new MemoryKV()
    const [first, second] = artboardWorkspace.boards
    const doc: IconDoc = {
      ...artboardWorkspace,
      boards: [
        first,
        {
          ...second,
          scaleOnResize: true,
          clipToArtboard: true,
          strokeWidth: 4,
          linecap: 'butt',
          linejoin: 'bevel',
        },
      ],
    }
    await saveDocument(kv, doc)
    const result = await loadDocument(kv, now)
    expect(result).toEqual({ doc, notice: null, restored: true })
  })

  it('round-trips saved corner radius requests', async () => {
    const kv = new MemoryKV()
    const doc: typeof artboardWorkspace = JSON.parse(JSON.stringify(artboardWorkspace))
    const [shape, zero] = doc.boards[0].shapes
    shape.defaultCornerRadius = 3
    zero.defaultCornerRadius = 0
    expect(doc.boards[1].shapes[0]).not.toHaveProperty('defaultCornerRadius')
    const [a, b] = shape.subpaths[0].nodes
    a.cornerRadius = 2.5
    b.cornerRadius = 0
    await saveDocument(kv, doc)
    expect(await loadDocument(kv, now)).toEqual({ doc, notice: null, restored: true })
  })

  it('opens a default document when nothing is stored', async () => {
    const result = await loadDocument(new MemoryKV(), now)
    expect(result.notice).toBeNull()
    expect(result.doc).toEqual({
      ...createDefaultDoc(),
      id: expect.any(String),
      boards: [{ ...createDefaultDoc().boards[0], id: expect.any(String) }],
    })
  })

  it.each([
    ['unreadable record', { foo: 1 }],
    ['newer version', { ...docWith('doc1'), version: 4 }],
  ])('AC42: backs up an %s untouched, opens a new doc, and notifies', async (_label, bad) => {
    const kv = new MemoryKV()
    kv.data.set(CURRENT_KEY, 'doc1')
    kv.data.set(docKey('doc1'), bad)
    const result = await loadDocument(kv, now)
    expect(result.notice).toBe('recovered')
    expect(result.doc.id).not.toBe('doc1')
    expect(kv.data.get(docKey('doc1'))).toBe(bad)
    expect(kv.data.get('backup:doc1:1000')).toBe(bad)
  })

  it.each([0.125, 27.5, 300, Number.MAX_VALUE])(
    'preserves legacy size %s after v2 save',
    async (size) => {
      const kv = new MemoryKV()
      const legacy = { ...legacyIconDoc, size }
      kv.data.set(CURRENT_KEY, legacy.id)
      kv.data.set(docKey(legacy.id), legacy)
      const { doc } = await loadDocument(kv, now)
      expect(doc.boards[0].size).toBe(size)
      expect(serializeSvg(contentOfFirstBoard(doc))).toBe(
        serializeSvg({ ...legacy, clipToArtboard: false }),
      )
      expect(kv.writes).toEqual([])
      await saveDocument(kv, doc)
      expect(kv.writes).toEqual([docKey(legacy.id), CURRENT_KEY])
      expect(await loadDocument(kv, now)).toEqual({ doc, notice: null, restored: true })
    },
  )

  it('keeps earlier backups on a key collision', async () => {
    const kv = new MemoryKV()
    const raw = { ...artboardWorkspace, boards: [] }
    kv.data.set(CURRENT_KEY, raw.id)
    kv.data.set(docKey(raw.id), raw)
    const key = `backup:${raw.id}:1000`
    kv.data.set(key, 'previous')
    expect((await loadDocument(kv, now)).notice).toBe('recovered')
    expect(kv.data.get(key)).toBe('previous')
    expect(kv.data.get(`${key}:1`)).toBe(raw)
    expect(kv.data.get(docKey(raw.id))).toBe(raw)
  })

  it('backs up a non-string current pointer under the unknown id', async () => {
    const kv = new MemoryKV()
    kv.data.set(CURRENT_KEY, 42)
    const result = await loadDocument(kv, now)
    expect(result.notice).toBe('recovered')
    expect(kv.data.get('backup:unknown:1000')).toBe(42)
  })

  it('still opens a new doc with a notice when the backup write fails', async () => {
    const kv = new MemoryKV()
    const bad = { foo: 1 }
    kv.data.set(CURRENT_KEY, 'doc1')
    kv.data.set(docKey('doc1'), bad)
    kv.failSet = true
    const result = await loadDocument(kv, now)
    expect(result.notice).toBe('recovered')
    expect(kv.data.get(docKey('doc1'))).toBe(bad)
  })
})

describe('createAutosave', () => {
  it('AC43: reports failing on a failed write, then saves and reports ok on the next change', async () => {
    const kv = new MemoryKV()
    const timer = manualTimer()
    const statuses: SaveStatus[] = []
    const autosave = createAutosave({
      kv,
      schedule: timer.schedule,
      onStatus: (s) => statuses.push(s),
    })

    kv.failSet = true
    autosave.request(docWith('a'))
    timer.run()
    await autosave.flush()
    expect(statuses).toEqual(['failing'])

    kv.failSet = false
    const next = docWith('b')
    autosave.request(next)
    timer.run()
    await autosave.flush()
    expect(kv.data.get(docKey('b'))).toEqual(next)
    expect(kv.data.has(CURRENT_KEY)).toBe(false)
    expect(statuses).toEqual(['failing', 'ok'])
  })

  it('debounces: three requests then one timer run write only the latest doc', async () => {
    const kv = new MemoryKV()
    const timer = manualTimer()
    const autosave = createAutosave({ kv, schedule: timer.schedule, onStatus: () => {} })
    autosave.request(docWith('a'))
    autosave.request(docWith('b'))
    autosave.request(docWith('c'))
    timer.run()
    await autosave.flush()
    expect(kv.writes).toEqual([docKey('c')])
  })

  it('flush saves the pending doc immediately and dispose drops pending work', async () => {
    const kv = new MemoryKV()
    const timer = manualTimer()
    const autosave = createAutosave({ kv, schedule: timer.schedule, onStatus: () => {} })
    autosave.request(docWith('a'))
    await autosave.flush()
    expect(kv.data.get(docKey('a'))).toBeDefined()

    autosave.request(docWith('b'))
    autosave.dispose()
    timer.run()
    await autosave.flush()
    expect(kv.data.has(docKey('b'))).toBe(false)
  })
})

it('autosaves only the committed workspace, not canceled or in-flight previews', async () => {
  const kv = new MemoryKV()
  await saveDocument(kv, artboardWorkspace)
  const timer = manualTimer()
  const autosave = createAutosave({ kv, schedule: timer.schedule, onStatus: () => {} })
  const store = createEditorStore((await loadDocument(kv, now)).doc)
  store.subscribeCommitted(autosave.request)
  const [small, large] = artboardWorkspace.boards
  store.activateBoard(large.id)
  const move = (board: Artboard) => {
    board.shapes[0].subpaths[0].nodes[0].p.x -= 10
  }
  store.begin('Move')
  store.update(move)
  await autosave.flush()
  expect(kv.data.get(docKey(artboardWorkspace.id))).toEqual(artboardWorkspace)
  store.cancel()
  await autosave.flush()
  expect(kv.writes).toHaveLength(2)
  store.begin('Move')
  store.update(move)
  store.commit()
  await autosave.flush()
  const { doc } = await loadDocument(kv, now)
  expect(doc.boards[0]).toEqual(small)
  expect(doc.boards[1].shapes[0].subpaths[0].nodes[0].p.x).toBe(-22)
  expect(doc).not.toHaveProperty('activeBoardId')
})

it('saves transferred ownership, but not a later interrupted Shape Select drag', async () => {
  const kv = new MemoryKV()
  kv.data.set(CURRENT_KEY, artboardWorkspace.id)
  const timer = manualTimer()
  const autosave = createAutosave({ kv, schedule: timer.schedule, onStatus: () => {} })
  const store = createEditorStore(artboardWorkspace)
  store.subscribeCommitted(autosave.request)
  const tool = createSelectTool(store)
  const event = (x: number, y: number): ToolEvent => {
    const { origin } = activeBoard(store.getState())
    return {
      workspacePt: { x, y },
      pt: { x: x - origin.x, y: y - origin.y },
      zoom: 16,
      shift: false,
      alt: false,
      space: false,
      suspendSnap: true,
      snap: (point) => ({ point, targets: { x: null, y: null } }),
    }
  }
  const [source, target] = artboardWorkspace.boards
  const shape = source.shapes[0]
  tool.pointerDown(event(0, 16.25))
  tool.pointerMove(event(17, 16.25))
  await autosave.flush()
  expect(kv.writes).toEqual([])
  tool.pointerUp(event(18, 16.25)) // release uses the current pointer, not the last move
  const committed = store.getState().doc
  expect(committed.boards[0].shapes).toEqual(source.shapes.slice(1))
  expect(committed.boards[1].shapes.map(({ id }) => id)).toEqual([target.shapes[0].id, shape.id])
  expect(committed.boards[1].shapes[1].subpaths[0].nodes[0].p.x).toBe(3 - 12.25 + 18 - 16.25)

  tool.pointerDown(event(18, 16.25))
  tool.pointerMove(event(1, 16.25))
  expect(store.getState().doc).not.toBe(committed)
  await autosave.flush()
  expect(kv.writes).toEqual([docKey(committed.id)])
  const restored = await loadDocument(kv, now)
  expect(restored.restored).toBe(true)
  expect(restored.doc).toEqual(committed)
})

it('lists only readable, matching document rows without rewriting legacy data', async () => {
  const kv = new MemoryKV()
  const legacy = { ...legacyIconDoc, id: 'legacy' }
  kv.data.set(docKey('legacy'), legacy)
  kv.data.set(docKey('modern'), docWith('modern'))
  kv.data.set(docKey('newer'), { ...docWith('newer'), version: 999 })
  kv.data.set(docKey('invalid'), {})
  kv.data.set(docKey('wrong'), docWith('different'))
  kv.data.set('backup:legacy:1', legacy)
  kv.data.set(CURRENT_KEY, 'modern')
  expect(
    await listDocuments({
      documentRows: async () => [...kv.data],
    }),
  ).toEqual([
    { id: 'legacy', boards: ['Artboard 1'], previewSvg: legacyIconSvg },
    { id: 'modern', boards: ['Artboard 1'], previewSvg: null },
  ])
  expect(await readDocument(kv, 'wrong')).toBeNull()
  expect(kv.writes).toEqual([])
})

it('previews the first artboard with drawable paths in saved order', async () => {
  const doc = docWith('preview')
  const [first, second] = artboardWorkspace.boards
  const [shape] = first.shapes
  const [subpath] = shape.subpaths
  const moveOnly = {
    ...first,
    id: 'move-only',
    shapes: [
      {
        ...shape,
        id: 'move-only-shape',
        subpaths: [{ ...subpath, nodes: subpath.nodes.slice(0, 1) }],
      },
    ],
  }
  doc.boards.push(moveOnly, second, first)

  const [row] = await listDocuments({ documentRows: async () => [[docKey(doc.id), doc]] })
  expect(row.previewSvg).toBe(serializeSvg(boardContent(second)))
})
