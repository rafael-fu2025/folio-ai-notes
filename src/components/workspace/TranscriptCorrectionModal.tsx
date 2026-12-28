'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Loader2, Sparkles, SpellCheck, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { TranscriptCorrection, TranscriptSegment } from '@/lib/types';

interface TranscriptCorrectionModalProps {
  open: boolean;
  noteId: string | null;
  /** Model chosen in the AI chat; correction uses it when set. */
  model?: string;
  /** Current transcript rows, used to show the speaker/time beside each suggestion. */
  transcript: TranscriptSegment[];
  onClose: () => void;
  /** Called after the user approves and the server applied the selected corrections. */
  onApplied: (updatedCount: number, skippedCount: number) => void;
  onToast: (msg: string) => void;
}

/** Word tokens for a lightweight changed-word highlight. */
function tokenizeDiff(text: string): string[] {
  return text.match(/\s+|[^\s]+/g) || [];
}

/**
 * Mark which tokens in the corrected text differ from the original.
 * Returns boolean flags (true = changed token) aligned with `corrected` tokens.
 * Bounded to keep very long segments cheap; falls back to marking all changed.
 */
function changedTokenFlags(original: string, corrected: string): boolean[] {
  const a = tokenizeDiff(original);
  const b = tokenizeDiff(corrected);
  const flags = new Array<boolean>(b.length).fill(false);
  if (a.length * b.length > 250_000) {
    // Too large for an LCS table: mark every non-whitespace corrected token.
    for (let i = 0; i < b.length; i++) flags[i] = !/^\s+$/.test(b[i]);
    return flags;
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  // Walk the LCS; tokens in b not part of the common subsequence are changes.
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      flags[j] = !/^\s+$/.test(b[j]);
      j++;
    }
  }
  while (j < m) {
    flags[j] = !/^\s+$/.test(b[j]);
    j++;
  }
  return flags;
}

function CorrectedPreview({ original, corrected }: { original: string; corrected: string }) {
  const tokens = useMemo(() => tokenizeDiff(corrected), [corrected]);
  const flags = useMemo(() => changedTokenFlags(original, corrected), [original, corrected]);
  return (
    <p className="text-[11px] leading-relaxed text-ink-800 dark:text-paper-100 whitespace-pre-wrap break-words">
      {tokens.map((tok, idx) =>
        flags[idx] && !/^\s+$/.test(tok) ? (
          <mark
            key={idx}
            className="px-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-900 dark:text-emerald-200"
          >
            {tok}
          </mark>
        ) : (
          <span key={idx}>{tok}</span>
        )
      )}
    </p>
  );
}

/**
 * Review dialog for AI-suggested transcript corrections.
 *
 * Suggestions are fetched when the dialog opens and are NEVER written to the
 * note automatically. The user can toggle each row, edit the corrected text,
 * and only approved rows are applied on click.
 */
