'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import SubmenuPanel, { getMenuLevelItems } from '@/components/ui/SubmenuPanel';

interface ContextMenuItemBase {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
  /** Marks this item as the current location; shows a check mark. */
  selected?: boolean;
}

/** Either an action, or a one-level submenu (opened by hover, ArrowRight, or click). */
export type ContextMenuItem = ContextMenuItemBase &
  (
    | { onClick: () => void; submenu?: undefined }
    | { submenu: ContextMenuItem[]; onClick?: () => void }
  );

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

export function ContextMenu({ menu, onClose }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const subRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [openSub, setOpenSub] = useState<{ id: string; rect: DOMRect } | null>(null);
  const openSubRef = useRef(openSub);
  const focusSubOnOpenRef = useRef<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  /** When the menu opened; scroll events right after opening are from the scroll that preceded it. */
  const openedAtRef = useRef(0);

  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    openSubRef.current = openSub;
  }, [openSub]);

  const cancelSubClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };
  // Leaving the list (or crossing another item) closes the flyout after a
  // short grace period so the pointer can travel diagonally into it.
  const scheduleSubClose = () => {
    cancelSubClose();
    closeTimerRef.current = window.setTimeout(() => setOpenSub(null), 140);
  };

  const isOpen = Boolean(menu);
  const keepFocus = Boolean(menu?.keepFocus);

  // A freshly opened menu starts with no flyout.
  useEffect(() => {
    setOpenSub(null);
    focusSubOnOpenRef.current = null;
  }, [menu]);

  // A flyout opened from the keyboard focuses its first item once mounted.
  useEffect(() => {
    if (!openSub || focusSubOnOpenRef.current !== openSub.id) return;
    focusSubOnOpenRef.current = null;
    getMenuLevelItems(subRef.current)[0]?.focus();
  }, [openSub]);

  useEffect(() => {
    if (!isOpen) return;
    openedAtRef.current = performance.now();
    const container = ref.current;
    const previouslyFocused = document.activeElement;
    previousFocusRef.current =
      previouslyFocused instanceof HTMLElement && previouslyFocused !== document.body
        ? previouslyFocused
        : null;

    const focusFirst = () => {
      const containerNow = ref.current;
      if (!containerNow) return;
      const first = getMenuLevelItems(containerNow)[0];
      try {
        (first ?? containerNow).focus();
      } catch {
        // ignore focus errors
      }
    };

    // When preserving an editor selection highlight, do not steal focus from
    // the textarea on open; keyboard navigation still focuses items on demand.
    const raf = keepFocus ? 0 : requestAnimationFrame(focusFirst);

    /** The menu level (root or open flyout) that owns keyboard navigation. */
    const activeLevel = (): HTMLElement | null => {
      const root = ref.current;
      const active = document.activeElement as HTMLElement | null;
      const activeMenu = (active?.closest('[role="menu"]') as HTMLElement | null) ?? null;
      return root && activeMenu && activeMenu !== root ? activeMenu : root;
    };

    const moveFocus = (delta: number) => {
      const items = getMenuLevelItems(activeLevel());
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
      const target = e.target as Node;
      const insideRoot = Boolean(ref.current && ref.current.contains(target));
      const insideSub = Boolean(subRef.current && subRef.current.contains(target));
      if (!insideRoot && !insideSub) {
        onCloseRef.current();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current;
      const active = document.activeElement as HTMLElement | null;
      const activeMenu = (active?.closest('[role="menu"]') as HTMLElement | null) ?? null;
      const inSubmenu = Boolean(root && activeMenu && activeMenu !== root);

      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveFocus(-1);
      } else if (e.key === 'ArrowRight') {
        const subId = inSubmenu ? undefined : active?.dataset.submenuId;
        if (subId && active) {
          e.preventDefault();
          cancelSubClose();
          focusSubOnOpenRef.current = subId;
          setOpenSub({ id: subId, rect: active.getBoundingClientRect() });
        }
      } else if (e.key === 'ArrowLeft' && inSubmenu) {
        e.preventDefault();
        const parentId = openSubRef.current?.id;
        setOpenSub(null);
        const parent = parentId
          ? root?.querySelector<HTMLElement>(`button[data-submenu-id="${parentId}"]`)
          : null;
        (parent ?? activeMenu ?? root)?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        getMenuLevelItems(activeLevel())[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        const items = getMenuLevelItems(activeLevel());
        items[items.length - 1]?.focus();
      } else if (e.key === 'Tab') {
        onCloseRef.current();
      }
    };
    // Browsers dispatch `scroll` asynchronously, so scrolling just before the
    // click (or the browser scrolling the trigger into view) can land right
    // after the menu opens. Ignore that burst; only later scrolls close it.
    const SCROLL_OPEN_GRACE_MS = 250;
    const onScroll = () => {
      if (performance.now() - openedAtRef.current < SCROLL_OPEN_GRACE_MS) return;
      onCloseRef.current();
    };

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      cancelSubClose();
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
      onMouseLeave={scheduleSubClose}
      onMouseDown={(e) => {
        // Prevent buttons from taking focus away from an editor selection.
        if (keepFocus) e.preventDefault();
      }}
    >
      {menu.items.map((item) => {
        const subOpen = Boolean(item.submenu && openSub?.id === item.id);
        return (
          <div key={item.id} role="none" className="relative">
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
              data-submenu-id={item.submenu ? item.id : undefined}
              aria-haspopup={item.submenu ? 'menu' : undefined}
              aria-expanded={item.submenu ? subOpen : undefined}
              onMouseEnter={(e) => {
                if (item.disabled) return;
                cancelSubClose();
                if (item.submenu) {
                  setOpenSub({ id: item.id, rect: e.currentTarget.getBoundingClientRect() });
                } else {
                  scheduleSubClose();
                }
                if (!keepFocus) e.currentTarget.focus();
              }}
              onClick={(e) => {
                if (item.submenu) {
                  // Click toggles the flyout (touch, and keyboard Enter/Space).
                  setOpenSub((cur) =>
                    cur?.id === item.id
                      ? null
                      : { id: item.id, rect: e.currentTarget.getBoundingClientRect() }
                  );
                  return;
                }
                onCloseRef.current();
                item.onClick?.();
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
              {item.submenu && (
                <ChevronRight
                  className="w-3 h-3 text-ink-400 shrink-0 -ml-1"
                  aria-hidden="true"
                />
              )}
            </button>
            {item.submenu && subOpen && openSub && (
              <SubmenuPanel
                outerRef={subRef}
                items={item.submenu}
                anchorRect={openSub.rect}
                preventMouseDownFocus={keepFocus}
                focusOnHover={!keepFocus}
                onMouseEnter={cancelSubClose}
                onSelect={(sub) => {
                  onCloseRef.current();
                  sub.onClick?.();
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
