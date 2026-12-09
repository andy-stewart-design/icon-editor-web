import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { useEditor } from '../../hooks/use-editor'
import {
  planDeletion,
  SavedDocumentUnavailableError,
  type Session,
} from '../../platform/persistence'
import DeleteDocumentDialog, { type DeleteDocumentRequest } from '../delete-document-dialog'
import IconClose from '../core/icons/close'
import s from './styles.module.css'

type SavedRow = Awaited<ReturnType<Session['list']>>[number]
type Row = Omit<SavedRow, 'previewSvg'> & { previewSrc?: string }

const untitledDocument = 'Untitled'
const rowLabel = ({ id, boards }: Row) =>
  `${untitledDocument} (${boards.join(', ')} · ${id.slice(0, 8)})`

function toRow({ previewSvg, ...row }: SavedRow): Row {
  return {
    ...row,
    previewSrc: previewSvg ? `data:image/svg+xml,${encodeURIComponent(previewSvg)}` : undefined,
  }
}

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
  const closeLibrary = useRef<HTMLButtonElement>(null)
  const [deletion, setDeletion] = useState<DeleteDocumentRequest | null>(null)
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
      setListing({ kind: 'ready', rows: saved.map(toRow), notice })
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

  const rows = listing.kind === 'ready' ? listing.rows : []
  const openRow = rows.find((row) => row.id === active)
  const otherRows = rows.filter((row) => row.id !== active)

  function renderRow(row: Row) {
    const { id, previewSrc } = row
    const isOpen = id === active
    return (
      <li key={id} className={isOpen ? `${s.row} ${s.openRow}` : s.row}>
        {previewSrc ? (
          <img className={s.thumbnail} src={previewSrc} alt="" loading="lazy" />
        ) : (
          <div className={s.thumbnail} />
        )}
        <div>
          {!isOpen ? (
            <button
              className={s.title}
              aria-label={`Open ${rowLabel(row)}`}
              aria-disabled={opening || editing}
              onClick={() => {
                if (!opening && !editing) void open(id)
              }}
            >
              {untitledDocument}
            </button>
          ) : (
            <p className={s.title}>{untitledDocument}</p>
          )}
        </div>
        <button
          type="button"
          className={s.delete}
          aria-label={`Delete ${rowLabel(row)}`}
          disabled={opening || (isOpen && editing)}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true })
            setDeletion({
              title: untitledDocument,
              expected: planDeletion(id, active, rows).plan,
              trigger: event.currentTarget,
            })
          }}
        >
          Delete
        </button>
      </li>
    )
  }

  return (
    <>
      <dialog
        ref={dialog}
        className={s.drawer}
        data-mode="overlay"
        aria-labelledby="document-library-title"
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape' && event.repeat) event.preventDefault()
        }}
        onCancel={(event) => {
          if (opening || deletion) event.preventDefault()
        }}
      >
        <header className={s.header}>
          <h2 id="document-library-title" className={s.heading}>
            Documents
          </h2>
          <button
            ref={closeLibrary}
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
        {openRow && (
          <section aria-labelledby="open-document-heading">
            <h3 id="open-document-heading" className={s.sectionHeading}>
              Open now
            </h3>
            <ul className={s.list}>{renderRow(openRow)}</ul>
          </section>
        )}
        {otherRows.length > 0 && (
          <section className={s.otherSection} aria-labelledby="other-documents-heading">
            <h3 id="other-documents-heading" className={s.sectionHeading}>
              Other documents
            </h3>
            <ul className={s.list}>{otherRows.map(renderRow)}</ul>
          </section>
        )}
        {listing.kind === 'ready' && !rows.length && <p role="status">No saved documents yet.</p>}
      </dialog>
      {deletion && (
        <DeleteDocumentDialog
          session={session}
          request={deletion}
          onDismiss={() => setDeletion(null)}
          onDeleted={(id, blank) => {
            closeLibrary.current?.focus({ preventScroll: true })
            setDeletion(null)
            setListing((current) => {
              if (current.kind !== 'ready') return current
              const rows = current.rows.filter((row) => row.id !== id)
              if (blank) rows.push(toRow(blank))
              return { kind: 'ready', rows, notice: '' }
            })
          }}
          onMissing={(notice) => {
            closeLibrary.current?.focus({ preventScroll: true })
            setDeletion(null)
            void loadList(notice)
          }}
        />
      )}
    </>
  )
}
