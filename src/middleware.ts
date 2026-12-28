import { NextRequest, NextResponse } from 'next/server';
import { isWorkspaceViewPath } from './lib/workspaceRoutes';

const SESSION_COOKIE = 'folio_session';

function isLoopbackHost(hostHeader: string | null | undefined): boolean {
  if (!hostHeader) return false;
  let host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end >= 0 ? host.slice(1, end) : host;
  } else {
    host = host.split(':')[0];
  }
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0:0:0:0:0:0:0:1';
}

function isLoopbackAddress(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === '::ffff:127.0.0.1' ||
    clean === '0:0:0:0:0:0:0:1' ||
    clean === 'localhost'
  );
}

function isLocalModeRequest(req: NextRequest): boolean {
  if (process.env.FOLIO_LOCAL_MODE !== 'true') return false;
  if (req.headers.get('forwarded')) return false;
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0 || !parts.every(isLoopbackAddress)) return false;
  }
  const xfh = req.headers.get('x-forwarded-host');
  if (xfh) {
    const first = xfh.split(',')[0]?.trim();
    if (!isLoopbackHost(first)) return false;
  }
  const xri = req.headers.get('x-real-ip');
  if (xri && !isLoopbackAddress(xri)) return false;
  return isLoopbackHost(req.headers.get('host'));
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    const hasSession = Boolean(req.cookies.get(SESSION_COOKIE)?.value);
    if (!hasSession && !isLocalModeRequest(req)) {
      const url = req.nextUrl.clone();
      url.pathname = '/';
      url.searchParams.set('auth', 'required');
      return NextResponse.redirect(url);
    }
  }

  // Workspace screens have clean slugs (/study, /calendar, /notebook/Name…).
  // Rewrite them to the single-page workspace shell so reloads/deep links work.
  let res: NextResponse;
  if (isWorkspaceViewPath(pathname)) {
    const url = req.nextUrl.clone();
    url.pathname = '/';
    res = NextResponse.rewrite(url);
  } else {
    res = NextResponse.next();
  }
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('X-Frame-Options', 'DENY');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return res;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
