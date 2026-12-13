'use client';

import { CSSProperties, ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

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
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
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

  useLayoutEffect(() => {
    if (!visible) {
      setStyle(null);
      return;
    }
    const trigger = triggerRef.current;
    if (!trigger) return;

    const update = () => {
      const rect = trigger.getBoundingClientRect();
      const tipW = tipRef.current?.offsetWidth ?? 120;
      const tipH = tipRef.current?.offsetHeight ?? 26;
      const gap = 6;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      let left = rect.left + rect.width / 2 - tipW / 2;
      if (align === 'left') left = rect.left;
      if (align === 'right') left = rect.right - tipW;
      left = Math.max(8, Math.min(left, vw - tipW - 8));

      let useTop = side === 'top';
      if (useTop && rect.top - tipH - gap < 8) useTop = false;
      if (!useTop && rect.bottom + tipH + gap > vh - 8) useTop = true;

      const top = useTop ? rect.top - tipH - gap : rect.bottom + gap;
      setStyle({
        position: 'fixed',
        top,
        left,
        zIndex: 140,
      });
    };

    update();
    const raf = requestAnimationFrame(update);
    return () => cancelAnimationFrame(raf);
  }, [align, label, shortcut, side, visible]);

  const tipNode =
    visible && typeof document !== 'undefined'
      ? createPortal(
          <span
            ref={tipRef}
            role="tooltip"
            style={style ?? { position: 'fixed', top: -9999, left: -9999, zIndex: 140 }}
            className="pointer-events-none whitespace-nowrap r-tag px-2 py-1 text-[11px] font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 shadow-lg flex items-center gap-1.5 animate-tooltip-in"
          >
            <span>{label}</span>
            {shortcut && (
              <kbd className="text-[10px] font-mono opacity-75 px-1 py-0.25 r-tag bg-white/15 dark:bg-black/15">
                {shortcut}
              </kbd>
            )}
          </span>,
          document.body
        )
      : null;

  return (
    <span
      ref={triggerRef}
      className="relative inline-flex items-center"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onMouseDown={hide}
    >
      {children}
      {tipNode}
    </span>
  );
}
