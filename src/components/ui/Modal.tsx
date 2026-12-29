'use client';

import { ReactNode, RefObject, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  labelledBy?: string;
  children: ReactNode;
  /** Extra classes for the dialog panel (defaults to max-w-lg). */
  className?: string;
  /** Element to focus when the dialog opens. Falls back to the first focusable element. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** When true, Escape/backdrop/close button are disabled while an action is running. */
  busy?: boolean;
  /** Allow closing by clicking the backdrop (default true, ignored while busy). */
  closeOnBackdrop?: boolean;
  /** Show the header close button (default true). */
  showClose?: boolean;
  /** Accessible name used when neither title nor labelledBy is supplied. */
  ariaLabel?: string;
  footer?: ReactNode;
}

let scrollLockCount = 0;
let originalBodyOverflow = '';

function lockBodyScroll(): void {
  if (typeof document === 'undefined') return;
  if (scrollLockCount === 0) {
    originalBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

function unlockBodyScroll(): void {
  if (typeof document === 'undefined') return;
  if (scrollLockCount > 0) scrollLockCount -= 1;
  if (scrollLockCount === 0) {
    document.body.style.overflow = originalBodyOverflow;
    originalBodyOverflow = '';
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hidden) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof window !== 'undefined') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  });
}

export function Modal({
  open,
  onClose,
  title,
  labelledBy,
  children,
  className,
  initialFocusRef,
  busy = false,
  closeOnBackdrop = true,
  showClose = true,
  ariaLabel,
  footer,
}: ModalProps) {
  const [mounted, setMounted] = useState(false);
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  const initialFocusRefLatest = useRef(initialFocusRef);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    onCloseRef.current = onClose;
    busyRef.current = busy;
    initialFocusRefLatest.current = initialFocusRef;
  });

  useEffect(() => {
    if (!open || !mounted) return;
    const panel = panelRef.current;
    if (!panel) return;

    const previouslyFocused = document.activeElement;
    previousFocusRef.current =
      previouslyFocused instanceof HTMLElement && previouslyFocused !== document.body
        ? previouslyFocused
        : null;

    lockBodyScroll();

    const focusInitial = () => {
      const explicit = initialFocusRefLatest.current?.current ?? null;
      const target = explicit ?? getFocusableElements(panel)[0] ?? panel;
      try {
        target.focus();
      } catch {
        // ignore focus failures
      }
    };
    focusInitial();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!busyRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = getFocusableElements(panel);
      if (focusables.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !panel.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      unlockBodyScroll();
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && document.contains(prev)) {
        try {
          prev.focus();
        } catch {
          // ignore restore failures
        }
      }
    };
  }, [open, mounted]);

  if (!open || !mounted || typeof document === 'undefined') return null;

  const hasHeader = Boolean(title) || showClose;
  const labelledById = labelledBy ?? (title ? titleId : undefined);

  return createPortal(
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && closeOnBackdrop && !busy) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/45 animate-backdrop-in"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledById}
        aria-label={!labelledById ? ariaLabel ?? 'Dialog' : undefined}
        tabIndex={-1}
        className={`${className ?? 'max-w-lg'} w-full r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden animate-dialog-in flex flex-col max-h-[85vh] outline-none`}
      >
        {hasHeader && (
          <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between gap-2 shrink-0">
            {title ? (
              <h2 id={titleId} className="text-sm font-semibold">
                {title}
              </h2>
            ) : (
              <span />
            )}
            {showClose && (
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="p-1 r-control text-ink-500 dark:text-ink-400 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-40"
                aria-label="Close dialog"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>

        {footer && <div className="shrink-0">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export default Modal;
