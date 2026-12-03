import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultDoc, createEditorStore, docToScreen } from '../core'
import { fitRegion, regionRect } from './region-zoom'
import { installViewportInput } from './use-viewport-input'

const start = { zoom: 2, panX: 76, panY: -30 }
const size = { width: 400, height: 240 }

afterEach(() => vi.unstubAllGlobals())

it('fits and centers a reversed workspace region with padding', () => {
  const rect = regionRect({ x: 320, y: 190 }, { x: 80, y: 70 })
  const result = fitRegion(start, size, rect)!
  expect(result.zoom).toBeCloseTo(352 / 120)
  const center = docToScreen(result, { x: 62, y: 80 })
  expect(center.x).toBeCloseTo(200)
  expect(center.y).toBeCloseTo(120)
})

it('rejects thin drags and clamps valid regions to the zoom bounds', () => {
  expect(fitRegion(start, size, { x: 10, y: 20, width: 30, height: 2 })).toBeNull()
  expect(fitRegion(start, size, { x: 10, y: 20, width: 4, height: 4 })?.zoom).toBe(32)
  expect(fitRegion(start, size, { x: 10, y: 20, width: 900, height: 500 })?.zoom).toBe(1)
})

function setup() {
  const win = new EventTarget()
  vi.stubGlobal('window', win)
  vi.stubGlobal(
    'HTMLElement',
    class extends EventTarget {
      tagName = 'DIV'
      closest = () => null as EventTarget | null
    },
  )
  const store = createEditorStore(createDefaultDoc())
  store.setUi({ viewport: start, canvasSize: size })
  const capture = new Set<number>()
  const canvas = Object.assign(new EventTarget(), {
    dataset: {} as DOMStringMap,
    getBoundingClientRect: () => ({ ...size, left: 10, top: 20 }),
    setPointerCapture: (id: number) => capture.add(id),
    releasePointerCapture: (id: number) => capture.delete(id),
    hasPointerCapture: (id: number) => capture.has(id),
  })
  const doc = Object.assign(new EventTarget(), { defaultView: win })
  const show = vi.fn()
  const dispose = installViewportInput(
    canvas as unknown as HTMLDivElement,
    { ownerDocument: doc } as unknown as HTMLElement,
    store,
    show,
  )
  const dispatch = (receiver: EventTarget, type: string, props: object, target?: EventTarget) => {
    const event = Object.assign(new Event(type, { cancelable: true }), props)
    if (target) Object.defineProperty(event, 'target', { value: target })
    return receiver.dispatchEvent(event)
  }
  const key = (type: string, key: string, props = {}, target?: HTMLElement) =>
    dispatch(win, type, { key, ...props }, target)
  const pointer = (type: string, clientX = 80, clientY = 70, target?: EventTarget) =>
    dispatch(canvas, type, { pointerId: 1, button: 0, isPrimary: true, clientX, clientY }, target)
  return { win, canvas, store, capture, show, dispose, key, pointer }
}

it.each(['canvas', 'label'])(
  'zooms from the %s after selecting and focusing a label',
  (surface) => {
    const t = setup()
    t.store.selectBoard(t.store.getState().activeBoardId)
    const label = artboardLabel()
    const before = t.store.getState()
    expect(t.key('keydown', 'z', { ctrlKey: true }, label)).toBe(true)
    expect(t.pointer('pointerdown')).toBe(true)
    expect(t.key('keydown', 'z', {}, label)).toBe(false)
    expect(t.pointer('pointerdown', 80, 70, surface === 'label' ? label : undefined)).toBe(false)
    expect(t.capture.has(1)).toBe(true)
    t.key('keyup', 'z', {}, label)
    t.pointer('pointermove', 280, 150)
    expect(t.show).toHaveBeenLastCalledWith({ x: 70, y: 50, width: 200, height: 80 })
    t.pointer('pointerup', 280, 150)
    const after = t.store.getState()
    expect(after.ui.viewport).toEqual(
      fitRegion(start, size, { x: 70, y: 50, width: 200, height: 80 }),
    )
    expect(after).toEqual({ ...before, ui: { ...before.ui, viewport: after.ui.viewport } })
    expect(t.capture.size).toBe(0)
    expect(t.show).toHaveBeenLastCalledWith(null)
    t.dispose()
  },
)

