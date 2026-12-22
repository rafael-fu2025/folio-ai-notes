'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface ThinkingBlockProps {
  thinking: string;
}

export function ThinkingBlock({ thinking }: ThinkingBlockProps) {
  const [open, setOpen] = useState(false);
  const trimmed = thinking.trim();
  if (!trimmed) return null;

  return (
    <div className="mb-2 text-[11px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-ink-500 hover:text-ink-900 dark:hover:text-paper-100"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        <span className="font-medium">Thinking</span>
        <span className="text-[10px] text-ink-400 font-mono">{trimmed.length} chars</span>
      </button>
      {open && (
        <pre className="mt-1 max-h-40 overflow-auto r-tag bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 p-2 font-mono text-[10px] leading-relaxed text-ink-500 whitespace-pre-wrap break-words">
          {trimmed}
        </pre>
      )}
    </div>
  );
}
