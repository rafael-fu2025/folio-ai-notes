/**
 * URL of the same-origin favicon proxy for a page URL. Client-safe (no server
 * imports): the browser loads `/api/favicon?url=…`, which fetches and caches
 * the site's real favicon server-side.
 */
export function faviconProxyUrl(pageUrl: string): string {
  return `/api/favicon?url=${encodeURIComponent(pageUrl)}`;
}
