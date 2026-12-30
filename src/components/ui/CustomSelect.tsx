'use client';

import {
  CSSProperties,
  ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';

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
  /** When searchable is true, let users commit any custom typed value not in options. */
  allowCustomValue?: boolean;
  footerAction?: {
    label: string;
    icon?: ReactNode;
    onClick: () => void;
  };
  ariaLabel?: string;
  /** Optional id applied to the trigger button (useful with <label htmlFor>). */
  id?: string;
  /** Disable interaction entirely. */
  disabled?: boolean;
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
  allowCustomValue = false,
  footerAction,
  ariaLabel,
  id,
  disabled = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [query, setQuery] = useState('');
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const listboxId = `${baseId}-listbox`;
  const optionId = (idx: number) => `${baseId}-option-${idx}`;

  const selected = options.find((o) => o.value === value) ?? null;
  const trimmedQuery = query.trim();
  const canUseCustomValue =
    searchable &&
    allowCustomValue &&
    trimmedQuery.length > 0 &&
    !options.some((o) => o.value.toLowerCase() === trimmedQuery.toLowerCase());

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

  useEffect(() => {
    if (!open) return;
    setHighlighted((h) => {
      const len = filteredOptions.length;
      if (len === 0) return -1;
      const selectedIdx = filteredOptions.findIndex((o) => o.value === value);
      if (h < 0 || h >= len) return Math.max(0, selectedIdx);
      return h;
    });
  }, [filteredOptions, open, value]);

  const setMenuStyleIfChanged = useCallback((next: CSSProperties) => {
    setMenuStyle((prev) => {
      if (!prev) return next;
      if (
        prev.left === next.left &&
        prev.right === next.right &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.maxHeight === next.maxHeight &&
        prev.maxWidth === next.maxWidth
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const spaceBelow = viewportH - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const estimatedHeight = Math.min(
      272,
      (filteredOptions.length + (searchable ? 1 : 0)) * 34 + 16
    );
    const openUp = spaceBelow < Math.min(estimatedHeight, 180) && spaceAbove > spaceBelow;

    // Menus size to their content, never to the trigger's width.
    const measuredWidth = menuRef.current?.offsetWidth ?? 0;
    const fallbackWidth = Math.min(280, Math.max(176, rect.width));
    const menuWidth = measuredWidth > 0 ? measuredWidth : fallbackWidth;
    const maxWidth = Math.max(160, viewportW - 16);

    let left = align === 'right' ? rect.right - menuWidth : rect.left;
    if (left + menuWidth > viewportW - 8) left = viewportW - 8 - menuWidth;
    if (left < 8) left = 8;

    const style: CSSProperties = {
      position: 'fixed',
      zIndex: 120,
      maxHeight: Math.min(256, Math.max(120, (openUp ? spaceAbove : spaceBelow) - 8)),
      maxWidth,
      width: 'max-content',
      left,
    };

    if (openUp) {
      style.bottom = viewportH - rect.top + gap;
    } else {
      style.top = rect.bottom + gap;
    }

    setMenuStyleIfChanged(style);
  }, [align, filteredOptions.length, searchable, setMenuStyleIfChanged]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    updatePosition();
    // Re-measure once the real content width is known so the menu can shift
    // away from the viewport edge without ever matching the trigger width.
    const raf = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(raf);
  }, [open, updatePosition]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        try {
          triggerRef.current?.focus();
        } catch {
          // ignore
        }
      });
    }
  }, []);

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
        if (menuRef.current?.contains(document.activeElement) || rootRef.current?.contains(document.activeElement)) {
          e.preventDefault();
          closeMenu(true);
        }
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
  }, [open, searchable, updatePosition, closeMenu]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const idx = options.findIndex((o) => o.value === value);
    setHighlighted(idx >= 0 ? idx : options.length > 0 ? 0 : -1);
    setOpen(true);
  }, [disabled, options, value]);

  const pickOption = useCallback(
    (opt: SelectOption | undefined) => {
      if (!opt) return;
      onChange(opt.value);
      closeMenu(true);
    },
    [onChange, closeMenu]
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) {
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        closeMenu(true);
      }
      return;
    }
    const len = filteredOptions.length;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (len === 0) return;
      setHighlighted((i) => (i < 0 ? 0 : (i + 1) % len));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (len === 0) return;
      setHighlighted((i) => (i <= 0 ? len - 1 : i - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (len > 0) setHighlighted(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (len > 0) setHighlighted(len - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        pickOption(filteredOptions[highlighted] ?? filteredOptions[0]);
      } else if (canUseCustomValue) {
        onChange(trimmedQuery);
        closeMenu(true);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === 'Tab') {
      setOpen(false);
    } else if (!searchable && e.key.length === 1 && /\S/.test(e.key)) {
      // Simple typeahead on the trigger when the menu is not searchable.
      const ch = e.key.toLowerCase();
      const startIdx = highlighted >= 0 ? highlighted + 1 : 0;
      for (let offset = 0; offset < len; offset += 1) {
        const idx = (startIdx + offset) % len;
        if (filteredOptions[idx]?.label.toLowerCase().startsWith(ch)) {
          setHighlighted(idx);
          break;
        }
      }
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

  const activeDescendant =
    open && highlighted >= 0 && highlighted < filteredOptions.length
      ? optionId(highlighted)
      : undefined;

  const menuNode =
    open && menuStyle && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            onKeyDown={handleKeyDown}
            className={`${menuWidthClass} r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 overflow-y-auto animate-menu-in outline-none`}
          >
            {searchable && (
              <div className="sticky top-0 z-10 px-1.5 pb-1 pt-0.5 bg-white dark:bg-ink-900 border-b border-paper-200 dark:border-ink-800 mb-1">
                <div className="relative flex items-center">
                  <Search
                    className="w-3 h-3 text-ink-500 dark:text-ink-400 absolute left-2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHighlighted(0);
                    }}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    aria-controls={listboxId}
                    aria-activedescendant={activeDescendant}
                    role="combobox"
                    aria-expanded={open}
                    aria-autocomplete="list"
                    className="w-full h-7 pl-6 pr-2 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-700 text-[11px] focus:outline-none focus:border-accent-600"
                  />
                </div>
              </div>
            )}

            {filteredOptions.length === 0 && !canUseCustomValue ? (
              <div className="px-2.5 py-2 text-[11px] text-ink-500 dark:text-ink-400 text-center">
                No matching options
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlighted;
                return (
                  <button
                    key={opt.value}
                    id={optionId(idx)}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={isSelected}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setHighlighted(idx)}
                    onClick={() => pickOption(opt)}
                    className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-xs transition-colors outline-none ${
                      isHighlighted
                        ? 'bg-paper-100 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                        : 'text-ink-700 dark:text-paper-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {opt.icon && (
                        <span className="text-ink-500 dark:text-ink-400 shrink-0" aria-hidden="true">
                          {opt.icon}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className={`truncate ${isSelected ? 'font-semibold' : 'font-medium'}`}>
                          {opt.label}
                        </div>
                        {opt.description && (
                          <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
                            {opt.description}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {opt.badge && (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] tabular-nums bg-paper-100 dark:bg-ink-800 text-ink-500 dark:text-ink-400">
                          {opt.badge}
                        </span>
                      )}
                      {isSelected && (
                        <Check
                          className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  </button>
                );
              })
            )}

            {canUseCustomValue && (
              <div className="mt-1 pt-1 border-t border-paper-200 dark:border-ink-800 px-1">
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onChange(trimmedQuery);
                    closeMenu(true);
                  }}
                  className="w-full px-2 py-1.5 r-control text-left text-xs font-medium text-accent-700 dark:text-emerald-300 hover:bg-accent-50 dark:hover:bg-accent-900/40 flex items-center gap-1.5 outline-none"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Use custom: <span className="font-mono">{trimmedQuery}</span>
                  </span>
                </button>
              </div>
            )}

            {footerAction && (
              <div className="mt-1 pt-1 border-t border-paper-200 dark:border-ink-800 px-1">
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpen(false);
                    requestAnimationFrame(() => triggerRef.current?.focus());
                    footerAction.onClick();
                  }}
                  className="w-full px-2 py-1.5 r-control text-left text-xs font-medium text-accent-700 dark:text-emerald-300 hover:bg-accent-50 dark:hover:bg-accent-900/40 focus:bg-accent-50 dark:focus:bg-accent-900/40 flex items-center gap-2 outline-none"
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
        id={id}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeDescendant}
        onClick={() => {
          if (disabled) return;
          if (open) {
            closeMenu(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleKeyDown}
        className={`${fullWidth ? 'w-full justify-between' : 'justify-between'} flex items-center gap-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-600 disabled:opacity-60 disabled:cursor-not-allowed ${triggerClasses}`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {leadingIcon && (
            <span className="text-ink-500 dark:text-ink-400 shrink-0" aria-hidden="true">
              {leadingIcon}
            </span>
          )}
          {!leadingIcon && selected?.icon && (
            <span className="text-ink-500 dark:text-ink-400 shrink-0" aria-hidden="true">
              {selected.icon}
            </span>
          )}
          <span className="truncate">
            {selected ? selected.label : allowCustomValue && value ? value : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-ink-500 dark:text-ink-400 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {menuNode}
    </div>
  );
}
