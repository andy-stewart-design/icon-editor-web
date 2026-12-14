import { describe, expect, it } from 'vitest'
import { boardContent, createDefaultDoc, parseIconDoc } from './model'
import { serializeSvg } from './serialize'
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
          clipToArtboard: false,
          origin: { x: 0, y: 0 },
          shapes: [],
        },
      ],
    })
  })

  it('defaults missing clipping settings to off and rejects non-booleans', () => {
    const parsed = parseIconDoc(withBoards({ ...small, clipToArtboard: undefined }, large))
    if (parsed.kind !== 'ok') throw new Error('expected a valid workspace')
    expect(parsed.doc.boards[0].clipToArtboard).toBe(false)
    const svg = serializeSvg(boardContent(parsed.doc.boards[0]))
    expect(svg).toContain('overflow="visible"')
    expect(svg).toBe(serializeSvg(boardContent(small)))
    expect(parsed.doc.boards[1].clipToArtboard).toBe(false)
    expect(parseIconDoc(withBoards({ ...small, clipToArtboard: 'false' }))).toEqual({
      kind: 'invalid',
      reason: 'board.clipToArtboard: expected boolean',
    })
  })

  it('round-trips a non-trivial ordered workspace', () => {
    expect(parseIconDoc(JSON.parse(JSON.stringify(artboardWorkspace)))).toEqual({
      kind: 'ok',
      doc: artboardWorkspace,
    })
  })

  it('requires persisted junction anchors to be coincident within each shape', () => {
    const [a, b] = small.shapes[0].subpaths[0].nodes
    const member = { ...a, junctionId: 'shared' }
    const other = { ...b, junctionId: 'shared' }
    const source = {
      ...small.shapes[0],
      subpaths: [{ id: 'source', closed: false, nodes: [member] }],
    }
    const branch = { id: 'branch', closed: false, nodes: [other] }
    const parseBranch = () =>
      parseIconDoc(
        withBoards({
          ...small,
          shapes: [{ ...source, subpaths: [...source.subpaths, branch] }],
        }),
      )

    expect(parseBranch()).toMatchObject({
      kind: 'invalid',
      reason: expect.stringContaining('junctionId: anchors in a junction must share coordinates'),
    })
    expect(
      parseIconDoc(
        withBoards({
          ...small,
          shapes: [source, { ...source, id: 'other', subpaths: [branch] }],
        }),
      ).kind,
    ).toBe('ok')
    branch.nodes = [{ ...other, p: member.p }]
    expect(parseBranch().kind).toBe('ok')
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
