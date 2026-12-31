import React, { useEffect, useRef, useState } from "react";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  requireReason?: boolean;
  reasonPlaceholder?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

export function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel,
  requireReason = true,
  reasonPlaceholder = "Document rationale for the audit log...",
  danger = false,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const busyRef = useRef(busy);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    if (!open) {
      setReason("");
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
      return;
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = requireReason ? inputRef.current : confirmRef.current;
    target?.focus();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busyRef.current) {
        onCancelRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, requireReason]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialog-title"
    >
      <div className="w-full max-w-md rounded-xl bg-surface-elevated p-6 shadow-popover border border-border-strong">
        <h2 id="dialog-title" className="text-[16px] font-semibold tracking-[-0.01em] text-ink">
          {title}
        </h2>
        <p className="mt-2 text-[13px] text-ink-secondary leading-relaxed">{description}</p>

        {requireReason && (
          <div className="mt-4">
            <label htmlFor="dialog-reason" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
              Audit Reason (required)
            </label>
            <input
              id="dialog-reason"
              ref={inputRef}
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder}
              className="field-input"
            />
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-[12px] text-status-danger"
          >
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="btn-secondary"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy || (requireReason && reason.trim().length === 0)}
            onClick={() => onConfirm(reason.trim())}
            className={
              danger
                ? "inline-flex h-8 items-center justify-center rounded-lg bg-status-danger px-3 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-50 transition-opacity"
                : "btn-primary"
            }
          >
            {busy ? "Submitting…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
