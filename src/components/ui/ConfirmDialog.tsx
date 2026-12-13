'use client';

import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface Props {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      onClick={onCancel}
      className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/45 animate-backdrop-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden animate-dialog-in"
      >
        <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {danger && <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />}
            <h3 id="confirm-dialog-title" className="text-sm font-semibold">
              {title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 r-control text-ink-400 hover:bg-paper-100 dark:hover:bg-ink-800"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-3.5 text-xs text-ink-600 dark:text-ink-300 leading-relaxed">
          {description}
        </div>

        <div className="px-4 py-3 bg-paper-50 dark:bg-ink-950/60 border-t border-paper-200 dark:border-ink-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => void onConfirm()}
            className={`h-8 px-3.5 r-control text-xs font-medium text-white ${
              danger
                ? 'bg-red-600 hover:bg-red-700'
                : 'bg-ink-900 hover:bg-ink-800 dark:bg-paper-100 dark:hover:bg-paper-200 dark:text-ink-950'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
