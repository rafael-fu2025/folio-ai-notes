'use client';

import { ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Search } from 'lucide-react';
import SubmenuPanel, { getMenuLevelItems, SubmenuItem } from '@/components/ui/SubmenuPanel';

interface DropdownMenuItemBase {
  id: string;
  label: string;
  /** Optional secondary line shown beneath the label. */
  description?: string;
  /** Extra text used only by menu search (never displayed). */
  keywords?: string;
  icon?: ReactNode;
  shortcut?: string;
  /** Marks this item as the currently selected option. */
  selected?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
}

/** Either an action, or a one-level submenu (opened by hover, ArrowRight, or click). */
export type DropdownMenuItem = DropdownMenuItemBase &
  (
    | { onClick: () => void; submenu?: undefined }
    | { submenu: SubmenuItem[]; onClick?: () => void }
  );

interface Props {
  trigger: ReactNode;
  items: DropdownMenuItem[];
  align?: 'left' | 'right';
  widthClass?: string;
  ariaLabel?: string;
  /** Extra classes for the trigger wrapper (e.g. flex sizing for long labels). */
  triggerClassName?: string;
  /** Show a search input at the top of the menu to filter items by label/description/keywords. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Message shown when a search has no matches. */
  emptyLabel?: string;
  /**
   * Cap the scrollable list to roughly this many visible items before scrolling.
   * Only applies to the searchable list layout.
   */
  maxVisibleItems?: number;
}

