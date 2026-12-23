'use client';

import { ReactNode, useEffect, useRef } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
  /**
   * Keep focus where it is while the menu is open (e.g. a textarea with a
   * highlighted selection, so the selection highlight stays visible).
   */
  keepFocus?: boolean;
}

interface Props {
  menu: ContextMenuState | null;
  onClose: () => void;
}

function getEnabledMenuItems(container: HTMLElement | null): HTMLButtonElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])')
  );
}

export function ContextMenu({ menu, onClose }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const isOpen = Boolean(menu);
  const keepFocus = Boolean(menu?.keepFocus);

  useEffect(() => {
    if (!isOpen) return;
    const container = ref.current;
    const previouslyFocused = document.activeElement;
    previousFocusRef.current =
      previouslyFocused instanceof HTMLElement && previouslyFocused !== document.body
        ? previouslyFocused
        : null;

    const focusFirst = () => {
      const containerNow = ref.current;
      if (!containerNow) return;
      const first = getEnabledMenuItems(containerNow)[0];
      try {
        (first ?? containerNow).focus();
      } catch {
        // ignore focus errors
      }
    };

    // When preserving an editor selection highlight, do not steal focus from
    // the textarea on open; keyboard navigation still focuses items on demand.
    const raf = keepFocus ? 0 : requestAnimationFrame(focusFirst);

    const moveFocus = (delta: number) => {
      const items = getEnabledMenuItems(ref.current);
      if (items.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const currentIdx = active ? items.indexOf(active as HTMLButtonElement) : -1;
      let nextIdx: number;
      if (currentIdx === -1) {
        nextIdx = delta > 0 ? 0 : items.length - 1;
      } else {
        nextIdx = (currentIdx + delta + items.length) % items.length;
      }
      items[nextIdx]?.focus();
    };

    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveFocus(-1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        getEnabledMenuItems(ref.current)[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        const items = getEnabledMenuItems(ref.current);
        items[items.length - 1]?.focus();
      } else if (e.key === 'Tab') {
        onCloseRef.current();
      }
    };
    const onScroll = () => onCloseRef.current();

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      const active = document.activeElement;
      const focusLost =
        !active ||
        active === document.body ||
        (container !== null && container.contains(active));
      if (prev && document.contains(prev) && focusLost) {
        try {
          prev.focus();
        } catch {
          // ignore restore errors
        }
      }
    };
  }, [isOpen, keepFocus]);

  if (!menu) return null;

  const estimatedWidth = 212;
  const estimatedHeight = Math.min(360, menu.items.length * 32 + 16);
  const left =
    typeof window !== 'undefined'
      ? Math.min(menu.x, Math.max(8, window.innerWidth - estimatedWidth - 8))
      : menu.x;
  const top =
    typeof window !== 'undefined'
      ? Math.min(menu.y, Math.max(8, window.innerHeight - estimatedHeight - 8))
      : menu.y;

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-orientation="vertical"
      style={{ left, top }}
      className="fixed z-50 w-52 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl py-1 text-xs animate-menu-in outline-none focus:outline-none"
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        // Prevent buttons from taking focus away from an editor selection.
        if (keepFocus) e.preventDefault();
      }}
    >
      {menu.items.map((item) => (
        <div key={item.id} role="none">
          {item.dividerBefore && (
            <div
              role="separator"
              className="my-1 border-t border-paper-200 dark:border-ink-800"
            />
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            onMouseEnter={(e) => {
              if (!item.disabled && !keepFocus) e.currentTarget.focus();
            }}
            onClick={() => {
              onCloseRef.current();
              item.onClick();
            }}
            className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors disabled:opacity-40 focus:outline-none focus:bg-paper-100 dark:focus:bg-ink-800 ${
              item.danger
                ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 focus:bg-red-50 dark:focus:bg-red-950/30'
                : 'text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {item.icon && (
                <span
                  aria-hidden="true"
                  className={item.danger ? 'text-red-500' : 'text-ink-400'}
                >
                  {item.icon}
                </span>
              )}
              <span className="truncate font-medium">{item.label}</span>
            </span>
            {item.shortcut && (
              <kbd className="text-[10px] font-mono text-ink-500 dark:text-ink-400 shrink-0">
                {item.shortcut}
              </kbd>
            )}
          </button>
        </div>
      ))}
    </div>
  );
}
