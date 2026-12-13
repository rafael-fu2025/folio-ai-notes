'use client';

import { CSSProperties, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  badge?: string;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  leadingIcon?: ReactNode;
  variant?: 'default' | 'ghost' | 'pill';
  align?: 'left' | 'right';
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  menuWidthClass?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  footerAction?: {
    label: string;
    icon?: ReactNode;
    onClick: () => void;
  };
  ariaLabel?: string;
}

export function CustomSelect({
  value,
  options,
  onChange,
  placeholder = 'Select...',
  leadingIcon,
  variant = 'default',
  align = 'left',
  size = 'sm',
  fullWidth = false,
  menuWidthClass = 'min-w-[176px]',
  searchable = false,
  searchPlaceholder = 'Filter options...',
  footerAction,
  ariaLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [query, setQuery] = useState('');
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selected = options.find((o) => o.value === value) ?? null;

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searchable || !q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.description?.toLowerCase().includes(q) ?? false)
    );
  }, [options, query, searchable]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const spaceBelow = viewportH - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const estimatedHeight = Math.min(272, (filteredOptions.length + (searchable ? 1 : 0)) * 34 + 16);
    const openUp = spaceBelow < Math.min(estimatedHeight, 180) && spaceAbove > spaceBelow;

    const style: CSSProperties = {
      position: 'fixed',
      zIndex: 120,
      maxHeight: Math.min(256, Math.max(120, (openUp ? spaceAbove : spaceBelow) - 8)),
    };

    if (openUp) {
      style.bottom = viewportH - rect.top + gap;
    } else {
      style.top = rect.bottom + gap;
    }

    if (fullWidth) {
      style.width = rect.width;
      style.left = Math.max(8, Math.min(rect.left, viewportW - rect.width - 8));
    } else if (align === 'right') {
      style.right = Math.max(8, viewportW - rect.right);
    } else {
      style.left = Math.max(8, Math.min(rect.left, viewportW - 184));
    }

    setMenuStyle(style);
  }, [align, filteredOptions.length, fullWidth, searchable]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (searchable) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const inTrigger = rootRef.current?.contains(target) ?? false;
      const inMenu = menuRef.current?.contains(target) ?? false;
      if (!inTrigger && !inMenu) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onScrollOrResize = () => updatePosition();

    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, searchable, updatePosition]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const idx = Math.max(0, options.findIndex((o) => o.value === value));
        setHighlighted(idx);
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlighted((i) => (i + 1) % Math.max(1, filteredOptions.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlighted((i) => (i <= 0 ? Math.max(0, filteredOptions.length - 1) : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = filteredOptions[highlighted] ?? filteredOptions[0];
      if (pick) {
        onChange(pick.value);
        setOpen(false);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  const triggerClasses =
    variant === 'ghost'
      ? 'h-7 px-2 r-control bg-transparent hover:bg-paper-100 dark:hover:bg-ink-800 text-ink-700 dark:text-paper-200 border border-transparent hover:border-paper-200 dark:hover:border-ink-700'
      : variant === 'pill'
      ? 'h-6 px-2 r-tag bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:border-paper-300 dark:hover:border-ink-700 text-ink-700 dark:text-paper-200'
      : size === 'md'
      ? 'h-9 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 hover:border-ink-400 dark:hover:border-ink-600 text-ink-900 dark:text-paper-50'
      : 'h-7 px-2.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:border-paper-300 dark:hover:border-ink-700 text-ink-700 dark:text-paper-200';

  const menuNode =
    open && menuStyle && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={menuStyle}
            className={`${
              fullWidth ? '' : menuWidthClass
            } r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 overflow-y-auto animate-menu-in`}
          >
            {searchable && (
              <div className="sticky top-0 z-10 px-1.5 pb-1 pt-0.5 bg-white dark:bg-ink-900 border-b border-paper-200 dark:border-ink-800 mb-1">
                <div className="relative flex items-center">
                  <Search className="w-3 h-3 text-ink-400 absolute left-2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHighlighted(0);
                    }}
                    onKeyDown={handleKeyDown}
                    placeholder={searchPlaceholder}
                    className="w-full h-7 pl-6 pr-2 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-700 text-[11px] focus:outline-none focus:border-accent-600"
                  />
                </div>
              </div>
            )}

            {filteredOptions.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-ink-400 text-center">No matching options</div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlighted;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlighted(idx)}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                      isHighlighted
                        ? 'bg-paper-100 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                        : 'text-ink-700 dark:text-paper-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {opt.icon && <span className="text-ink-400 shrink-0">{opt.icon}</span>}
                      <div className="min-w-0">
                        <div className={`truncate ${isSelected ? 'font-semibold' : 'font-medium'}`}>
                          {opt.label}
                        </div>
                        {opt.description && (
                          <div className="text-[10px] text-ink-400 truncate">{opt.description}</div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {opt.badge && (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] tabular-nums bg-paper-100 dark:bg-ink-800 text-ink-500">
                          {opt.badge}
                        </span>
                      )}
                      {isSelected && <Check className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />}
                    </div>
                  </button>
                );
              })
            )}

            {footerAction && (
              <div className="mt-1 pt-1 border-t border-paper-200 dark:border-ink-800 px-1">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    footerAction.onClick();
                  }}
                  className="w-full px-2 py-1.5 r-control text-left text-xs font-medium text-accent-700 dark:text-emerald-300 hover:bg-accent-50 dark:hover:bg-accent-900/40 flex items-center gap-2"
                >
                  {footerAction.icon}
                  <span>{footerAction.label}</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={rootRef} className={`relative ${fullWidth ? 'w-full' : 'inline-block'}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          if (next) {
            setHighlighted(Math.max(0, options.findIndex((o) => o.value === value)));
          }
          setOpen(next);
        }}
        onKeyDown={handleKeyDown}
        className={`${fullWidth ? 'w-full justify-between' : 'justify-between'} flex items-center gap-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-600 ${triggerClasses}`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {leadingIcon && <span className="text-ink-400 shrink-0">{leadingIcon}</span>}
          {!leadingIcon && selected?.icon && <span className="text-ink-400 shrink-0">{selected.icon}</span>}
          <span className="truncate">{selected ? selected.label : placeholder}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-400 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {menuNode}
    </div>
  );
}
