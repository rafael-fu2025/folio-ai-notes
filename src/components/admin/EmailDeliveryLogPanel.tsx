'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Mail,
  RefreshCw,
  Search,
  Send,
  XCircle,
} from 'lucide-react';
import { CustomSelect } from '@/components/ui/CustomSelect';
import {
  EMAIL_CATEGORY_LABELS,
  type EmailCategory,
  type EmailDeliveryStatus,
} from '@/lib/email/logTypes';

type TimeRange = '24h' | '7d' | '30d' | 'all';

interface EmailLogUserRef {
  name: string;
  email: string;
}

interface EmailLogItem {
  id: string;
  category: EmailCategory;
  status: EmailDeliveryStatus;
  recipient: string;
  subject: string;
  messageId: string;
  errorCode: string;
  errorSummary: string;
  latencyMs: number;
  actor: EmailLogUserRef | null;
  target: EmailLogUserRef | null;
  createdAt: number;
}

interface EmailCategoryStat {
  category: EmailCategory;
  total: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
}

interface EmailLogsPayload {
  range: TimeRange;
  stats: {
    total: number;
    sentCount: number;
    failedCount: number;
    skippedCount: number;
    deliveryRate: number | null;
    avgLatencyMs: number | null;
  };
  byCategory: EmailCategoryStat[];
  items: EmailLogItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface EmailDeliveryLogPanelProps {
  /** Increment to trigger an automatic reload (e.g. after sending a test email). */
  refreshSignal?: number;
}

const RANGE_OPTIONS: Array<{ value: TimeRange; label: string }> = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: 'all', label: 'All' },
];

const STATUS_OPTIONS: Array<{ value: 'all' | EmailDeliveryStatus; label: string }> = [
  { value: 'all', label: 'All statuses' },
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Not sent (Skipped)' },
];

const CATEGORY_OPTIONS: Array<{ value: 'all' | EmailCategory; label: string }> = [
  { value: 'all', label: 'All types' },
  { value: 'password_reset', label: EMAIL_CATEGORY_LABELS.password_reset },
  { value: 'admin_password_reset', label: EMAIL_CATEGORY_LABELS.admin_password_reset },
  { value: 'welcome', label: EMAIL_CATEGORY_LABELS.welcome },
  { value: 'note_share', label: EMAIL_CATEGORY_LABELS.note_share },
  { value: 'usage_warning', label: EMAIL_CATEGORY_LABELS.usage_warning },
  { value: 'test', label: EMAIL_CATEGORY_LABELS.test },
  { value: 'other', label: EMAIL_CATEGORY_LABELS.other },
];

const PAGE_SIZE_OPTIONS = [
  { value: '10', label: '10 / page' },
  { value: '15', label: '15 / page' },
  { value: '25', label: '25 / page' },
  { value: '50', label: '50 / page' },
];

function formatDateTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatFullDateTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatLatency(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function EmailDeliveryLogPanel({ refreshSignal = 0 }: EmailDeliveryLogPanelProps) {
  const [range, setRange] = useState<TimeRange>('30d');
  const [statusFilter, setStatusFilter] = useState<'all' | EmailDeliveryStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | EmailCategory>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [data, setData] = useState<EmailLogsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 260);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        range,
        status: statusFilter,
        category: categoryFilter,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (searchQuery) qs.set('q', searchQuery);

      const res = await fetch(`/api/admin/email/logs?${qs.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json().catch(() => null)) as
        | (EmailLogsPayload & { error?: string })
        | null;
      if (!res.ok || !json) {
        setError(json?.error || 'Could not load email delivery logs.');
        return;
      }
      setData(json);
    } catch {
      setError('Network error while loading email delivery logs.');
    } finally {
      setLoading(false);
    }
  }, [range, statusFilter, categoryFilter, searchQuery, page, pageSize]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs, refreshSignal]);

  const notSentCount = data ? data.stats.failedCount + data.stats.skippedCount : 0;
  const startIndex = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const endIndex = data ? Math.min(data.total, data.page * data.pageSize) : 0;

  return (
    <div className="space-y-4 pt-1">
      {/* Header + Range selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink-950 dark:text-paper-50">
            Delivery Activity
          </h2>
          <p className="text-[11px] text-ink-500 dark:text-ink-400">
            Tracks sent, failed, and skipped outgoing emails (metadata only — message contents and reset links are never stored).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center p-0.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  setRange(opt.value);
                  setPage(1);
                }}
                className={`px-2.5 h-7 r-control text-[11px] font-medium transition-colors ${
                  range === opt.value
                    ? 'bg-white dark:bg-ink-800 text-ink-950 dark:text-paper-50 shadow-sm'
                    : 'text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-xs font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {/* KPI summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Total Logged</span>
            <Mail className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.stats.total : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-400">
            {range === 'all' ? 'All recorded emails' : `Last ${range}`}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Sent</span>
            <CheckCircle2 className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-accent-700 dark:text-emerald-400">
            {data ? data.stats.sentCount : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-400">
            {data && data.stats.deliveryRate !== null
              ? `${data.stats.deliveryRate}% delivery rate`
              : 'No attempted deliveries'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Failed / Not Sent</span>
            <XCircle
              className={`w-3.5 h-3.5 ${notSentCount > 0 ? 'text-red-500' : 'text-ink-400'}`}
              aria-hidden="true"
            />
          </div>
          <div
            className={`mt-1.5 text-2xl font-semibold tabular-nums ${
              notSentCount > 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-ink-950 dark:text-paper-50'
            }`}
          >
            {data ? notSentCount : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-400">
            {data
              ? `${data.stats.failedCount} failed · ${data.stats.skippedCount} skipped`
              : 'Loading…'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Avg Delivery Time</span>
            <Clock className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? formatLatency(data.stats.avgLatencyMs) : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-400">
            SMTP handoff latency
          </div>
        </div>
      </div>

      {/* Category breakdown quick-filter pills */}
      {data && data.byCategory.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setCategoryFilter('all');
              setPage(1);
            }}
            className={`px-2.5 h-7 r-control border text-[11px] font-medium transition-colors ${
              categoryFilter === 'all'
                ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 border-ink-900 dark:border-paper-100'
                : 'bg-white dark:bg-ink-900 text-ink-600 dark:text-ink-300 border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800'
            }`}
          >
            All ({data.stats.total})
          </button>
          {data.byCategory.map((cat) => {
            const active = categoryFilter === cat.category;
            const issues = cat.failedCount + cat.skippedCount;
            return (
              <button
                key={cat.category}
                type="button"
                onClick={() => {
                  setCategoryFilter(active ? 'all' : cat.category);
                  setPage(1);
                }}
                className={`px-2.5 h-7 r-control border text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                  active
                    ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 border-ink-900 dark:border-paper-100'
                    : 'bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800'
                }`}
              >
                <span>{EMAIL_CATEGORY_LABELS[cat.category]}</span>
                <span className="tabular-nums opacity-75">{cat.total}</span>
                {issues > 0 && (
                  <span
                    className={`px-1 rounded text-[10px] tabular-nums ${
                      active
                        ? 'bg-red-500/25 text-red-200 dark:bg-red-600/20 dark:text-red-700'
                        : 'bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300'
                    }`}
                  >
                    {issues} err
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Main Delivery Log Card */}
      <div className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm overflow-hidden">
        {/* Filter bar */}
        <div className="p-3.5 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search
              className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search recipient, subject, or error…"
              aria-label="Search email delivery logs"
              className="w-full h-8 pl-8 pr-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
            />
          </div>

          <div className="w-[165px]">
            <CustomSelect
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(v as 'all' | EmailDeliveryStatus);
                setPage(1);
              }}
              options={STATUS_OPTIONS}
              ariaLabel="Filter by delivery status"
            />
          </div>

          <div className="w-[160px]">
            <CustomSelect
              value={categoryFilter}
              onChange={(v) => {
                setCategoryFilter(v as 'all' | EmailCategory);
                setPage(1);
              }}
              options={CATEGORY_OPTIONS}
              ariaLabel="Filter by email type"
            />
          </div>
        </div>

        {/* Table */}
        {loading && !data ? (
          <div className="p-8 text-center text-xs text-ink-500 dark:text-ink-400">
            Loading email delivery logs…
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <Send className="w-5 h-5 mx-auto text-ink-400" aria-hidden="true" />
            <div className="text-xs font-medium text-ink-700 dark:text-paper-200">
              No outgoing emails recorded yet
            </div>
            <p className="text-[11px] text-ink-500 dark:text-ink-400 max-w-md mx-auto">
              {statusFilter !== 'all' || categoryFilter !== 'all' || searchQuery
                ? 'Try clearing your filters or switching to a wider time range.'
                : 'Send a test email above or trigger a password reset, welcome email, or note share — every sent, failed, or skipped attempt will appear here.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-paper-200/80 dark:divide-ink-800">
            <table className="w-full table-fixed text-left border-collapse">
              <thead>
                <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 text-[10px] font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                  <th className="py-2.5 pl-4 pr-2 w-[128px]">Time</th>
                  <th className="py-2.5 px-2 w-[104px]">Status</th>
                  <th className="py-2.5 px-2 w-[120px]">Type</th>
                  <th className="py-2.5 px-2">Recipient &amp; Subject</th>
                  <th className="py-2.5 px-2 w-[230px]">Outcome</th>
                  <th className="py-2.5 pl-1 pr-3 w-[34px]" aria-label="Details" />
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800/80 text-xs">
                {data.items.map((item) => {
                  const isExpanded = expandedId === item.id;
                  const statusBadge =
                    item.status === 'sent'
                      ? {
                          label: 'Sent',
                          cls: 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/25',
                          icon: <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />,
                        }
                      : item.status === 'skipped'
                      ? {
                          label: 'Not Sent',
                          cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-300/70 dark:border-amber-800',
                          icon: <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />,
                        }
                      : {
                          label: 'Failed',
                          cls: 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-300/70 dark:border-red-900',
                          icon: <XCircle className="w-3 h-3 shrink-0" aria-hidden="true" />,
                        };

                  return (
                    <Fragment key={item.id}>
                      <tr
                        onClick={() => setExpandedId(isExpanded ? null : item.id)}
                        className="hover:bg-paper-50/80 dark:hover:bg-ink-800/40 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 pl-4 pr-2 text-[11px] text-ink-500 dark:text-ink-400 tabular-nums whitespace-nowrap align-top">
                          {formatDateTime(item.createdAt)}
                        </td>
                        <td className="py-2.5 px-2 align-top">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium whitespace-nowrap ${statusBadge.cls}`}
                          >
                            {statusBadge.icon}
                            <span>{statusBadge.label}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-2 align-top">
                          <span className="inline-flex items-center px-2 py-0.5 rounded border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-800/70 text-[10px] font-medium text-ink-700 dark:text-paper-200 whitespace-nowrap">
                            {EMAIL_CATEGORY_LABELS[item.category]}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 min-w-0 align-top">
                          <div className="font-medium text-ink-950 dark:text-paper-50 truncate">
                            {item.recipient || '(no recipient)'}
                          </div>
                          <div className="text-[11px] text-ink-500 dark:text-ink-400 truncate mt-0.5">
                            {item.subject || '(no subject)'}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 min-w-0 align-top">
                          {item.status === 'sent' ? (
                            <div className="space-y-0.5">
                              <div className="text-[11px] text-ink-700 dark:text-paper-200 tabular-nums">
                                Delivered in {formatLatency(item.latencyMs)}
                              </div>
                              {item.messageId && (
                                <div className="font-mono text-[10px] text-ink-400 dark:text-ink-500 truncate">
                                  {item.messageId}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <div
                                className={`text-[11px] truncate ${
                                  item.status === 'skipped'
                                    ? 'text-amber-700 dark:text-amber-300'
                                    : 'text-red-600 dark:text-red-300'
                                }`}
                              >
                                {item.errorSummary || 'Delivery failed'}
                              </div>
                              {item.errorCode && (
                                <div className="font-mono text-[10px] text-ink-400 dark:text-ink-500">
                                  {item.errorCode}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pl-1 pr-3 text-right align-top">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedId(isExpanded ? null : item.id);
                            }}
                            aria-label={isExpanded ? 'Collapse details' : 'Expand details'}
                            className="p-1 rounded text-ink-400 hover:text-ink-800 dark:hover:text-paper-100"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-paper-50/70 dark:bg-ink-950/60">
                          <td colSpan={6} className="px-4 py-3 text-[11px]">
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                              <div>
                                <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                  Timestamp
                                </div>
                                <div className="mt-0.5 text-ink-800 dark:text-paper-200 tabular-nums">
                                  {formatFullDateTime(item.createdAt)}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                  Recipient
                                </div>
                                <div className="mt-0.5 text-ink-800 dark:text-paper-200 break-all font-mono">
                                  {item.recipient || '—'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                  Latency
                                </div>
                                <div className="mt-0.5 text-ink-800 dark:text-paper-200 tabular-nums">
                                  {formatLatency(item.latencyMs)}
                                </div>
                              </div>
                              <div className="sm:col-span-2">
                                <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                  Subject
                                </div>
                                <div className="mt-0.5 text-ink-800 dark:text-paper-200 break-words">
                                  {item.subject || '—'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                  SMTP Message ID
                                </div>
                                <div className="mt-0.5 font-mono text-ink-700 dark:text-paper-300 break-all">
                                  {item.messageId || '—'}
                                </div>
                              </div>
                              {item.actor && (
                                <div>
                                  <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                    Triggered By
                                  </div>
                                  <div className="mt-0.5 text-ink-800 dark:text-paper-200">
                                    {item.actor.name}{' '}
                                    <span className="text-ink-400 font-mono">({item.actor.email})</span>
                                  </div>
                                </div>
                              )}
                              {item.target && (
                                <div>
                                  <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                    Target Account
                                  </div>
                                  <div className="mt-0.5 text-ink-800 dark:text-paper-200">
                                    {item.target.name}{' '}
                                    <span className="text-ink-400 font-mono">({item.target.email})</span>
                                  </div>
                                </div>
                              )}
                              {(item.errorSummary || item.errorCode) && (
                                <div className="sm:col-span-2 lg:col-span-3">
                                  <div className="text-[10px] uppercase tracking-wider text-ink-400 font-semibold">
                                    Failure / Skip Reason
                                  </div>
                                  <div
                                    className={`mt-1 p-2.5 r-control border ${
                                      item.status === 'skipped'
                                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                                        : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-200'
                                    }`}
                                  >
                                    {item.errorCode && (
                                      <span className="font-mono font-semibold mr-2">
                                        [{item.errorCode}]
                                      </span>
                                    )}
                                    <span>{item.errorSummary || 'Delivery did not complete.'}</span>
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination footer */}
        {data && data.total > 0 && (
          <div className="px-4 py-2.5 border-t border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-500 dark:text-ink-400">
            <div className="tabular-nums">
              Showing <span className="font-medium text-ink-900 dark:text-paper-100">{startIndex}–{endIndex}</span> of{' '}
              <span className="font-medium text-ink-900 dark:text-paper-100">{data.total}</span>{' '}
              {data.total === 1 ? 'email' : 'emails'}
            </div>

            <div className="flex items-center gap-2">
              <div className="w-[106px]">
                <CustomSelect
                  value={String(pageSize)}
                  onChange={(v) => {
                    setPageSize(Number(v) || 15);
                    setPage(1);
                  }}
                  options={PAGE_SIZE_OPTIONS}
                  ariaLabel="Emails per page"
                />
              </div>

              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={data.page <= 1 || loading}
                className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Prev</span>
              </button>

              <span className="tabular-nums px-1.5 text-ink-700 dark:text-paper-200">
                {data.page} / {data.totalPages}
              </span>

              <button
                type="button"
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                disabled={data.page >= data.totalPages || loading}
                className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
