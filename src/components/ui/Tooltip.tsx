'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';

interface Props {
  label: string;
  shortcut?: string;
  side?: 'top' | 'bottom';
  align?: 'center' | 'left' | 'right';
  children: ReactNode;
}

export function Tooltip({
  label,
  shortcut,
  side = 'bottom',
  align = 'center',
  children,
}: Props) {
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setVisible(true), 220);
  };

  const hide = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setVisible(false);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const posClass =
    side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5';
  const alignClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
      ? 'right-0'
      : 'left-1/2 -translate-x-1/2';

  return (
    <span
      className="relative inline-flex items-center"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onMouseDown={hide}
    >
      {children}
      {visible && (
        <span
          role="tooltip"
          className={`pointer-events-none absolute z-50 ${posClass} ${alignClass} whitespace-nowrap r-tag px-2 py-1 text-[11px] font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 shadow-lg flex items-center gap-1.5 animate-tooltip-in`}
        >
          <span>{label}</span>
          {shortcut && (
            <kbd className="text-[10px] font-mono opacity-75 px-1 py-0.25 r-tag bg-white/15 dark:bg-black/15">
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </span>
  );
}
