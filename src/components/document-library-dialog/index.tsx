import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { useEditor } from '../../hooks/use-editor'
import { SavedDocumentUnavailableError, type Session } from '../../platform/persistence'
import s from './styles.module.css'
import IconClose from '../core/icons/close'

type SavedRow = Awaited<ReturnType<Session['list']>>[number]
type Row = Omit<SavedRow, 'previewSvg'> & { previewSrc?: string }
type Listing =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; rows: Row[]; notice: string }

export type DocumentLibraryActions = { show: () => void }

export default function DocumentLibraryDialog({
  session,
  ref,
}: {
  session: Session
  ref: Ref<DocumentLibraryActions>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef(0)
  const [listing, setListing] = useState<Listing>({ kind: 'loading' })
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const active = useEditor((state) => state.committed.doc.id)
  const editing = useEditor((state) => state.tx !== null)

  async function loadList(notice = '') {
    const token = ++request.current
    setError('')
    setListing({ kind: 'loading' })
    try {
      const saved = await session.list()
      if (request.current !== token) return
      const rows = saved.map(({ previewSvg, ...row }) => ({
        ...row,
        previewSrc: previewSvg ? `data:image/svg+xml,${encodeURIComponent(previewSvg)}` : undefined,
      }))
      setListing({ kind: 'ready', rows, notice })
    } catch {
      if (request.current === token) setListing({ kind: 'error' })
    }
  }

  async function open(id: string) {
    setOpening(true)
    setError('')
    try {
      await session.switchDocument(id)
      dialog.current?.close()
    } catch (reason) {
      if (reason instanceof SavedDocumentUnavailableError) void loadList(reason.message)
      else
        setError(
          reason instanceof Error ? reason.message : 'Could not open the document. Try again.',
        )
    } finally {
      setOpening(false)
    }
  }

  useImperativeHandle(ref, () => ({
    show() {
      dialog.current?.showModal()
      void loadList()
    },
  }))

  return (
    <dialog
      ref={dialog}
      className={s.drawer}
      data-mode="elevation"
      aria-labelledby="document-library-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        if (opening) event.preventDefault()
      }}
    >
      <header className={s.header}>
        <h2 id="document-library-title" className={s.heading}>
          Documents
        </h2>
        <button
          className={s.close}
          aria-label="Close document library"
          aria-disabled={opening}
          onClick={() => {
            if (!opening) dialog.current?.close()
          }}
        >
          <IconClose size={12} />
        </button>
      </header>
      {error && (
        <p role="alert" data-mode="alert" className={s.error}>
          {error}
        </p>
      )}
      {listing.kind === 'loading' && <p role="status">Loading saved documents…</p>}
      {listing.kind === 'error' && (
        <>
          <p role="alert" data-mode="alert" className={s.error}>
            Could not load saved documents.
          </p>
          <button type="button" onClick={() => void loadList()}>
            Retry
          </button>
        </>
      )}
      {listing.kind === 'ready' && listing.notice && <p role="status">{listing.notice}</p>}
      {listing.kind === 'ready' &&
        (listing.rows.length ? (
          <ul className={s.list}>
            {listing.rows.map(({ id, boards, previewSrc }) => (
              <li key={id} className={s.row}>
                {previewSrc && (
                  <img className={s.thumbnail} src={previewSrc} alt="" loading="lazy" />
                )}
                <div>
                  {id !== active ? (
                    <button
                      className={s.title}
                      aria-label={`Open Untitled (${boards.join(', ')} · ${id.slice(0, 8)})`}
                      aria-disabled={opening || editing}
                      onClick={() => {
                        if (!opening && !editing) void open(id)
                      }}
                    >
                      Untitled
                    </button>
                  ) : (
                    <p className={s.title}>Untitled {id === active && <span>Active</span>}</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">No saved documents yet.</p>
        ))}
    </dialog>
  )
}
