import { describe, expect, it } from 'vitest'
import { createDefaultDoc, parseIconDoc } from './model'
import { artboardWorkspace } from './test-fixtures/artboard-workspace'

const [small, large] = artboardWorkspace.boards
const withBoards = (...boards: unknown[]) => ({ ...artboardWorkspace, boards })

describe('workspace schema', () => {
  it('creates one empty board at the origin with artboard defaults', () => {
    const doc = createDefaultDoc()
    expect(doc).toEqual({
      id: expect.any(String),
      version: 3,
      boards: [
        {
          id: expect.any(String),
          name: 'Artboard 1',
          size: 24,
          strokeWidth: 1.5,
          linecap: 'round',
          linejoin: 'round',
          scaleOnResize: false,
          origin: { x: 0, y: 0 },
          shapes: [],
        },
      ],
    })
  })

  it('round-trips a non-trivial ordered workspace', () => {
    expect(parseIconDoc(JSON.parse(JSON.stringify(artboardWorkspace)))).toEqual({
      kind: 'ok',
      doc: artboardWorkspace,
    })
  })

  it.each([
    ['null', null],
    ['no boards', withBoards()],
    ['duplicate board id', withBoards(small, small)],
    ['shared shape identity', withBoards(small, { ...large, shapes: small.shapes })],
    ['nonfinite origin', withBoards({ ...small, origin: { x: 0, y: Infinity } })],
    ['nonpositive size', withBoards({ ...small, size: 0 })],
    ['missing local stroke width', withBoards({ ...small, strokeWidth: undefined })],
    ['missing local resize behavior', withBoards({ ...small, scaleOnResize: undefined })],
    ['invalid local cap', withBoards({ ...small, linecap: 'invalid' })],
    ['invalid local join', withBoards({ ...small, linejoin: 'invalid' })],
    ['missing shapes', withBoards({ ...small, shapes: undefined })],
    [
      'bad mode',
      withBoards({
        ...small,
        shapes: [
          {
            ...small.shapes[0],
            subpaths: [
              { id: 'sp', closed: false, nodes: [{ id: 'n', p: { x: 1, y: 2 }, mode: 'wobbly' }] },
            ],
          },
        ],
      }),
    ],
    [
      'NaN coordinate',
      withBoards({
        ...small,
        shapes: [
          {
            ...small.shapes[0],
            subpaths: [
              {
                id: 'sp',
                closed: false,
                nodes: [{ id: 'n', p: { x: NaN, y: 2 }, mode: 'corner' }],
              },
            ],
          },
        ],
      }),
    ],
  ])('rejects %s as invalid', (_name, input) => {
    expect(parseIconDoc(input).kind).toBe('invalid')
  })

  it.each([-1, NaN, Infinity, '2', null])('rejects invalid cornerRadius %s', (radius) => {
    const doc: typeof artboardWorkspace = JSON.parse(JSON.stringify(artboardWorkspace))
    const node = doc.boards[0].shapes[0].subpaths[0].nodes[0]
    Object.assign(node, { cornerRadius: radius })
    expect(parseIconDoc(doc)).toMatchObject({
      kind: 'invalid',
      reason: expect.stringContaining('.cornerRadius:'),
    })
  })

  it.each([-1, NaN, Infinity, '2', null])('rejects invalid shape default %s', (radius) => {
    const doc: typeof artboardWorkspace = JSON.parse(JSON.stringify(artboardWorkspace))
    Object.assign(doc.boards[0].shapes[0], { defaultCornerRadius: radius })
    expect(parseIconDoc(doc)).toMatchObject({
      kind: 'invalid',
      reason: expect.stringContaining('.defaultCornerRadius:'),
    })
  })

  it('reports a newer version before validating', () => {
    expect(parseIconDoc({ version: 4 })).toEqual({ kind: 'newerVersion', version: 4 })
  })
})
