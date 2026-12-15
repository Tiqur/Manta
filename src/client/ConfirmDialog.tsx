import { useEffect, useId, useRef, useState } from 'react'

export type ConfirmOptions = {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

type Pending = ConfirmOptions & { resolve: (value: boolean) => void }

function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmOptions & { onConfirm: () => void; onCancel: () => void }) {
  const titleId = useId()
  const messageId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancelRef.current?.focus()
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onCancel])
  return (
    <div
      className="confirmBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        className="confirmDialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
      >
        <h2 id={titleId}>{title ?? 'Please confirm'}</h2>
        <p id={messageId}>{message}</p>
        <div className="confirmActions">
          <button type="button" ref={cancelRef} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={danger ? 'danger' : 'primary'} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function useConfirm() {
  const [pending, setPending] = useState<Pending>()
  function confirm(options: ConfirmOptions | string) {
    return new Promise<boolean>((resolve) => {
      setPending({
        ...(typeof options === 'string' ? { message: options } : options),
        resolve,
      })
    })
  }
  function finish(value: boolean) {
    pending?.resolve(value)
    setPending(undefined)
  }
  const dialog = pending ? (
    <ConfirmDialog {...pending} onConfirm={() => finish(true)} onCancel={() => finish(false)} />
  ) : null
  return { confirm, dialog }
}
