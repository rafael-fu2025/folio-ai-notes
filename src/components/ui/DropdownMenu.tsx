'use client';

import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface DropdownMenuItem {
  id: string;
  label: string;
  /** Optional secondary line shown beneath the label. */
  description?: string;
  icon?: ReactNode;
  shortcut?: string;
  /** Marks this item as the currently selected option. */
  selected?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

interface Props {
  trigger: ReactNode;
  items: DropdownMenuItem[];
  align?: 'left' | 'right';
  widthClass?: string;
  ariaLabel?: string;
  /** Extra classes for the trigger wrapper (e.g. flex sizing for long labels). */
  triggerClassName?: string;
}

function getEnabledItems(container: HTMLElement | null): HTMLButtonElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])')
  );
}

export function DropdownMenu({
  trigger,
  items,
  align = 'right',
  widthClass = 'w-56',
  ariaLabel = 'Menu',
  triggerClassName = '',
}: Props) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number } | null>(
    null
  );
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerButtonRef = useRef<HTMLDivElement | null>(null);
  const openFocusLastRef = useRef(false);
  const onTriggerRef = useRef(triggerRef);
  onTriggerRef.current = triggerRef;

  useEffect(() => {
    setMounted(true);
  }, []);

  const focusTrigger = useCallback(() => {
    const el = triggerButtonRef.current;
    try {
      el?.focus();
    } catch {
      // ignore
    }
  }, []);

  const closeMenu = useCallback(
    (restoreFocus: boolean) => {
      setOpen(false);
      if (restoreFocus) {
        // Wait for the state update to commit before restoring focus.
        requestAnimationFrame(focusTrigger);
      }
    },
    [focusTrigger]
  );

  const updatePosition = useCallback(() => {
    const trig = triggerRef.current;
    if (!trig) return;
    const rect = trig.getBoundingClientRect();
    const menuWidth = menuRef.current?.offsetWidth || 224;
    const menuHeight = menuRef.current?.offsetHeight || 280;
    const margin = 8;

    let left = align === 'right' ? rect.right - menuWidth : rect.left;
    if (left + menuWidth > window.innerWidth - margin) {
      left = window.innerWidth - margin - menuWidth;
    }
    if (left < margin) left = margin;

    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    let top = rect.bottom + 6;
    let maxHeight = Math.max(160, spaceBelow - 6);

    if (spaceBelow < Math.min(menuHeight, 240) && spaceAbove > spaceBelow) {
      maxHeight = Math.max(160, spaceAbove - 6);
      top = Math.max(margin, rect.top - Math.min(menuHeight, maxHeight) - 6);
    }

    setCoords({ top, left, maxHeight });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  // Focus the first enabled menu item when the menu opens. When opened with
  // ArrowUp, focus the last enabled item instead.
  useEffect(() => {
    if (!open || !mounted) return;
    const focusLast = openFocusLastRef.current;
    openFocusLastRef.current = false;
    const raf = requestAnimationFrame(() => {
      const enabled = getEnabledItems(menuRef.current);
      const target = focusLast ? enabled[enabled.length - 1] : enabled[0];
      try {
        (target ?? menuRef.current)?.focus();
      } catch {
        // ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
        return;
      }
      const menu = menuRef.current;
      const focusInsideMenu = Boolean(menu && menu.contains(document.activeElement));
      if (!focusInsideMenu) return;

      if (e.key === 'Tab') {
        setOpen(false);
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
        return;
      }
      e.preventDefault();
      const enabled = getEnabledItems(menu);
      if (enabled.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = active ? enabled.indexOf(active as HTMLButtonElement) : -1;
      let nextIdx: number;
      if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = enabled.length - 1;
      else if (e.key === 'ArrowDown') nextIdx = idx === -1 ? 0 : (idx + 1) % enabled.length;
      else nextIdx = idx === -1 ? enabled.length - 1 : (idx - 1 + enabled.length) % enabled.length;
      enabled[nextIdx]?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, closeMenu]);

  const setTriggerNode = useCallback((node: HTMLDivElement | null) => {
    triggerRef.current = node;
    triggerButtonRef.current = node;
  }, []);

  const menuEl =
    open && mounted
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              top: coords ? `${coords.top}px` : '-9999px',
              left: coords ? `${coords.left}px` : '-9999px',
              maxHeight: coords ? `${coords.maxHeight}px` : undefined,
              zIndex: 130,
            }}
            className={`${widthClass} overflow-y-auto r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 text-xs animate-menu-in outline-none`}
          >
            {items.map((item) => (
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
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={(e) => {
                    // Keep real DOM focus on the hovered item so Enter/Space activate it.
                    if (!item.disabled) e.currentTarget.focus();
                  }}
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                    requestAnimationFrame(focusTrigger);
                  }}
                  className={`w-full px-3 py-1.5 text-left flex ${
                    item.description ? 'items-start' : 'items-center'
                  } justify-between gap-2 transition-colors disabled:opacity-40 focus:outline-none focus:bg-paper-100 dark:focus:bg-ink-800 ${
                    item.danger
                      ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 focus:bg-red-50 dark:focus:bg-red-950/30'
                      : 'text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800'
                  }`}
                >
                  <span
                    className={`flex gap-2 min-w-0 ${
                      item.description ? 'items-start' : 'items-center'
                    }`}
                  >
                    {item.icon && (
                      <span
                        aria-hidden="true"
                        className={`${item.description ? 'mt-0.5' : ''} ${
                          item.danger ? 'text-red-500' : 'text-ink-400'
                        } shrink-0`}
                      >
                        {item.icon}
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{item.label}</span>
                      {item.description && (
                        <span className="block text-[10px] leading-snug text-ink-500 dark:text-ink-400 mt-0.5">
                          {item.description}
                        </span>
                      )}
                    </span>
                  </span>
                  {item.shortcut ? (
                    <kbd className="text-[10px] font-mono text-ink-500 dark:text-ink-400 shrink-0">
                      {item.shortcut}
                    </kbd>
                  ) : item.selected ? (
                    <span
                      aria-hidden="true"
                      className="text-ink-500 dark:text-paper-200 shrink-0 text-xs leading-4"
                    >
                      ✓
                    </span>
                  ) : null}
                </button>
              </div>
            ))}
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={setTriggerNode} className={`relative inline-block ${triggerClassName}`}>
      <div
        role="button"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
            e.preventDefault();
            openFocusLastRef.current = false;
            setOpen(true);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            openFocusLastRef.current = true;
            setOpen(true);
          } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            setOpen(false);
          }
        }}
        className="cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 rounded-[4px]"
      >
        {trigger}
      </div>
      {menuEl}
    </div>
  );
}
