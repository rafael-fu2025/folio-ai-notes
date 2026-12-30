'use client';

import {
  CSSProperties,
  ReactNode,
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

interface Props {
  label: string;
  shortcut?: string;
  side?: 'top' | 'bottom';
  align?: 'center' | 'left' | 'right';
  /** Optional layout classes for the trigger wrapper. */
  className?: string;
  children: ReactNode;
}

export function Tooltip({
  label,
  shortcut,
  side = 'bottom',
  align = 'center',
  className = '',
  children,
}: Props) {
  const [visible, setVisible] = useState(false);
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTouchAtRef = useRef(0);
  const tooltipId = useId();

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const show = useCallback(() => {
    // Touch devices: tapping an icon focuses it, which would otherwise pop the
    // tooltip after the tap. Skip tooltips on touch-only pointers and right
    // after a touch so hybrid devices still show them on mouse hover/focus.
    if (typeof window !== 'undefined') {
      if (window.matchMedia?.('(hover: none)').matches) return;
      if (Date.now() - lastTouchAtRef.current < 800) return;
    }
    clearTimer();
    timerRef.current = setTimeout(() => setVisible(true), 220);
  }, [clearTimer]);

  const hide = useCallback(() => {
    clearTimer();
    setVisible(false);
  }, [clearTimer]);

  useEffect(() => {
    return () => clearTimer();
  }, [clearTimer]);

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

    const onScrollOrResize = () => hide();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', onScrollOrResize);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('keydown', onKey);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('keydown', onKey);
    };
  }, [align, hide, label, shortcut, side, visible]);

  // Give keyboard/screen-reader users the tooltip text via aria-describedby
  // without overriding anything the child already defines.
  let child = children;
  if (isValidElement(children)) {
    const currentProps = children.props as { 'aria-describedby'?: string };
    const existing = currentProps['aria-describedby'];
    const describedBy = existing && existing !== tooltipId ? `${existing} ${tooltipId}` : tooltipId;
    child = cloneElement(children, {
      'aria-describedby': describedBy,
    } as Partial<unknown>);
  }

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
      className={`relative ${className || 'inline-flex items-center'}`}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocusCapture={show}
      onBlurCapture={hide}
      onMouseDown={hide}
      onTouchStart={() => {
        lastTouchAtRef.current = Date.now();
        hide();
      }}
    >
      {child}
      <span id={tooltipId} className="sr-only">
        {shortcut ? `${label} (${shortcut})` : label}
      </span>
      {tipNode}
    </span>
  );
}
