'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Lightweight first-party visit beacon mounted in RootLayout.
 * Sends a single non-blocking POST per navigation so admins can view
 * unique visitors, IP addresses, and Vercel geolocation in /admin/traffic.
 */
export function VisitTracker() {
  const pathname = usePathname();
  const lastSentRef = useRef<{ path: string; at: number } | null>(null);

  useEffect(() => {
    if (!pathname) return;
    // Skip internal admin routes so admin activity does not inflate site visits
    if (pathname.startsWith('/admin')) return;

    const now = Date.now();
    const prev = lastSentRef.current;
    if (prev && prev.path === pathname && now - prev.at < 15_000) {
      return;
    }
    lastSentRef.current = { path: pathname, at: now };

    const payload = JSON.stringify({
      path: pathname,
      referrer: typeof document !== 'undefined' ? document.referrer || '' : '',
    });

    void fetch('/api/analytics/visit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => {
      // Analytics must never interrupt normal app usage
    });
  }, [pathname]);

  return null;
}
