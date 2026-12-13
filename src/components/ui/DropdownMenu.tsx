'use client';

import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface DropdownMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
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
}

export function DropdownMenu({
  trigger,
  items,
  align = 'right',
  widthClass = 'w-56',
  ariaLabel = 'Menu',
}: Props) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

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
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const menuEl =
    open && mounted
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{
              position: 'fixed',
              top: coords ? `${coords.top}px` : '-9999px',
              left: coords ? `${coords.left}px` : '-9999px',
              maxHeight: coords ? `${coords.maxHeight}px` : undefined,
              zIndex: 130,
            }}
            className={`${widthClass} overflow-y-auto r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 text-xs animate-menu-in`}
          >
            {items.map((item) => (
              <div key={item.id}>
                {item.dividerBefore && (
                  <div className="my-1 border-t border-paper-200 dark:border-ink-800" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                  className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors disabled:opacity-40 ${
                    item.danger
                      ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30'
                      : 'text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {item.icon && (
                      <span className={item.danger ? 'text-red-500 shrink-0' : 'text-ink-400 shrink-0'}>
                        {item.icon}
                      </span>
                    )}
                    <span className="truncate font-medium">{item.label}</span>
                  </span>
                  {item.shortcut && (
                    <kbd className="text-[10px] font-mono text-ink-400 shrink-0">{item.shortcut}</kbd>
                  )}
                </button>
              </div>
            ))}
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={triggerRef} className="relative inline-block">
      <div
        role="button"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        {trigger}
      </div>
      {menuEl}
    </div>
  );
}
