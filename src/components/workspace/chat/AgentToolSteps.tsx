'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import { AgentToolCall, ApprovalPreview } from '@/lib/types';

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

/** Row summary: prefer the resolved target title over a raw noteId. */
function summarizeCall(call: AgentToolCall): string {
  const preview = call.approvalPreview;
  if (preview?.displayTitle || preview?.title) {
    return preview.displayTitle || preview.title;
  }
  return summarizeArgs(call.arguments);
}

function formatWhen(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return '';
  }
}

const ACTION_LABELS: Record<string, string> = {
  delete_note: 'Delete note',
  update_note: 'Update note',
  replace_note_content: 'Replace note content',
  update_calendar_event: 'Update calendar event',
  delete_calendar_event: 'Delete calendar event',
};

const RUNNING_APPROVAL_LABELS: Record<string, { button: string; status: string }> = {
  replace_note_content: {
    button: 'Replacing note…',
    status: 'Saving a version snapshot and replacing note content…',
  },
  update_note: {
    button: 'Updating note…',
    status: 'Applying changes to the note…',
  },
  append_to_note: {
    button: 'Appending…',
    status: 'Appending content to the note…',
  },
  create_note: {
    button: 'Creating note…',
    status: 'Creating the new note…',
  },
  delete_note: {
    button: 'Moving to Trash…',
    status: 'Moving note to Trash…',
  },
  create_calendar_event: {
    button: 'Creating event…',
    status: 'Creating calendar event…',
  },
  update_calendar_event: {
    button: 'Updating event…',
    status: 'Updating calendar event…',
  },
  delete_calendar_event: {
    button: 'Deleting event…',
    status: 'Deleting calendar event…',
  },
  add_flashcards: {
    button: 'Adding flashcards…',
    status: 'Saving flashcards…',
  },
};

