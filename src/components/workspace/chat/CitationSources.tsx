'use client';

import { useState } from 'react';
import { Globe } from 'lucide-react';
import type { AiCitation } from '@/lib/types';
import { faviconProxyUrl } from '@/lib/faviconUrl';
import { Tooltip } from '@/components/ui/Tooltip';

/**
 * The site's real favicon (served through the same-origin proxy, which caches
 * it server-side). Falls back to a globe when the site has no favicon or the
 * image fails to load.
 */
export function SiteFavicon({ url, className = '' }: { url: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <Globe className={className} aria-hidden="true" />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- tiny third-party icon via our own proxy
    <img
      src={faviconProxyUrl(url)}
      alt=""
      className={className}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

interface CitationSourcesProps {
  citations: AiCitation[];
  onSelect: (citation: AiCitation) => void;
}

/**
 * Sources under an assistant answer. Web sources are shown as an overlapping
 * group of site favicons — compact by default, and each one expands to its
 * full "[n] Title" label on hover or keyboard focus. Note sources keep the
 * plain labelled chips.
 */
export function CitationSources({ citations, onSelect }: CitationSourcesProps) {
  const web = citations.filter((c) => Boolean(c.url));
  const notes = citations.filter((c) => !c.url);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
      {web.length > 0 && (
        <div className="flex items-center" role="group" aria-label="Web sources">
          {web.map((c, idx) => (
            <button
              key={c.num}
              type="button"
              onClick={() => onSelect(c)}
              aria-label={`[${c.num}] ${c.title}`}
              className={`group/fav relative flex items-center h-6 rounded-full border border-accent-600/30 bg-accent-50 dark:bg-accent-900/60 text-accent-700 dark:text-emerald-300 hover:z-10 hover:bg-accent-100 dark:hover:bg-accent-900 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 ${
                idx > 0 ? '-ml-2' : ''
              }`}
            >
              <span className="w-6 h-6 rounded-full bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-700 flex items-center justify-center overflow-hidden shrink-0">
                <SiteFavicon url={c.url as string} className="w-3.5 h-3.5 object-contain" />
              </span>
              <span className="max-w-0 opacity-0 overflow-hidden whitespace-nowrap text-[10px] font-mono leading-none transition-all duration-150 group-hover/fav:max-w-[170px] group-hover/fav:opacity-100 group-hover/fav:pl-1 group-hover/fav:pr-2 group-focus-visible/fav:max-w-[170px] group-focus-visible/fav:opacity-100 group-focus-visible/fav:pl-1 group-focus-visible/fav:pr-2">
                <span className="truncate inline-block max-w-[160px] align-bottom">
                  [{c.num}] {c.title}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      {notes.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {notes.map((c) => (
            <Tooltip key={c.num} label={c.title} side="top">
              <button
                type="button"
                onClick={() => onSelect(c)}
                className="r-tag inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 max-w-[180px] truncate"
              >
                <span className="truncate">
                  [{c.num}] {c.title}
                </span>
              </button>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}