export function DropdownMenu({
  trigger,
  items,
  align = 'right',
  widthClass = 'w-56',
  ariaLabel = 'Menu',
  triggerClassName = '',
  searchable = false,
  searchPlaceholder = 'Search...',
  emptyLabel = 'No matches.',
  maxVisibleItems,
}: Props) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number } | null>(
    null
  );
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerButtonRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const openFocusLastRef = useRef(false);
  const onTriggerRef = useRef(triggerRef);
  onTriggerRef.current = triggerRef;

  // Open flyout (one level at most), its portal wrapper, and a close grace timer.
  const [openSub, setOpenSub] = useState<{ id: string; rect: DOMRect } | null>(null);
  const openSubRef = useRef(openSub);
  const subRef = useRef<HTMLDivElement | null>(null);
  const focusSubOnOpenRef = useRef<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    openSubRef.current = openSub;
  }, [openSub]);

  const cancelSubClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  // Leaving the list (or crossing another item) closes the flyout after a
  // short grace period so the pointer can travel diagonally into it.
  const scheduleSubClose = useCallback(() => {
    cancelSubClose();
    closeTimerRef.current = window.setTimeout(() => setOpenSub(null), 140);
  }, [cancelSubClose]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) {
      setOpenSub(null);
      setQuery('');
      focusSubOnOpenRef.current = null;
      cancelSubClose();
    }
  }, [open, cancelSubClose]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleItems = useMemo(() => {
    if (!searchable || !normalizedQuery) return items;
    const matched = items.filter((item) => {
      const haystack = `${item.label} ${item.description || ''} ${item.keywords || ''}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
    // Never render a leading separator after filtering.
    return matched.map((item, idx) =>
      idx === 0 && item.dividerBefore ? { ...item, dividerBefore: false } : item
    );
  }, [items, searchable, normalizedQuery]);

  // A flyout opened from the keyboard focuses its first item once mounted.
  useEffect(() => {
    if (!openSub || focusSubOnOpenRef.current !== openSub.id) return;
    focusSubOnOpenRef.current = null;
    getMenuLevelItems(subRef.current)[0]?.focus();
  }, [openSub]);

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

  // Focus the search box (or the first enabled menu item) when the menu opens.
  // When opened with ArrowUp, focus the last enabled item instead.
  useEffect(() => {
    if (!open || !mounted) return;
    const focusLast = openFocusLastRef.current;
    openFocusLastRef.current = false;
    const raf = requestAnimationFrame(() => {
      if (searchable && !focusLast) {
        try {
          searchRef.current?.focus();
        } catch {
          // ignore
        }
        return;
      }
      const enabled = getMenuLevelItems(menuRef.current);
      const target = focusLast ? enabled[enabled.length - 1] : enabled[0];
      try {
        (target ?? menuRef.current)?.focus();
      } catch {
        // ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, mounted, searchable]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideSub = Boolean(subRef.current && subRef.current.contains(target));
      if (
        !insideSub &&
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
      const sub = subRef.current;
      const active = document.activeElement as HTMLElement | null;
      const activeMenu = (active?.closest('[role="menu"]') as HTMLElement | null) ?? null;
      const focusInsideMenu =
        Boolean(menu && activeMenu === menu) || Boolean(sub && activeMenu === sub);
      if (!focusInsideMenu) return;

      // Keyboard navigation belongs to the level that holds focus.
      const inSubmenu = Boolean(sub && activeMenu === sub);

      if (e.key === 'Tab') {
        setOpen(false);
        return;
      }
      if (e.key === 'ArrowRight') {
        const subId = inSubmenu ? undefined : active?.dataset.submenuId;
        if (subId && active) {
          e.preventDefault();
          cancelSubClose();
          focusSubOnOpenRef.current = subId;
          setOpenSub({ id: subId, rect: active.getBoundingClientRect() });
        }
        return;
      }
      if (e.key === 'ArrowLeft' && inSubmenu) {
        e.preventDefault();
        const parentId = openSubRef.current?.id;
        setOpenSub(null);
        const parent = parentId
          ? menu?.querySelector<HTMLElement>(`button[data-submenu-id="${parentId}"]`)
          : null;
        (parent ?? menu)?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
        return;
      }
      // Let Home/End move the caret while typing in the search box.
      if (active === searchRef.current && (e.key === 'Home' || e.key === 'End')) return;
      e.preventDefault();
      const enabled = getMenuLevelItems(inSubmenu ? sub : menu);
      if (enabled.length === 0) return;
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
      cancelSubClose();
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, closeMenu, cancelSubClose]);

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
            className={`${widthClass} ${
              searchable ? 'flex flex-col overflow-hidden' : 'overflow-y-auto py-1'
            } r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl text-xs animate-menu-in outline-none`}
            onMouseLeave={scheduleSubClose}
          >
            {searchable && (
              <div className="shrink-0 p-1.5 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900">
                <div className="relative">
                  <Search
                    className="w-3 h-3 text-ink-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        getMenuLevelItems(menuRef.current)[0]?.click();
                      }
                    }}
                    className="w-full h-7 pl-7 pr-2 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
                  />
                </div>
              </div>
            )}
            <div
              data-testid="dropdown-scroll-list"
              style={
                searchable && maxVisibleItems && maxVisibleItems > 0
                  ? { maxHeight: `${Math.max(1, Math.round(maxVisibleItems)) * 28 + 8}px` }
                  : undefined
              }
              className={
                searchable ? 'overflow-y-auto overscroll-contain min-h-0 flex-1 py-1' : 'contents'
              }
            >
            {visibleItems.length === 0 && searchable && normalizedQuery ? (
              <div className="px-3 py-2 text-[11px] text-ink-500 dark:text-ink-400">
                {emptyLabel}
              </div>
            ) : null}
            {visibleItems.map((item) => {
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
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={(e) => {
                    if (item.disabled) return;
                    // Keep real DOM focus on the hovered item so Enter/Space activate it.
                    e.currentTarget.focus();
                    cancelSubClose();
                    if (item.submenu) {
                      setOpenSub({ id: item.id, rect: e.currentTarget.getBoundingClientRect() });
                    } else {
                      scheduleSubClose();
                    }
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
                    setOpen(false);
                    item.onClick?.();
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
                    preventMouseDownFocus
                    focusOnHover
                    onMouseEnter={cancelSubClose}
                    onSelect={(sub) => {
                      setOpen(false);
                      sub.onClick?.();
                      requestAnimationFrame(focusTrigger);
                    }}
                  />
                )}
              </div>
              );
            })}
            </div>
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
