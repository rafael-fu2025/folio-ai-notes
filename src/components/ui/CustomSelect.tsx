'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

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
  footerAction,
  ariaLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value) ?? null;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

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
      setHighlighted((i) => (i + 1) % Math.max(1, options.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlighted((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = options[highlighted];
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

  return (
    <div ref={rootRef} className={`relative ${fullWidth ? 'w-full' : 'inline-block'}`}>
      <button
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

      {open && (
        <div
          role="listbox"
          className={`absolute z-40 mt-1.5 ${align === 'right' ? 'right-0' : 'left-0'} ${
            fullWidth ? 'w-full' : menuWidthClass
          } r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 max-h-64 overflow-y-auto animate-menu-in`}
        >
          {options.map((opt, idx) => {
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
          })}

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
        </div>
      )}
    </div>
  );
}
