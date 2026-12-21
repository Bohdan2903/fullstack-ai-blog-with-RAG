import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

// A modal question before an action that is easy to click by mistake (an admin's role change).
// Built on <dialog> with showModal(): the browser traps focus inside it, puts the rest of the page
// out of reach, and closes it on Escape - which arrives here as "cancel", so the parent's `open`
// stays the one source of truth. Cancel has the focus when it opens: Enter does not confirm.

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  // "danger" for an action that takes something away.
  tone?: 'default' | 'danger';
  // The action is running: both buttons wait, and the dialog cannot be dismissed.
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = 'default',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      cancelButton.current?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="confirm-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      // A click on the backdrop lands on the <dialog> itself; a click inside lands on its content.
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="grid gap-3 p-6">
        <h2 id="confirm-dialog-title" className="m-0 text-lg">{title}</h2>
        <div className="text-ink-soft text-sm leading-relaxed">{children}</div>
        <div className="mt-2 flex justify-end gap-2">
          <button ref={cancelButton} type="button" className="button secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={tone === 'danger' ? 'button danger' : 'button'} disabled={busy} onClick={onConfirm}>
            {busy ? 'Saving…' : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