it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'viewport change', 'dispose'])(
  'cancels on %s',
  (reason) => {
    const t = setup()
    t.key('keydown', 'z')
    t.pointer('pointerdown')
    const expected = reason === 'viewport change' ? { ...start, panX: 10 } : start
    if (reason === 'Escape') expect(t.key('keydown', 'Escape')).toBe(false)
    else if (reason === 'blur') t.win.dispatchEvent(new Event('blur'))
    else if (reason === 'viewport change') t.store.setUi({ viewport: expected })
    else if (reason === 'dispose') t.dispose()
    else t.pointer(reason)
    t.pointer('pointerup', 280, 150)
    expect(t.capture.size).toBe(0)
    expect(t.show).toHaveBeenLastCalledWith(null)
    expect(t.store.getState().ui.viewport).toEqual(expected)
    t.dispose()
  },
)

it('does not reserve modified Z or take over a drawing or board drag; Space wins', () => {
  const t = setup()
  expect(t.key('keydown', 'z', { ctrlKey: true })).toBe(true)
  expect(t.key('keydown', 'Z', { metaKey: true, shiftKey: true })).toBe(true)
  expect(t.pointer('pointerdown')).toBe(true)
  t.key('keydown', 'z')
  for (const owner of ['drawing', 'boardDrag']) {
    t.canvas.dataset[owner] = 'true'
    expect(t.pointer('pointerdown')).toBe(true)
    delete t.canvas.dataset[owner]
  }
  t.key('keydown', ' ')
  expect(t.pointer('pointerdown')).toBe(false)
  expect(t.canvas.dataset.pan).toBe('drag')
  expect(t.show).not.toHaveBeenCalled()
  t.pointer('pointerup')
  t.dispose()
})

function artboardLabel() {
  const target = new HTMLElement()
  Object.defineProperties(target, {
    tagName: { value: 'BUTTON' },
    closest: {
      value: (selector: string) => (selector === 'button[data-artboard-label]' ? target : null),
    },
  })
  return target
}

it('allows native Space on a label unless Space is used to pan', () => {
  const t = setup()
  const target = artboardLabel()
  const space = (type: string) => t.key(type, ' ', { code: 'Space' }, target)
  expect(space('keydown')).toBe(true)
  expect(space('keyup')).toBe(true)
  expect(space('keydown')).toBe(true)
  expect(t.pointer('pointerdown')).toBe(false)
  expect(t.canvas.dataset.pan).toBe('drag')
  t.pointer('pointerup')
  expect(space('keyup')).toBe(false)
  t.dispose()
})

it.each(['INPUT', 'BUTTON', 'composite'])('leaves Z to focused %s', (kind) => {
  const t = setup()
  const target = new HTMLElement()
  Object.defineProperties(target, {
    tagName: { value: kind },
    closest: { value: () => (kind === 'composite' ? target : null) },
  })
  const e = Object.assign(new Event('keydown', { cancelable: true }), { key: 'z' })
  Object.defineProperty(e, 'target', { value: target })
  expect(t.win.dispatchEvent(e)).toBe(true)
  expect(t.pointer('pointerdown')).toBe(true)
  t.dispose()
})

it('does not fit a click or let its double click reach the tool after Z is released', () => {
  const t = setup()
  t.key('keydown', 'z')
  t.pointer('pointerdown')
  t.key('keyup', 'z')
  t.pointer('pointerup')
  const mouse = (type: string, detail: number) =>
    t.canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { detail }))
  expect(t.store.getState().ui.viewport).toEqual(start)
  expect(mouse('click', 1)).toBe(false)
  expect(mouse('dblclick', 2)).toBe(false)
  expect(mouse('click', 0)).toBe(true)
  t.pointer('pointerdown')
  expect(mouse('click', 1)).toBe(true)
  expect(mouse('dblclick', 2)).toBe(true)
  t.dispose()
})
