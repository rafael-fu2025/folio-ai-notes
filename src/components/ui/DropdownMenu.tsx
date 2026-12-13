'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';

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
  widthClass = 'w-48',
  ariaLabel = 'Menu',
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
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

  return (
    <div ref={rootRef} className="relative inline-block">
      <div
        role="button"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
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

      {open && (
        <div
          role="menu"
          className={`absolute z-40 mt-1.5 ${align === 'right' ? 'right-0' : 'left-0'} ${widthClass} r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 text-xs animate-menu-in`}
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
                    <span className={item.danger ? 'text-red-500' : 'text-ink-400'}>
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
        </div>
      )}
    </div>
  );
}
