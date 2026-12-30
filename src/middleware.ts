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
  if (process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV)) return false;
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.FOLIO_ALLOW_LOCAL_MODE_IN_PROD !== 'true'
  ) {
    return false;
  }
  if (req.headers.get('forwarded')) return false;
  if (
    req.headers.get('x-vercel-forwarded-for') ||
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('true-client-ip')
  ) {
    return false;
  }
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length !== 1 || !isLoopbackAddress(parts[0])) return false;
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

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function buildContentSecurityPolicy(nonce: string): string {
  const isProd = process.env.NODE_ENV === 'production';
  const scriptSrc = isProd
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com`
    : `script-src 'self' 'nonce-${nonce}' 'unsafe-eval' https://challenges.cloudflare.com`;
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https:",
    "media-src 'self' blob: data:",
    "connect-src 'self' https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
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

  const isBinaryAttachment =
    pathname.startsWith('/api/attachments/') ||
    pathname.startsWith('/api/chat/attachments/') ||
    pathname.startsWith('/api/share/');

  const nonce = isBinaryAttachment ? '' : generateCspNonce();
  const csp = isBinaryAttachment ? '' : buildContentSecurityPolicy(nonce);

  const requestHeaders = new Headers(req.headers);
  if (nonce) {
    requestHeaders.set('x-nonce', nonce);
    requestHeaders.set('Content-Security-Policy', csp);
  }

  // Workspace screens have clean slugs (/study, /calendar, /notebook/Name…).
  // Rewrite them to the single-page workspace shell so reloads/deep links work.
  let res: NextResponse;
  if (isWorkspaceViewPath(pathname)) {
    const url = req.nextUrl.clone();
    url.pathname = '/';
    res = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  } else {
    res = NextResponse.next({ request: { headers: requestHeaders } });
  }
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('X-Frame-Options', 'DENY');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=()');
  if (csp) {
    res.headers.set('Content-Security-Policy', csp);
  }
  if (
    process.env.NODE_ENV === 'production' &&
    (req.nextUrl.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https')
  ) {
    res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return res;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|icon\\.png|logo-light\\.png|logo-dark\\.png|robots\\.txt|sitemap\\.xml).*)',
  ],
};
