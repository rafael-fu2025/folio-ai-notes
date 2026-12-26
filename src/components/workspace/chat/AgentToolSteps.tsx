'use client';

import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Clock, Loader2, X } from 'lucide-react';
import { AgentToolCall } from '@/lib/types';

const WRITE_TOOL_NAMES = new Set([
  'create_note',
  'append_to_note',
  'replace_note_content',
  'update_note',
  'delete_note',
  'create_calendar_event',
  'update_calendar_event',
  'delete_calendar_event',
  'add_flashcards',
]);

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function summarizeArgs(args: Record<string, unknown> | undefined): string {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0) return '';
  const [key, value] = entries[0];
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  const preview = raw.length > 30 ? `${raw.slice(0, 30)}…` : raw;
  const text = `${key}=${preview}`;
  return entries.length > 1 ? `${text} +${entries.length - 1}` : text;
}

interface AgentToolStepsProps {
  toolCalls: AgentToolCall[];
  defaultOpen?: boolean;
}

export function AgentToolSteps({ toolCalls, defaultOpen = true }: AgentToolStepsProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (toolCalls.length === 0) return null;

  const runningCount = toolCalls.filter((call) => call.status === 'running').length;

  return (
    <div className="mb-2 r-control border border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-900/60 text-[11px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-1.5 px-2 py-1.5 text-left text-ink-500 hover:text-ink-900 dark:hover:text-paper-100"
      >
        {open ? (
          <ChevronDown className="w-3 h-3 shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 shrink-0" />
        )}
        <span className="font-medium">
          {toolCalls.length} tool call{toolCalls.length === 1 ? '' : 's'}
        </span>
        {runningCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[10px] text-accent-600 dark:text-emerald-400">
            <Loader2 className="w-2.5 h-2.5 animate-spin" />
            <span>{runningCount} running</span>
          </span>
        )}
      </button>

      {open && (
        <div className="border-t border-paper-200 dark:border-ink-800 divide-y divide-paper-200/70 dark:divide-ink-800/70">
          {toolCalls.map((call) => {
            const isExpanded = Boolean(expanded[call.id]);
            const rawStatus = call.status as string | undefined;
            const status =
              rawStatus ?? (call.error ? 'error' : call.output !== undefined ? 'complete' : 'running');
            const isError = status === 'error' || Boolean(call.error);
            const isWrite = WRITE_TOOL_NAMES.has(call.name);
            const duration = formatDuration(call.durationMs);
            const argsPreview = summarizeArgs(call.arguments);

            return (
              <div key={call.id} className={isError ? 'bg-red-50/60 dark:bg-red-950/20' : ''}>
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((prev) => ({ ...prev, [call.id]: !prev[call.id] }))
                  }
                  aria-expanded={isExpanded}
                  className="w-full flex items-center gap-1.5 px-2 py-1.5 text-left hover:bg-paper-100/70 dark:hover:bg-ink-800/50"
                >
                  <span className="shrink-0">
                    {status === 'running' ? (
                      <Loader2 className="w-3 h-3 animate-spin text-accent-600 dark:text-emerald-400" />
                    ) : isError ? (
                      <X className="w-3 h-3 text-red-600 dark:text-red-400" />
                    ) : status === 'pending' ? (
                      <Clock className="w-3 h-3 text-ink-400" />
                    ) : (
                      <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    )}
                  </span>
                  <span className="shrink-0 max-w-[45%] truncate font-mono text-[10px] text-ink-800 dark:text-paper-100">
                    {call.name}
                  </span>
                  {isWrite && (
                    <span className="shrink-0 px-1 py-0.5 r-tag text-[9px] font-mono uppercase bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 border border-amber-300/60 dark:border-amber-800">
                      write
                    </span>
                  )}
                  {argsPreview && (
                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-400">
                      {argsPreview}
                    </span>
                  )}
                  {duration && (
                    <span className="shrink-0 ml-auto font-mono text-[10px] text-ink-400 tabular-nums">
                      {duration}
                    </span>
                  )}
                  {isExpanded ? (
                    <ChevronDown className="w-3 h-3 shrink-0 text-ink-400" />
                  ) : (
                    <ChevronRight className="w-3 h-3 shrink-0 text-ink-400" />
                  )}
                </button>

                {isExpanded && (
                  <div className="px-2 pb-2 space-y-1.5 text-[10px]">
                    <div>
                      <div className="text-ink-400 font-medium mb-0.5">Input</div>
                      <pre className="max-h-40 overflow-auto r-tag bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-1.5 font-mono text-ink-600 dark:text-paper-200 whitespace-pre-wrap break-words">
                        {JSON.stringify(call.arguments ?? {}, null, 2)}
                      </pre>
                    </div>
                    {call.output !== undefined && (
                      <div>
                        <div className="text-ink-400 font-medium mb-0.5">Output</div>
                        <pre
                          className={`max-h-40 overflow-auto r-tag border p-1.5 font-mono whitespace-pre-wrap break-words ${
                            isError
                              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
                              : 'bg-white dark:bg-ink-950 border-paper-200 dark:border-ink-800 text-ink-600 dark:text-paper-200'
                          }`}
                        >
                          {call.output}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
