'use client';

import { ReactNode, Ref, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface SubmenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
  /** Marks the current location; shows a check mark instead of a shortcut. */
  selected?: boolean;
  onClick?: () => void;
}

interface Props {
  items: SubmenuItem[];
  /** Viewport rect of the parent menu item the panel flies out from. */
  anchorRect: DOMRect;
  /** Keep DOM focus where it is on mousedown (menus preserving an editor selection). */
  preventMouseDownFocus?: boolean;
  /** Move DOM focus to the hovered item so Enter/Space activate it. */
  focusOnHover?: boolean;
  onSelect: (item: SubmenuItem) => void;
  onMouseEnter?: () => void;
  /** Receives the fixed outer wrapper, so the parent menu can treat it as "inside". */
  outerRef?: Ref<HTMLDivElement>;
}

const MARGIN = 8;

/**
 * Enabled items of one menu level only: each button's nearest menu ancestor
 * must be `container` itself, so items of an open flyout are never mixed in.
 */
export function getMenuLevelItems(
  container: HTMLElement | null
): HTMLButtonElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])')
  ).filter((btn) => btn.closest('[role="menu"]') === container);
}

/**
 * A one-level flyout for ContextMenu / DropdownMenu. It is portaled and
 * position: fixed so the scrollable dropdown list never clips it, and it
 * overlaps its anchor by 2px so the hover area is contiguous.
 */
export function SubmenuPanel({
  items,
  anchorRect,
  preventMouseDownFocus = false,
  focusOnHover = true,
  onSelect,
  onMouseEnter,
  outerRef,
}: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: anchorRect.right - 2, top: anchorRect.top });

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let left = anchorRect.right - 2;
    if (rect.right > window.innerWidth - MARGIN) {
      left = Math.max(MARGIN, anchorRect.left + 2 - rect.width);
    }
    let top = anchorRect.top;
    if (top + rect.height > window.innerHeight - MARGIN) {
      top = Math.max(MARGIN, window.innerHeight - MARGIN - rect.height);
    }
    setPos({ left, top });
  }, [anchorRect]);

  return createPortal(
    <div
      ref={outerRef}
      role="menu"
      tabIndex={-1}
      aria-orientation="vertical"
      onMouseEnter={onMouseEnter}
      style={{ position: 'fixed', left: pos.left, top: pos.top, zIndex: 131, paddingLeft: 6 }}
      className="text-xs outline-none"
    >
      <div
        ref={panelRef}
        className="w-52 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl py-1 animate-menu-in"
      >
        {items.map((item) => (
          <div key={item.id} role="none">
            {item.dividerBefore && (
              <div role="separator" className="my-1 border-t border-paper-200 dark:border-ink-800" />
            )}
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={item.disabled}
              onMouseDown={(e) => {
                if (preventMouseDownFocus) e.preventDefault();
              }}
              onMouseEnter={(e) => {
                if (!item.disabled && focusOnHover) e.currentTarget.focus();
              }}
              onClick={() => onSelect(item)}
              className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors disabled:opacity-40 focus:outline-none focus:bg-paper-100 dark:focus:bg-ink-800 ${
                item.danger
                  ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 focus:bg-red-50 dark:focus:bg-red-950/30'
                  : 'text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                {item.icon && (
                  <span aria-hidden="true" className={item.danger ? 'text-red-500' : 'text-ink-400'}>
                    {item.icon}
                  </span>
                )}
                <span className="truncate font-medium">{item.label}</span>
              </span>
              {item.shortcut ? (
                <kbd className="text-[10px] font-mono text-ink-500 dark:text-ink-400 shrink-0">
                  {item.shortcut}
                </kbd>
              ) : item.selected ? (
                <span aria-hidden="true" className="text-ink-500 dark:text-paper-200 shrink-0 text-xs leading-4">
                  ✓
                </span>
              ) : null}
            </button>
          </div>
        ))}
      </div>
    </div>,
    document.body
  );
}

export default SubmenuPanel;
