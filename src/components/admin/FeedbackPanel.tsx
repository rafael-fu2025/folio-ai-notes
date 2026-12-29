'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Bug,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Lightbulb,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

type FeedbackKind = 'feature' | 'feedback' | 'bug';
type FeedbackStatus = 'new' | 'planned' | 'in_progress' | 'done' | 'dismissed';

interface FeedbackItem {
  id: string;
  kind: FeedbackKind;
  title: string;
  message: string;
  senderName: string;
  senderEmail: string;
  isSignedInUser: boolean;
  status: FeedbackStatus;
  adminNote: string;
  createdAt: number;
  updatedAt: number;
}

interface FeedbackPayload {
  stats: {
    total: number;
    newCount: number;
    featureCount: number;
    feedbackCount: number;
    bugCount: number;
    doneCount: number;
  };
  items: FeedbackItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface FeedbackPanelProps {
  onToast: (msg: string, ok?: boolean) => void;
}

const STATUS_OPTIONS: Array<{ value: FeedbackStatus; label: string }> = [
  { value: 'new', label: 'New' },
  { value: 'planned', label: 'Planned' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Done' },
  { value: 'dismissed', label: 'Dismissed' },
];

const KIND_BADGE: Record<FeedbackKind, { label: string; cls: string }> = {
  feature: {
    label: 'Feature Request',
    cls: 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/25',
  },
  feedback: {
    label: 'Feedback',
    cls: 'bg-paper-100 dark:bg-ink-800 text-ink-700 dark:text-paper-200 border-paper-300 dark:border-ink-700',
  },
  bug: {
    label: 'Bug Report',
    cls: 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-300/60 dark:border-red-900',
  },
};

function formatDate(ms: number): string {
  try {
    return new Date(ms).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function FeedbackPanel({ onToast }: FeedbackPanelProps) {
  const [kindFilter, setKindFilter] = useState<'all' | FeedbackKind>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackStatus>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [data, setData] = useState<FeedbackPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [pendingDelete, setPendingDelete] = useState<FeedbackItem | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 260);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadFeedback = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        kind: kindFilter,
        status: statusFilter,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (searchQuery) qs.set('q', searchQuery);

      const res = await fetch(`/api/admin/feedback?${qs.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json().catch(() => null)) as
        | (FeedbackPayload & { error?: string })
        | null;
      if (!res.ok || !json) {
        setError(json?.error || 'Could not load feedback submissions.');
        return;
      }
      setData(json);
    } catch {
      setError('Network error while loading feedback submissions.');
    } finally {
      setLoading(false);
    }
  }, [kindFilter, statusFilter, page, pageSize, searchQuery]);

  useEffect(() => {
    void loadFeedback();
  }, [loadFeedback]);

  const handleUpdate = async (
    id: string,
    patch: { status?: FeedbackStatus; adminNote?: string }
  ) => {
    setBusyId(id);
    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(patch),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) {
        onToast(json?.error || 'Could not update feedback entry.', false);
        return;
      }
      onToast(patch.status ? `Status updated to ${patch.status.replace('_', ' ')}` : 'Admin note saved');
      await loadFeedback();
    } catch {
      onToast('Network error while updating feedback entry.', false);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: FeedbackItem) => {
    setBusyId(item.id);
    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        onToast('Could not delete feedback entry.', false);
        return;
      }
      onToast('Feedback entry deleted');
      setPendingDelete(null);
      await loadFeedback();
    } catch {
      onToast('Network error while deleting entry.', false);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink-950 dark:text-paper-50">
            Feedback &amp; Feature Requests
          </h2>
          <p className="text-xs text-ink-500 dark:text-ink-400">
            Review ideas, feedback, and bug reports submitted from the Folio sign-in page and workspace.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadFeedback()}
          disabled={loading}
          className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-xs font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>New / Unreviewed</span>
            <Inbox className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.stats.newCount : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500">
            {data ? `${data.stats.total} total submissions` : 'Loading...'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Feature Requests</span>
            <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.stats.featureCount : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500">Product ideas</div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Bug Reports</span>
            <Bug className="w-3.5 h-3.5 text-red-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.stats.bugCount : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500">
            {data ? `${data.stats.feedbackCount} general feedback` : 'Loading...'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Completed</span>
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.stats.doneCount : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500">Shipped or resolved</div>
        </div>
      </div>

      {/* Filters toolbar */}
      <div className="p-3.5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-36">
            <CustomSelect
              ariaLabel="Filter by type"
              value={kindFilter}
              onChange={(v) => {
                setKindFilter(v as 'all' | FeedbackKind);
                setPage(1);
              }}
              options={[
                { value: 'all', label: 'All Types' },
                { value: 'feature', label: 'Feature Requests' },
                { value: 'feedback', label: 'General Feedback' },
                { value: 'bug', label: 'Bug Reports' },
              ]}
            />
          </div>

          <div className="w-36">
            <CustomSelect
              ariaLabel="Filter by status"
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(v as 'all' | FeedbackStatus);
                setPage(1);
              }}
              options={[
                { value: 'all', label: 'All Statuses' },
                ...STATUS_OPTIONS,
              ]}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search title, message, or sender..."
              className="h-8 w-56 pl-8 pr-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
            />
          </div>

          <div className="w-28">
            <CustomSelect
              ariaLabel="Items per page"
              value={String(pageSize)}
              onChange={(v) => {
                setPageSize(Number(v) || 20);
                setPage(1);
              }}
              options={[
                { value: '10', label: '10 / page' },
                { value: '20', label: '20 / page' },
                { value: '50', label: '50 / page' },
              ]}
            />
          </div>
        </div>
      </div>

      {/* Feedback list */}
      {loading && !data ? (
        <div className="p-10 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-center text-xs text-ink-400">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading submissions...
          </span>
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="p-10 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-center space-y-2">
          <MessageSquare className="w-6 h-6 mx-auto text-ink-300 dark:text-ink-600" />
          <div className="text-xs font-medium text-ink-700 dark:text-paper-200">
            No feedback or feature requests yet
          </div>
          <p className="text-[11px] text-ink-400">
            Submissions sent from the sign-in page Feedback tab will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {data.items.map((item) => {
            const badge = KIND_BADGE[item.kind];
            const draftNote =
              noteDrafts[item.id] !== undefined ? noteDrafts[item.id] : item.adminNote;
            const noteDirty = draftNote !== item.adminNote;
            const isBusy = busyId === item.id;

            return (
              <div
                key={item.id}
                className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2 py-0.5 r-tag text-[10px] font-medium border ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-[11px] text-ink-400 tabular-nums">
                        {formatDate(item.createdAt)}
                      </span>
                      {item.isSignedInUser && (
                        <span className="px-1.5 py-0.5 r-tag text-[10px] bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
                          Signed-in user
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-ink-950 dark:text-paper-50 break-words">
                      {item.title}
                    </h3>
                    <div className="text-[11px] text-ink-500">
                      From:{' '}
                      <span className="font-medium text-ink-700 dark:text-paper-200">
                        {item.senderName || 'Anonymous'}
                      </span>
                      {item.senderEmail && (
                        <span className="ml-1.5 text-ink-400">({item.senderEmail})</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="w-32">
                      <CustomSelect
                        ariaLabel="Submission status"
                        value={item.status}
                        disabled={isBusy}
                        onChange={(val) =>
                          void handleUpdate(item.id, { status: val as FeedbackStatus })
                        }
                        options={STATUS_OPTIONS}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingDelete(item)}
                      aria-label="Delete submission"
                      className="h-8 w-8 r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/30 flex items-center justify-center transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-xs text-ink-700 dark:text-paper-200 whitespace-pre-wrap break-words leading-relaxed bg-paper-50 dark:bg-ink-950 border border-paper-200/80 dark:border-ink-800 rounded-lg p-3">
                  {item.message}
                </p>

                {/* Private admin note */}
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={draftNote}
                    onChange={(e) =>
                      setNoteDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="Add a private admin note..."
                    className="flex-1 min-w-[200px] h-8 px-2.5 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 focus:outline-none focus:border-accent-600"
                  />
                  {noteDirty && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleUpdate(item.id, { adminNote: draftNote })}
                      className="h-8 px-3 r-control text-xs font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90 disabled:opacity-50"
                    >
                      Save Note
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
          <span className="tabular-nums">
            Showing {(data.page - 1) * data.pageSize + 1}–
            {Math.min(data.total, data.page * data.pageSize)} of {data.total} submissions
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>
            <span className="px-2 tabular-nums">
              Page {data.page} of {data.totalPages}
            </span>
            <button
              type="button"
              disabled={page >= data.totalPages || loading}
              onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
              className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete feedback submission?"
        description={
          pendingDelete
            ? `Permanently delete "${pendingDelete.title}"? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => (pendingDelete ? handleDelete(pendingDelete) : Promise.resolve())}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
