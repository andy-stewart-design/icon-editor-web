import { afterEach, expect, it, vi } from 'vitest'
import { activeBoard, createEditorStore } from '../core'
import { artboardWorkspace } from '../core/test-fixtures/artboard-workspace'
import { installArtboardResize } from './use-artboard-resize'
import { installViewportInput } from './use-viewport-input'

afterEach(() => vi.unstubAllGlobals())

function setup(select = true) {
  const win = new EventTarget()
  vi.stubGlobal('window', win)
  const capture = new Set<number>()
  const pointerTarget = {
    setPointerCapture: (id: number) => capture.add(id),
    hasPointerCapture: (id: number) => capture.has(id),
    releasePointerCapture: (id: number) => capture.delete(id),
  }
  class Handle {
    dataset = { resizeCorner: 'nw', resizeBoard: 'small' }
    focus = vi.fn()
  }
  vi.stubGlobal('SVGRectElement', Handle)
  vi.stubGlobal('HTMLElement', class {})
  const handle = Object.assign(new Handle(), pointerTarget)
  const canvas = Object.assign(new EventTarget(), {
    dataset: {} as DOMStringMap,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    ...pointerTarget,
  })
  const store = createEditorStore(artboardWorkspace)
  store.setUi({ viewport: { zoom: 2, panX: 0, panY: 0 }, canvasSize: { width: 400, height: 300 } })
  if (select) store.selectBoard('small')
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: win })
  const disposeViewport = installViewportInput(
    canvas as unknown as HTMLDivElement,
    { ownerDocument } as unknown as HTMLElement,
    store,
    vi.fn(),
  )
  const disposeResize = installArtboardResize(canvas as unknown as HTMLDivElement, store)
  const pointer = (
    type: string,
    offset = 0,
    button = 0,
    buttons = type === 'pointerup' ? 0 : 1,
    pointerType = 'mouse',
  ) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      pointerId: 1,
      isPrimary: true,
      clientX: 100 + offset,
      clientY: 100 + offset,
      button,
      buttons,
      pointerType,
    })
    Object.defineProperty(event, 'target', { value: handle })
    const stop = vi.spyOn(event, 'stopPropagation')
    canvas.dispatchEvent(event)
    return stop
  }
  const key = (key: string) =>
    win.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }))
  return {
    win,
    canvas,
    capture,
    store,
    handle,
    pointer,
    key,
    disposeResize,
    dispose: () => {
      disposeResize()
      disposeViewport()
    },
  }
}

it('isolates the resize press, updates from the original board and commits once on release', () => {
  const t = setup()
  expect(t.pointer('pointerdown')).toHaveBeenCalled()
  expect(t.capture.has(1)).toBe(true)
  t.pointer('pointermove', -20)
  expect(activeBoard(t.store.getState()).size).toBe(34)
  t.pointer('pointermove', -8)
  expect(activeBoard(t.store.getState()).size).toBe(28)
  t.pointer('pointerup', -4)
  expect(activeBoard(t.store.getState()).size).toBe(26)
  expect(t.store.getState().selectedBoardId).toBe('small')
  expect(t.store.getState().history.past).toHaveLength(1)
  expect(t.capture.size).toBe(0)
  expect(t.canvas.dataset.boardDrag).toBeUndefined()
  t.store.undo()
  expect(t.store.getState().doc).toBe(artboardWorkspace)
  t.dispose()
})

it.each(['pointermove', 'pointerup'])(
  'commits a chorded mouse resize on %s without primary',
  (type) => {
    const t = setup()
    t.pointer('pointerdown')
    t.pointer('pointermove', -20, 2, 3)
    t.pointer('pointermove', -12, 2, 1)
    expect(activeBoard(t.store.getState()).size).toBe(30)
    expect(t.store.getState().tx).not.toBeNull()
    t.pointer(type, -8, type === 'pointermove' ? 0 : 2, type === 'pointermove' ? 2 : 0)
    expect(activeBoard(t.store.getState()).size).toBe(28)
    expect(t.store.getState().tx).toBeNull()
    expect(t.capture.size).toBe(0)
    expect(t.canvas.dataset.boardDrag).toBeUndefined()
    t.pointer('pointerup', -40, 2)
    expect(activeBoard(t.store.getState()).size).toBe(28)
    expect(t.store.getState().history.past).toHaveLength(1)
    t.dispose()
  },
)

it.each(['touch', 'pen'])(
  'commits %s on primary pointerup, not a move with no buttons',
  (pointerType) => {
    const t = setup()
    t.pointer('pointerdown', 0, 0, 1, pointerType)
    t.pointer('pointermove', -20, -1, 0, pointerType)
    expect(t.store.getState().tx).not.toBeNull()
    t.pointer('pointerup', -8, 0, 0, pointerType)
    expect(activeBoard(t.store.getState()).size).toBe(28)
    expect(t.store.getState().history.past).toHaveLength(1)
    t.dispose()
  },
)

it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'dispose'])(
  'cancels on %s',
  (reason) => {
    const t = setup()
    t.pointer('pointerdown')
    t.pointer('pointermove', -20)
    if (reason === 'Escape') expect(t.key(reason)).toBe(false)
    else if (reason === 'blur') t.win.dispatchEvent(new Event(reason))
    else if (reason === 'dispose') t.disposeResize()
    else t.pointer(reason)
    expect(t.store.getState()).toMatchObject({ tx: null, selectedBoardId: 'small' })
    expect(t.store.getState().doc).toBe(artboardWorkspace)
    expect(t.store.getState().history.past).toHaveLength(0)
    expect(t.capture.size).toBe(0)
    expect(t.canvas.dataset.boardDrag).toBeUndefined()
    t.dispose()
  },
)

it('does not record a drag that returns to its starting size', () => {
  const t = setup()
  t.pointer('pointerdown')
  t.pointer('pointermove', -30)
  t.pointer('pointerup')
  expect(t.store.getState().doc).toBe(artboardWorkspace)
  expect(t.store.getState().history.past).toHaveLength(0)
  t.dispose()
})

it.each([' ', 'z', 'middle'])('gives viewport ownership to %j before a handle press', (key) => {
  const t = setup()
  if (key !== 'middle') t.key(key)
  t.pointer('pointerdown', 0, key === 'middle' ? 1 : 0)
  expect(t.canvas.dataset.pan ?? t.canvas.dataset.regionZoom).toBe('drag')
  expect(t.handle.focus).not.toHaveBeenCalled()
  expect(t.store.getState().tx).toBeNull()
  t.dispose()
})

it('does not accept a handle press for an active-only board', () => {
  const t = setup(false)
  t.pointer('pointerdown')
  expect(t.store.getState().tx).toBeNull()
  expect(t.capture.size).toBe(0)
  t.dispose()
})