function ApprovalPreviewPanel({ preview }: { preview: ApprovalPreview }) {
  const isNote = preview.kind === 'note';
  const isEvent = preview.kind === 'calendar_event';
  const nonEmpty = isNote && preview.isEmpty === false;
  const missing = Boolean(preview.missing);
  const actionLabel = ACTION_LABELS[preview.action] || preview.action;

  return (
    <div
      className={`r-control border p-2 space-y-1.5 ${
        missing
          ? 'border-red-300/70 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/20'
          : nonEmpty
          ? 'border-amber-300/70 dark:border-amber-900/60 bg-white dark:bg-ink-950'
          : 'border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950'
      }`}
      data-testid="approval-preview"
    >
      <div className="flex items-start gap-1.5">
        {isEvent ? (
          <Calendar className="w-3.5 h-3.5 mt-0.5 shrink-0 text-ink-500" />
        ) : (
          <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0 text-ink-500" />
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[10px] uppercase tracking-wide font-semibold text-ink-500">
            {actionLabel}
          </div>
          <div className="text-xs font-semibold text-ink-900 dark:text-paper-50 break-words">
            {preview.displayTitle || preview.title || 'Untitled'}
          </div>
          {preview.untitled && isNote && (
            <div className="mt-0.5 inline-flex items-center gap-1 px-1 py-0.5 r-tag text-[9px] font-medium bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-200">
              Untitled — title is missing
            </div>
          )}
        </div>
      </div>

      {missing ? (
        <p className="text-[10px] text-red-700 dark:text-red-300">
          {preview.blockedReason || 'This target no longer exists.'}
        </p>
      ) : (
        <>
          {isNote && (
            <div className="flex flex-wrap items-center gap-1">
              {nonEmpty ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 r-tag text-[9px] font-semibold bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 border border-amber-300/60 dark:border-amber-800">
                  <AlertTriangle className="w-2.5 h-2.5" />
                  Not empty · {preview.wordCount ?? 0} word{(preview.wordCount ?? 0) === 1 ? '' : 's'}
                </span>
              ) : (
                <span className="inline-flex items-center px-1.5 py-0.5 r-tag text-[9px] font-medium bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-200">
                  Empty note
                </span>
              )}
              {(preview.flags || []).map((flag) => (
                <span
                  key={flag}
                  className="px-1.5 py-0.5 r-tag text-[9px] bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-200"
                >
                  {flag}
                </span>
              ))}
            </div>
          )}

          {preview.preview && (
            <div className="r-tag bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 p-1.5 text-[10px] text-ink-600 dark:text-paper-200 whitespace-pre-wrap break-words max-h-24 overflow-auto">
              {preview.preview}
            </div>
          )}

          {preview.replacementPreview !== undefined && (
            <div>
              <div className="text-[9px] uppercase tracking-wide font-semibold text-ink-400 mb-0.5">
                After change{typeof preview.replacementWordCount === 'number' ? ` · ${preview.replacementWordCount} words` : ''}
              </div>
              <div className="r-tag bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 p-1.5 text-[10px] text-ink-600 dark:text-paper-200 whitespace-pre-wrap break-words max-h-24 overflow-auto">
                {preview.replacementPreview || '(empty)'}
              </div>
            </div>
          )}

          {(preview.changes?.length ?? 0) > 0 && (
            <ul className="text-[10px] text-ink-600 dark:text-paper-200 space-y-0.5 list-disc pl-4">
              {(preview.changes || []).map((change, i) => (
                <li key={i}>{change}</li>
              ))}
            </ul>
          )}

          {preview.summary && (
            <p
              className={`text-[10px] leading-snug ${
                nonEmpty && preview.action === 'delete_note'
                  ? 'text-amber-800 dark:text-amber-200 font-medium'
                  : 'text-ink-500 dark:text-paper-300'
              }`}
            >
              {preview.summary}
            </p>
          )}

          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[9px] text-ink-400">
            {preview.folder && <span>Notebook: {preview.folder}</span>}
            {preview.updatedAt && <span>Updated {formatWhen(preview.updatedAt)}</span>}
            {preview.revision && <span className="font-mono">rev {preview.revision.slice(0, 8)}</span>}
          </div>

          {preview.blockedReason && !missing && (
            <p className="text-[10px] text-amber-800 dark:text-amber-200">{preview.blockedReason}</p>
          )}
        </>
      )}
    </div>
  );
}

interface AgentToolStepsProps {
  toolCalls: AgentToolCall[];
  defaultOpen?: boolean;
  /** Decide a pending approval (called when the user clicks Approve/Reject). */
  onDecideApproval?: (
    call: AgentToolCall,
    decision: 'approve' | 'reject'
  ) => Promise<{ ok: boolean; output?: string; error?: boolean; message?: string }>;
}

export function AgentToolSteps({
  toolCalls,
  defaultOpen = true,
  onDecideApproval,
}: AgentToolStepsProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [deciding, setDeciding] = useState<Record<string, 'approve' | 'reject' | undefined>>({});
  const [decisionError, setDecisionError] = useState<Record<string, string>>({});

  if (toolCalls.length === 0) return null;

  const applyingCount = toolCalls.filter(
    (call) => call.status === 'pending_approval' && Boolean(deciding[call.id])
  ).length;
  const runningCount =
    toolCalls.filter((call) => call.status === 'running').length + applyingCount;
  const pendingCount = toolCalls.filter(
    (call) => call.status === 'pending_approval' && !deciding[call.id]
  ).length;

  const handleDecision = async (call: AgentToolCall, decision: 'approve' | 'reject') => {
    if (!onDecideApproval || deciding[call.id]) return;
    setDeciding((prev) => ({ ...prev, [call.id]: decision }));
    setDecisionError((prev) => {
      if (!(call.id in prev)) return prev;
      const next = { ...prev };
      delete next[call.id];
      return next;
    });
    try {
      const res = await onDecideApproval(call, decision);
      if (!res.ok) {
        setDecisionError((prev) => ({
          ...prev,
          [call.id]: res.message || 'Could not apply the decision.',
        }));
      }
    } finally {
      setDeciding((prev) => {
        const next = { ...prev };
        delete next[call.id];
        return next;
      });
    }
  };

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
        {pendingCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300">
            <ShieldAlert className="w-2.5 h-2.5" />
            <span>{pendingCount} awaiting approval</span>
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
            const isPendingApproval = status === 'pending_approval';
            const isWrite = WRITE_TOOL_NAMES.has(call.name);
            const duration = formatDuration(call.durationMs);
            const argsPreview = summarizeCall(call);
            const approvalPreview = call.approvalPreview ?? null;
            const activeDecision = deciding[call.id];
            const busy = Boolean(activeDecision);
            const isApproving = activeDecision === 'approve';
            const isRejecting = activeDecision === 'reject';
            const runningCopy = RUNNING_APPROVAL_LABELS[call.name] ?? {
              button: 'Applying…',
              status: 'Applying change…',
            };
            const errText = decisionError[call.id] || call.approvalNotice || '';

            return (
              <div
                key={call.id}
                className={
                  isError
                    ? 'bg-red-50/60 dark:bg-red-950/20'
                    : isPendingApproval && isApproving
                    ? 'bg-accent-50/70 dark:bg-accent-950/25'
                    : isPendingApproval
                    ? 'bg-amber-50/70 dark:bg-amber-950/20'
                    : ''
                }
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((prev) => ({ ...prev, [call.id]: !prev[call.id] }))
                  }
                  aria-expanded={isExpanded}
                  className="w-full flex items-center gap-1.5 px-2 py-1.5 text-left hover:bg-paper-100/70 dark:hover:bg-ink-800/50"
                >
                  <span className="shrink-0">
                    {status === 'running' || (isPendingApproval && busy) ? (
                      <Loader2 className="w-3 h-3 animate-spin text-accent-600 dark:text-emerald-400" />
                    ) : isError ? (
                      <X className="w-3 h-3 text-red-600 dark:text-red-400" />
                    ) : isPendingApproval ? (
                      <ShieldAlert className="w-3 h-3 text-amber-600 dark:text-amber-400" />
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
                  {isPendingApproval && (
                    busy ? (
                      <span className="shrink-0 px-1 py-0.5 r-tag text-[9px] font-mono uppercase bg-accent-100 dark:bg-accent-900/60 text-accent-800 dark:text-emerald-200 border border-accent-600/30 dark:border-emerald-700">
                        {isApproving ? 'applying…' : 'rejecting…'}
                      </span>
                    ) : (
                      <span className="shrink-0 px-1 py-0.5 r-tag text-[9px] font-mono uppercase bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-100 border border-amber-400/60 dark:border-amber-700">
                        needs approval
                      </span>
                    )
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

                {isPendingApproval && (
                  <div className="px-2 pb-2 space-y-1.5">
                    {approvalPreview ? (
                      <ApprovalPreviewPanel preview={approvalPreview} />
                    ) : !busy ? (
                      <p className="text-[10px] text-amber-800 dark:text-amber-200">
                        This write was not executed. Review the arguments and approve or reject it.
                      </p>
                    ) : null}
                    {busy ? (
                      <div
                        role="status"
                        aria-live="polite"
                        className="flex items-center gap-1.5 text-[10px] font-medium text-accent-700 dark:text-emerald-300"
                      >
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
                        <span>{isApproving ? runningCopy.status : 'Rejecting action…'}</span>
                      </div>
                    ) : (
                      approvalPreview && (
                        <p className="text-[10px] text-amber-800 dark:text-amber-200">
                          This write has not been executed yet. Check the note above before approving.
                        </p>
                      )
                    )}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy || !onDecideApproval}
                        aria-busy={isApproving}
                        onClick={() => void handleDecision(call, 'approve')}
                        className={`h-6 px-2.5 r-control text-[10px] font-medium bg-emerald-600 text-white hover:bg-emerald-700 inline-flex items-center gap-1 ${
                          isApproving ? 'disabled:opacity-90 cursor-wait' : 'disabled:opacity-50'
                        }`}
                      >
                        {isApproving ? (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Check className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{isApproving ? runningCopy.button : 'Approve'}</span>
                      </button>
                      {!isApproving && (
                        <button
                          type="button"
                          disabled={busy || !onDecideApproval}
                          aria-busy={isRejecting}
                          onClick={() => void handleDecision(call, 'reject')}
                          className={`h-6 px-2.5 r-control text-[10px] font-medium border border-paper-300 dark:border-ink-700 text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 ${
                            isRejecting ? 'disabled:opacity-90 cursor-wait' : 'disabled:opacity-50'
                          }`}
                        >
                          {isRejecting ? (
                            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <X className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>{isRejecting ? 'Rejecting…' : 'Reject'}</span>
                        </button>
                      )}
                    </div>
                    {errText && (
                      <p
                        className={
                          call.approvalNotice && !decisionError[call.id]
                            ? 'text-[10px] text-amber-800 dark:text-amber-200 font-medium'
                            : 'text-[10px] text-red-600 dark:text-red-400'
                        }
                        data-testid="approval-notice"
                      >
                        {errText}
                      </p>
                    )}
                  </div>
                )}

                {(isExpanded || isPendingApproval) && (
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
