import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultDoc, createEditorStore, zoomAt } from '../core'
import { installViewportZoom } from './viewport-zoom'

class Surface {
  constructor(portal = false) {
    this.portal = portal
  }
  private portal: boolean
  hasAttribute(name: string) {
    return this.portal && name === 'data-editor-portal'
  }
}

afterEach(() => vi.unstubAllGlobals())

function setup() {
  vi.stubGlobal('Element', Surface)
  const doc = new EventTarget()
  const shell = Object.assign(new Surface(), { ownerDocument: doc })
  const canvas = Object.assign(new Surface(), {
    dataset: {} as DOMStringMap,
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 200 }),
  })
  const panel = [new Surface(), shell]
  const drawing = [new Surface(), canvas, shell]
  const portal = [new Surface(), new Surface(true)]
  const outside = [new Surface()]
  const store = createEditorStore(createDefaultDoc())
  const start = { zoom: 2, panX: 30, panY: 40 }
  store.setUi({ viewport: start, canvasSize: { width: 400, height: 200 } })
  const controller = new AbortController()
  installViewportZoom(
    canvas as unknown as HTMLElement,
    shell as unknown as HTMLElement,
    store,
    controller.signal,
  )

  const send = (type: string, path: Surface[], props = {}, time = 100) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      composedPath: () => [...path, doc],
      ...props,
    })
    Object.defineProperty(event, 'timeStamp', { value: time })
    doc.dispatchEvent(event)
    return event.defaultPrevented
  }
  const wheel = (path: Surface[], props: WheelEventInit = {}, time?: number) =>
    send(
      'wheel',
      path,
      { clientX: 125, clientY: 80, deltaX: 0, deltaY: -2, deltaMode: 1, ...props },
      time,
    )
  return {
    canvas,
    panel,
    drawing,
    portal,
    outside,
    start,
    send,
    wheel,
    viewport: () => store.getState().ui.viewport,
  }
}

it.each([
  ['drawing', { ctrlKey: true }, { x: 25, y: 30 }],
  ['panel', { metaKey: true }, { x: 200, y: 100 }],
  ['portal', { ctrlKey: true }, { x: 200, y: 100 }],
] as const)(
  'routes modifier-wheel over %s with the appropriate anchor',
  (surface, mods, anchor) => {
    const t = setup()
    expect(t.wheel(t[surface], mods)).toBe(true)
    expect(t.viewport()).toEqual(zoomAt(t.start, 2 * Math.exp(0.32), anchor))
  },
)

it('leaves ordinary editor scrolling and unrelated overlays alone', () => {
  const t = setup()
  expect(t.wheel(t.panel)).toBe(false)
  expect(t.wheel(t.portal)).toBe(false)
  expect(t.wheel(t.outside, { ctrlKey: true })).toBe(false)
  expect(t.send('gesturestart', t.outside)).toBe(false)
  expect(t.send('gesturechange', t.outside, { scale: 2 })).toBe(false)
  expect(t.viewport()).toBe(t.start)
})

it('uses a fixed canvas pointer and starting viewport for Safari cumulative scale', () => {
  const t = setup()
  t.send('pointermove', t.drawing, { clientX: 130, clientY: 90 })
  expect(t.send('gesturestart', t.drawing)).toBe(true)
  t.send('pointermove', t.drawing, { clientX: 150, clientY: 95 })
  expect(t.send('gesturechange', t.drawing, { scale: 1.5 })).toBe(true)
  expect(t.viewport()).toEqual(zoomAt(t.start, 3, { x: 30, y: 40 }))
  t.send('gesturechange', t.drawing, { scale: 2 })
  expect(t.viewport()).toEqual(zoomAt(t.start, 4, { x: 30, y: 40 }))
})

it('prefers Safari start coordinates to the last canvas pointer', () => {
  const t = setup()
  t.send('pointermove', t.drawing, { clientX: 130, clientY: 90 })
  t.send('gesturestart', t.drawing, { clientX: 155, clientY: 80 })
  t.send('gesturechange', t.drawing, { scale: 1.5 })
  expect(t.viewport()).toEqual(zoomAt(t.start, 3, { x: 55, y: 30 }))
})

it('centers portal gestures and deduplicates modifier wheels without swallowing plain scroll', () => {
  const t = setup()
  t.send('gesturestart', t.portal, { clientX: 700, clientY: 20 })
  expect(t.wheel(t.portal, { ctrlKey: true })).toBe(true)
  expect(t.wheel(t.panel)).toBe(false)
  expect(t.wheel(t.outside, { ctrlKey: true })).toBe(false)
  expect(t.viewport()).toBe(t.start)
  t.send('gesturechange', t.portal, { scale: 1.25 })
  const zoomed = t.viewport()
  expect(zoomed).toEqual(zoomAt(t.start, 2.5, { x: 200, y: 100 }))
  t.send('gestureend', t.portal, {}, 110)
  expect(t.wheel(t.portal, { ctrlKey: true }, 120)).toBe(true)
  expect(t.viewport()).toBe(zoomed)
  expect(t.wheel(t.portal, { ctrlKey: true }, 210)).toBe(true)
  expect(t.viewport().zoom).toBeGreaterThan(zoomed.zoom)
})

it('suppresses browser zoom without changing the viewport during an artboard drag', () => {
  const t = setup()
  t.canvas.dataset.boardDrag = 'true'
  expect(t.wheel(t.panel, { ctrlKey: true })).toBe(true)
  expect(t.send('gesturestart', t.drawing)).toBe(true)
  expect(t.send('gesturechange', t.drawing, { scale: 2 })).toBe(true)
  delete t.canvas.dataset.boardDrag
  expect(t.send('gesturechange', t.drawing, { scale: 3 })).toBe(true)
  expect(t.viewport()).toBe(t.start)
})