export function TranscriptCorrectionModal({
  open,
  noteId,
  model,
  transcript,
  onClose,
  onApplied,
  onToast,
}: TranscriptCorrectionModalProps) {
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [corrections, setCorrections] = useState<TranscriptCorrection[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [loaded, setLoaded] = useState(false);
  const [truncatedSegments, setTruncatedSegments] = useState(false);
  const requestSeqRef = useRef(0);

  const fetchSuggestions = useCallback(async () => {
    if (!noteId) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    setCorrections([]);
    setDrafts({});
    setSelected({});
    setLoaded(false);
    setTruncatedSegments(false);
    try {
      const res = await fetch('/api/ai/transcript-correct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId, ...(model ? { model } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        corrections?: TranscriptCorrection[];
        truncatedSegments?: boolean;
        error?: string;
      };
      if (seq !== requestSeqRef.current) return;
      if (!res.ok) {
        setError(data.error || 'Could not check the transcript for corrections.');
        setLoaded(true);
        return;
      }
      const list = (Array.isArray(data.corrections) ? data.corrections : []).filter(
        (c) => c && typeof c.segmentId === 'string' && typeof c.corrected === 'string'
      );
      setCorrections(list);
      const nextDrafts: Record<string, string> = {};
      const nextSelected: Record<string, boolean> = {};
      for (const c of list) {
        nextDrafts[c.segmentId as string] = c.corrected;
        nextSelected[c.segmentId as string] = true;
      }
      setDrafts(nextDrafts);
      setSelected(nextSelected);
      setTruncatedSegments(Boolean(data.truncatedSegments));
      setLoaded(true);
    } catch {
      if (seq !== requestSeqRef.current) return;
      setError('Network error while checking the transcript.');
      setLoaded(true);
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [noteId, model]);

  useEffect(() => {
    if (open && noteId) {
      void fetchSuggestions();
    }
    if (!open) {
      requestSeqRef.current += 1;
      setLoading(false);
      setApplying(false);
      setError(null);
      setLoaded(false);
    }
  }, [open, noteId, fetchSuggestions]);

  const segmentById = useMemo(() => {
    const map = new Map<string, TranscriptSegment>();
    for (const seg of transcript || []) {
      if (seg.id) map.set(seg.id, seg);
    }
    return map;
  }, [transcript]);

  const selectedRows = useMemo(
    () =>
      corrections.filter(
        (c) => c.segmentId && selected[c.segmentId] && (drafts[c.segmentId] ?? c.corrected).trim()
      ),
    [corrections, selected, drafts]
  );

  const allSelected = corrections.length > 0 && selectedRows.length === corrections.length;
  const selectedCount = selectedRows.length;

  const toggleAll = () => {
    const next: Record<string, boolean> = {};
    for (const c of corrections) {
      if (c.segmentId) next[c.segmentId] = !allSelected;
    }
    setSelected(next);
  };

  const handleApply = async () => {
    if (!noteId || applying || selectedRows.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const payload = selectedRows.map((c) => ({
        segmentId: c.segmentId as string,
        original: c.original,
        corrected: (drafts[c.segmentId as string] ?? c.corrected).trim(),
      }));
      const res = await fetch(`/api/notes/${noteId}/transcript`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ corrections: payload }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        updatedCount?: number;
        skipped?: Array<{ segmentId: string; reason: string }>;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || 'Could not apply the corrections.');
        return;
      }
      const updatedCount = Number(data.updatedCount ?? 0);
      const skipped = Array.isArray(data.skipped) ? data.skipped : [];
      if (updatedCount > 0) {
        onToast(
          `Applied ${updatedCount} transcript correction${updatedCount === 1 ? '' : 's'}${
            skipped.length > 0 ? ` · ${skipped.length} skipped` : ''
          }.`
        );
      } else if (skipped.length > 0) {
        onToast('No corrections applied — the transcript changed since review.');
      }
      onApplied(updatedCount, skipped.length);
      onClose();
    } catch {
      setError('Network error while applying the corrections.');
    } finally {
      setApplying(false);
    }
  };

  const busy = loading || applying;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!applying) onClose();
      }}
      title={
        <span className="inline-flex items-center gap-2">
          <SpellCheck className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
          Review Transcript Corrections
        </span>
      }
      className="max-w-3xl"
      busy={applying || loading}
    >
      <div className="p-4 space-y-3 text-xs">
        <p className="text-[11px] text-ink-500 dark:text-ink-400">
          The assistant reviewed the whole note and transcript for mis-transcribed words. Nothing is
          changed until you approve it — untick any suggestion you want to keep as-is, or edit the
          corrected text before applying.
        </p>

        {loading && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 p-4 r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950 text-ink-500 dark:text-ink-400"
          >
            <Loader2 className="w-4 h-4 animate-spin text-accent-600 dark:text-emerald-400" aria-hidden="true" />
            <span>Checking the transcript against the note context…</span>
          </div>
        )}

        {!loading && error && (
          <div
            role="alert"
            className="p-3 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 flex items-start justify-between gap-3"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void fetchSuggestions()}
              className="shrink-0 underline hover:no-underline"
            >
              Try again
            </button>
          </div>
        )}

        {!loading && !error && loaded && corrections.length === 0 && (
          <div className="flex flex-col items-center gap-2 p-6 r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950 text-center text-ink-500 dark:text-ink-400">
            <Check className="w-5 h-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <p className="font-medium text-ink-700 dark:text-paper-200">No transcription errors found.</p>
            <p className="text-[11px]">The assistant did not find any words it was confident needed correcting.</p>
          </div>
        )}

        {!loading && corrections.length > 0 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  disabled={applying}
                  className="accent-[#2F5D50]"
                />
                <span>
                  Select all ({corrections.length} suggestion{corrections.length === 1 ? '' : 's'})
                </span>
              </label>
              {truncatedSegments && (
                <span className="text-[10px] text-amber-700 dark:text-amber-300">
                  Long transcript: only the first 300 segments were checked.
                </span>
              )}
            </div>

            <ul className="space-y-2">
              {corrections.map((c) => {
                const id = c.segmentId as string;
                const seg = segmentById.get(id);
                const isChecked = Boolean(selected[id]);
                const draft = drafts[id] ?? c.corrected;
                const changed = draft.trim() !== c.corrected;
                return (
                  <li
                    key={id}
                    className={`r-control border p-2.5 space-y-2 ${
                      isChecked
                        ? 'border-accent-600/30 bg-white dark:bg-ink-950'
                        : 'border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-900/40 opacity-70'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <label className="inline-flex items-start gap-2 cursor-pointer select-none min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) =>
                            setSelected((prev) => ({ ...prev, [id]: e.target.checked }))
                          }
                          disabled={applying}
                          aria-label={`Approve correction for ${seg?.speaker || 'segment'} at ${seg?.time || ''}`}
                          className="mt-0.5 accent-[#2F5D50] shrink-0"
                        />
                        <span className="min-w-0">
                          <span className="font-semibold text-ink-800 dark:text-paper-100">
                            {seg?.speaker || 'Speaker'}
                          </span>
                          {seg?.time && (
                            <span className="ml-1.5 font-mono text-[10px] text-ink-400">{seg.time}</span>
                          )}
                        </span>
                      </label>
                      {c.reason && (
                        <span className="text-[10px] text-ink-500 dark:text-ink-400 text-right max-w-[55%]">
                          {c.reason}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <div className="p-2 r-tag border border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/20">
                        <div className="text-[9px] font-semibold uppercase tracking-wider text-red-700 dark:text-red-300 mb-1">
                          Original
                        </div>
                        <p className="text-[11px] leading-relaxed text-ink-600 dark:text-paper-300 line-through decoration-red-400/60 whitespace-pre-wrap break-words">
                          {c.original}
                        </p>
                      </div>
                      <div className="p-2 r-tag border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20">
                        <label
                          htmlFor={`correction-${id}`}
                          className="block text-[9px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1"
                        >
                          Corrected {changed && <span className="normal-case font-normal">(edited)</span>}
                        </label>
                        <CorrectedPreview original={c.original} corrected={draft} />
                        <textarea
                          id={`correction-${id}`}
                          value={draft}
                          onChange={(e) => setDrafts((prev) => ({ ...prev, [id]: e.target.value }))}
                          disabled={applying}
                          rows={2}
                          aria-label="Edit corrected text"
                          className="mt-1.5 w-full p-1.5 r-tag text-[11px] bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-paper-200 dark:border-ink-800">
          <span className="text-[11px] text-ink-500 dark:text-ink-400 inline-flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
            {selectedCount > 0
              ? `${selectedCount} of ${corrections.length} will replace the original text`
              : 'No corrections selected'}
          </span>
          <div className="flex items-center gap-1.5 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={applying}
              className="h-8 px-3 r-control text-[11px] border border-paper-300 dark:border-ink-700 disabled:opacity-50"
            >
              <span className="inline-flex items-center gap-1">
                <X className="w-3 h-3" aria-hidden="true" />
                Close
              </span>
            </button>
            {!loading && !error && corrections.length > 0 && (
              <button
                type="button"
                onClick={() => void handleApply()}
                disabled={applying || selectedCount === 0}
                aria-busy={applying}
                className="h-8 px-3.5 r-control text-[11px] bg-accent-600 text-white font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {applying ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>
                  {applying
                    ? 'Applying…'
                    : `Approve & Apply ${selectedCount > 0 ? selectedCount : ''}`.trim()}
                </span>
              </button>
            )}
            {!loading && error && (
              <button
                type="button"
                onClick={() => void fetchSuggestions()}
                className="h-8 px-3.5 r-control text-[11px] bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium"
              >
                Retry
              </button>
            )}
          </div>
        </div>
        <p className="sr-only" role="status" aria-live="polite">
          {busy ? (applying ? 'Applying transcript corrections' : 'Checking transcript') : ''}
        </p>
      </div>
    </Modal>
  );
}
