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
}

interface Props {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [menu, onClose]);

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
      style={{ left, top }}
      className="fixed z-50 w-52 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl py-1 text-xs animate-menu-in"
    >
      {menu.items.map((item) => (
        <div key={item.id}>
          {item.dividerBefore && (
            <div className="my-1 border-t border-paper-200 dark:border-ink-800" />
          )}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onClose();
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
  );
}
