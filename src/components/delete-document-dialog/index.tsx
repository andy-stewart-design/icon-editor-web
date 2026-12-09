import { useLayoutEffect, useRef, useState } from 'react'
import {
  DeletePlanChangedError,
  SavedDocumentUnavailableError,
  type DeletePlan,
  type Session,
} from '../../platform/persistence'
import s from './styles.module.css'

export type DeleteDocumentRequest = {
  title: string
  expected: DeletePlan
  trigger: HTMLButtonElement
}

export default function DeleteDocumentDialog({
  session,
  request,
  onDismiss,
  onDeleted,
  onMissing,
}: {
  session: Pick<Session, 'deleteDocument'>
  request: DeleteDocumentRequest
  onDismiss: () => void
  onDeleted: (id: string, blank: Awaited<ReturnType<Session['deleteDocument']>>) => void
  onMissing: (notice: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const pending = useRef(false)
  const [plan, setPlan] = useState(request.expected)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const modal = dialog.current
    if (modal && !modal.open) {
      modal.showModal()
      cancel.current?.focus({ preventScroll: true })
    }
  }, [])

  function dismiss() {
    if (pending.current) return
    // Close before restoring focus: the drawer is inert while the modal is open.
    dialog.current?.close()
    request.trigger.focus({ preventScroll: true })
    onDismiss()
  }

  async function confirm() {
    if (pending.current) return
    pending.current = true
    setDeleting(true)
    setError('')
    try {
      const blank = await session.deleteDocument(plan)
      dialog.current?.close()
      onDeleted(plan.id, blank)
    } catch (reason) {
      if (reason instanceof SavedDocumentUnavailableError) {
        dialog.current?.close()
        onMissing(reason.message)
      } else {
        if (reason instanceof DeletePlanChangedError) {
          setPlan(reason.plan)
          cancel.current?.focus({ preventScroll: true })
        }
        setError(
          reason instanceof Error ? reason.message : 'Could not delete the document. Try again.',
        )
      }
    } finally {
      pending.current = false
      setDeleting(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className={s.confirmation}
      data-mode="overlay"
      aria-labelledby="delete-document-title"
      aria-describedby="delete-document-description"
      aria-busy={deleting}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          // Consume Escape before closing so its native default cannot close the drawer.
          event.preventDefault()
          dismiss()
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }}
    >
      <h2 id="delete-document-title" className={s.heading}>
        Delete document?
      </h2>
      <p id="delete-document-description">
        Delete <strong>{request.title}</strong>? This cannot be undone.
      </p>
      {plan.active && (
        <p>
          Unsaved changes will be discarded.{' '}
          {plan.destination
            ? 'You’ll open another saved document.'
            : 'You’ll start with a new blank document.'}
        </p>
      )}
      {error && (
        <p role="alert" data-mode="alert" className={s.error}>
          {error}
        </p>
      )}
      <footer className={s.actions}>
        <button ref={cancel} type="button" aria-disabled={deleting} onClick={dismiss}>
          Cancel
        </button>
        <button type="button" aria-disabled={deleting} onClick={() => void confirm()}>
          {deleting ? 'Deleting…' : 'Delete'}
        </button>
      </footer>
    </dialog>
  )
}
