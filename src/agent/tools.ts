import { imageResult, type BridgeTool } from 'app-mcp/browser'
import { defineTool, z, type BridgeToolOutput } from 'app-mcp/zod'
import { boardContent } from '../core/model'
import { serializeSvg } from '../core/serialize'
import type { AgentSession, createAgentController } from './controller'
import { applyEditsToolInput, createArtboardInput, duplicateArtboardInput } from './edits'
import { maxPreviewPixels, renderPreview } from './preview'

const boardId = z.string().min(1)

export function createAgentTools(
  controller: ReturnType<typeof createAgentController>,
  session: AgentSession,
): BridgeTool[] {
  const readBoard = (boardId: string, signal: AbortSignal) => {
    if (signal.aborted) return { status: 'canceled' } as const
    const { doc, revision } = controller.snapshot()
    const board = doc.boards.find((board) => board.id === boardId)
    if (!board) return { status: 'missing-board' } as const
    return { status: 'ok', boardId, revision, content: boardContent(board) } as const
  }

  return [
    defineTool({
      name: 'inspect_workspace',
      description: 'List committed boards and permissions, optionally including one board’s paths.',
      input: z.strictObject({ boardId: boardId.optional() }),
      handler: ({ boardId }, { signal }) => {
        if (signal.aborted) return { status: 'canceled' } as const
        const { doc, revision, activeBoardId } = controller.snapshot()
        const target = doc.boards.find((board) => board.id === boardId)
        if (boardId !== undefined && !target) return { status: 'missing-board' } as const
        const boards = doc.boards.map(
          ({ id, name, size, strokeWidth, linecap, linejoin, scaleOnResize }) => ({
            boardId: id,
            name,
            size,
            strokeWidth,
            linecap,
            linejoin,
            scaleOnResize,
            canEdit: controller.canEdit(session, id),
          }),
        )
        const summary = { status: 'ok', boards, revision, activeBoardId } as const
        if (!target) return summary
        const { strokeWidth, linecap, linejoin, shapes } = boardContent(target)
        return {
          ...summary,
          board: {
            boardId: target.id,
            shapes: shapes.map((shape) => ({
              ...shape,
              effectiveStroke: {
                strokeWidth: shape.style.strokeWidth ?? strokeWidth,
                linecap: shape.style.linecap ?? linecap,
                linejoin: shape.style.linejoin ?? linejoin,
              },
            })),
          },
        }
      },
    }),
    defineTool({
      name: 'create_artboard',
      description: 'Create a blank square artboard without changing editor focus.',
      input: createArtboardInput,
      handler: (input, { signal }): BridgeToolOutput => {
        const result = controller.createArtboard({ session, signal }, input)
        return result.status === 'ok'
          ? { status: result.status, revision: result.revision, boardId: result.boardId }
          : { status: result.status }
      },
    }),
    defineTool({
      name: 'duplicate_artboard',
      description: 'Copy an explicit artboard at the expected revision without changing focus.',
      input: duplicateArtboardInput,
      handler: (input, { signal }): BridgeToolOutput => {
        const result = controller.duplicateArtboard({ session, signal }, input)
        return result.status === 'ok'
          ? { status: result.status, revision: result.revision, boardId: result.boardId }
          : { status: result.status }
      },
    }),
    defineTool({
      name: 'apply_edits',
      description:
        'Apply one batch of board-local edits at the expected revision (max 256 path nodes total).',
      input: applyEditsToolInput,
      handler: (input, { signal }): BridgeToolOutput => {
        const result = controller.applyEdits({ session, signal }, input)
        return result.status === 'ok'
          ? { status: result.status, revision: result.revision, shapeIds: result.shapeIds }
          : { status: result.status }
      },
    }),
    defineTool({
      name: 'export_svg',
      description: 'Export standalone SVG for an explicit committed artboard.',
      input: z.strictObject({ boardId }),
      handler: ({ boardId }, { signal }): BridgeToolOutput => {
        const result = readBoard(boardId, signal)
        if (result.status !== 'ok') return { status: result.status }
        const { content, ...metadata } = result
        return { ...metadata, svg: serializeSvg(content) }
      },
    }),
    defineTool({
      name: 'capture_preview',
      description: 'Render a committed artboard as PNG at native size or magnified (default).',
      input: z.strictObject({ boardId, scale: z.enum(['native', 'magnified']).optional() }),
      handler: async ({ boardId, scale = 'magnified' }, { signal }): Promise<BridgeToolOutput> => {
        const result = readBoard(boardId, signal)
        if (result.status !== 'ok') return { status: result.status }
        const { content, revision } = result
        const native = Math.max(1, Math.round(content.size))
        if (native > maxPreviewPixels) return { status: 'preview-too-large' }
        const pixels = scale === 'native' ? native : Math.min(native * 4, maxPreviewPixels)
        try {
          const data = await renderPreview(serializeSvg(content), pixels, signal)
          if (signal.aborted) return { status: 'canceled' }
          return imageResult({
            data,
            mimeType: 'image/png',
            metadata: { boardId, revision, width: pixels, height: pixels },
          })
        } catch {
          return { status: signal.aborted ? 'canceled' : 'preview-failed' }
        }
      },
    }),
  ]
}
