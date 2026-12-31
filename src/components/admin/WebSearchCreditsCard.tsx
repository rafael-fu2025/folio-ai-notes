'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coins,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { getKeyRotationOption } from '@/lib/keyRotationOptions';
import type {
  SerperCreditsSummary,
  WebSearchActivityItem,
  WebSearchCreditsPayload,
  WebSearchFeatureFilter,
  WebSearchRange,
  WebSearchUsageStats,
} from '@/lib/webSearchCredits';

interface WebSearchCreditsSectionProps {
  /** Increment after saving keys or running a test search to refresh balances and activity. */
  refreshSignal?: number;
  /** The API key configuration form rendered between the credits summary and activity log. */
  children?: ReactNode;
}

const RANGE_OPTIONS: Array<{ value: WebSearchRange; label: string }> = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: 'all', label: 'All' },
];

const FEATURE_OPTIONS: Array<{ value: WebSearchFeatureFilter; label: string }> = [
  { value: 'all', label: 'All web tools' },
  { value: 'web_search', label: 'Web Search (Serper)' },
  { value: 'web_fetch', label: 'Page Reader' },
];

const PAGE_SIZE_OPTIONS = [
  { value: '10', label: '10 / page' },
  { value: '20', label: '20 / page' },
  { value: '30', label: '30 / page' },
];

function formatLatency(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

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

export function WebSearchCreditsSection({
  refreshSignal = 0,
  children,
}: WebSearchCreditsSectionProps) {
  const [range, setRange] = useState<WebSearchRange>('30d');
  const [feature, setFeature] = useState<WebSearchFeatureFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [credits, setCredits] = useState<SerperCreditsSummary | null>(null);
  const [usage, setUsage] = useState<WebSearchUsageStats | null>(null);
  const [items, setItems] = useState<WebSearchActivityItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingCredits, setLoadingCredits] = useState(true);
  const [loadingActivity, setLoadingActivity] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const hasLoadedCreditsRef = useRef(false);
  const lastSignalRef = useRef(refreshSignal);

  const fetchData = useCallback(
    async (opts: { includeBalance: boolean }) => {
      if (opts.includeBalance) setLoadingCredits(true);
      setLoadingActivity(true);
      setError(null);
      try {
        const qs = new URLSearchParams({
          range,
          feature,
          page: String(page),
          pageSize: String(pageSize),
        });
        if (!opts.includeBalance) qs.set('skipBalance', '1');

        const res = await fetch(`/api/admin/web-search/credits?${qs.toString()}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const json = (await res.json().catch(() => null)) as
          | (Partial<WebSearchCreditsPayload> & { error?: string })
          | null;
        if (!res.ok || !json) {
          setError(json?.error || 'Could not load Web Search credits and activity.');
          return;
        }
        if (json.credits) {
          setCredits(json.credits);
          hasLoadedCreditsRef.current = true;
        }
        if (json.usage) setUsage(json.usage);
        if (Array.isArray(json.items)) setItems(json.items);
        if (typeof json.total === 'number') setTotal(json.total);
        if (typeof json.totalPages === 'number') setTotalPages(json.totalPages);
      } catch {
        setError('Network error while checking Serper credits and usage.');
      } finally {
        if (opts.includeBalance) setLoadingCredits(false);
        setLoadingActivity(false);
      }
    },
    [range, feature, page, pageSize]
  );

  useEffect(() => {
    const signalChanged = lastSignalRef.current !== refreshSignal;
    lastSignalRef.current = refreshSignal;
    const includeBalance = !hasLoadedCreditsRef.current || signalChanged;
    void fetchData({ includeBalance });
  }, [fetchData, refreshSignal]);

  const startIndex = total > 0 ? (page - 1) * pageSize + 1 : 0;
  const endIndex = Math.min(total, page * pageSize);

  const hasLiveTotal =
    credits !== null &&
    credits.configured &&
    credits.totalRemainingCredits !== null;

  const lowCredits =
    hasLiveTotal && (credits.totalRemainingCredits ?? 0) > 0 && (credits.totalRemainingCredits ?? 0) <= 250;
  const emptyCredits =
    credits !== null &&
    credits.configured &&
    ((hasLiveTotal && (credits.totalRemainingCredits ?? 0) === 0) ||
      (credits.totalKeys > 0 && credits.exhaustedKeys === credits.totalKeys));

  return (
    <div className="space-y-5">
      {/* Top: Serper Credits & Key Pool Card */}
      <div className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Coins className="w-4 h-4 text-accent-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink-950 dark:text-paper-50">
                  Serper Credits &amp; Key Pool
                </span>
                {credits?.configured && (
                  <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300 border border-paper-200 dark:border-ink-700">
                    {getKeyRotationOption(credits.keyStrategy).shortLabel}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-ink-500 dark:text-ink-400">
                Live remaining search credits summed across all configured keys, plus Folio web tool usage.
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href="https://serper.dev/dashboard"
              target="_blank"
              rel="noreferrer"
              className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
            >
              <span>Serper Dashboard</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={() => void fetchData({ includeBalance: true })}
              disabled={loadingCredits}
              className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-[11px] font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3 h-3 ${loadingCredits ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mx-5 mt-4 p-2.5 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-[11px] text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {/* 4 KPI summary tiles */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-paper-200/80 dark:divide-ink-800">
          {/* 1. Credits Remaining */}
          <div className="p-4 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
              <span>Credits Remaining</span>
              <Coins className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
            </div>
            <div
              className={`text-2xl font-semibold tabular-nums ${
                emptyCredits
                  ? 'text-red-600 dark:text-red-400'
                  : lowCredits
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-ink-950 dark:text-paper-50'
              }`}
            >
              {loadingCredits && !credits
                ? '—'
                : !credits?.configured
                ? 'Not set'
                : hasLiveTotal
                ? credits.totalRemainingCredits!.toLocaleString()
                : 'Unavailable'}
            </div>
            <div className="text-[11px] text-ink-500 dark:text-ink-400">
              {!credits
                ? 'Checking Serper…'
                : !credits.configured
                ? 'Add a Serper API key below'
                : hasLiveTotal
                ? credits.totalKeys > 1
                  ? `${credits.balanceReportingKeys} of ${credits.totalKeys} keys combined`
                  : 'Live balance from Serper'
                : 'Check balance in Serper Dashboard'}
            </div>
          </div>

          {/* 2. Key Pool Health */}
          <div className="p-4 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
              <span>Active Key Pool</span>
              <KeyRound className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
            </div>
            <div className="text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
              {loadingCredits && !credits
                ? '—'
                : !credits?.configured
                ? '0'
                : `${credits.validKeys}/${credits.totalKeys}`}
            </div>
            <div className="text-[11px] text-ink-500 dark:text-ink-400">
              {!credits
                ? 'Checking keys…'
                : !credits.configured
                ? 'No keys configured'
                : credits.totalRateLimit
                ? `Up to ${credits.totalRateLimit.toLocaleString()} req/s combined`
                : credits.errorKeys > 0
                ? `${credits.errorKeys} key${credits.errorKeys === 1 ? '' : 's'} need attention`
                : credits.source === 'env'
                ? 'Using SERPER_API_KEY env'
                : credits.totalKeys > 1
                ? `Primary + ${credits.totalKeys - 1} failover backup${credits.totalKeys - 1 === 1 ? '' : 's'}`
                : 'Primary key active'}
            </div>
          </div>

          {/* 3. Web Searches */}
          <div className="p-4 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
              <span>Web Searches ({range === 'all' ? 'All' : range})</span>
              <Search className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
            </div>
            <div className="text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
              {usage ? usage.totalSearches.toLocaleString() : '—'}
            </div>
            <div className="text-[11px] text-ink-500 dark:text-ink-400">
              {usage
                ? usage.searchSuccessRate !== null
                  ? `${usage.searchSuccessRate}% success · ${usage.searches24h} in 24h`
                  : 'No searches recorded yet'
                : 'Loading…'}
            </div>
          </div>

          {/* 4. Pages Read & Latency */}
          <div className="p-4 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
              <span>Pages Read &amp; Speed</span>
              <Clock className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
            </div>
            <div className="text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
              {usage ? usage.totalFetches.toLocaleString() : '—'}
            </div>
            <div className="text-[11px] text-ink-500 dark:text-ink-400">
              {usage
                ? `Avg search ${formatLatency(usage.avgSearchLatencyMs)}`
                : 'Loading…'}
            </div>
          </div>
        </div>

        {/* Per-Key Balance Breakdown Strip */}
        {credits && credits.keys.length > 0 && (
          <div className="px-5 py-3 border-t border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/50 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-ink-700 dark:text-paper-200">
                Per-Key Breakdown
              </span>
              {credits.totalKeys > 1 && hasLiveTotal && (
                <span className="font-mono text-[10px] text-accent-700 dark:text-emerald-300">
                  Total: {credits.totalRemainingCredits!.toLocaleString()} credits across{' '}
                  {credits.balanceReportingKeys} key{credits.balanceReportingKeys === 1 ? '' : 's'}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {credits.keys.map((k, idx) => {
                const label = k.role === 'primary' ? 'Primary' : `Backup #${k.backupIndex ?? idx}`;
                const isExhausted = k.exhausted || (k.ok && k.balance === 0);
                const isLow = k.ok && k.balance !== null && k.balance > 0 && k.balance <= 250;

                return (
                  <div
                    key={`${k.keyHint}-${idx}`}
                    title={k.error || 'Key verified'}
                    className={`px-3 py-2 r-control border flex items-center justify-between gap-2 bg-white dark:bg-ink-900 ${
                      !k.ok || isExhausted
                        ? 'border-red-300/70 dark:border-red-900/70'
                        : isLow
                        ? 'border-amber-300/70 dark:border-amber-800/70'
                        : 'border-paper-200 dark:border-ink-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {k.ok && !isExhausted ? (
                          <CheckCircle2
                            className="w-3 h-3 text-accent-600 dark:text-emerald-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : isExhausted ? (
                          <AlertTriangle
                            className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <XCircle
                            className="w-3 h-3 text-red-500 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span className="font-medium text-[11px] text-ink-900 dark:text-paper-100">
                          {label}
                        </span>
                        <span className="font-mono text-[10px] text-ink-400">{k.keyHint}</span>
                      </div>
                      {k.error && (
                        <div className="text-[10px] text-red-600 dark:text-red-300 truncate mt-0.5">
                          {k.error}
                        </div>
                      )}
                    </div>

                    <div className="text-right shrink-0">
                      {k.balance !== null ? (
                        <>
                          <div
                            className={`text-xs font-semibold tabular-nums ${
                              isExhausted
                                ? 'text-red-600 dark:text-red-400'
                                : isLow
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-ink-950 dark:text-paper-50'
                            }`}
                          >
                            {k.balance.toLocaleString()} left
                          </div>
                          {k.rateLimit !== null && (
                            <div className="text-[10px] text-ink-400 tabular-nums">
                              {k.rateLimit} req/s
                            </div>
                          )}
                        </>
                      ) : (
                        <span
                          className={`text-[10px] font-medium ${
                            k.ok
                              ? 'text-ink-500 dark:text-ink-400'
                              : 'text-red-600 dark:text-red-300'
                          }`}
                        >
                          {k.ok ? 'Active' : k.statusCode ? `HTTP ${k.statusCode}` : 'Error'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Middle: API Key Configuration Form */}
      {children}

      {/* Bottom: Recent Web Search & Page Reader Activity */}
      <div className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink-950 dark:text-paper-50">
              Web Tool Activity
            </h2>
            <p className="text-[11px] text-ink-500 dark:text-ink-400">
              Recent <code className="font-mono">web_search</code> (Serper) and{' '}
              <code className="font-mono">fetch_web_page</code> calls made by the AI assistant.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[170px]">
              <CustomSelect
                value={feature}
                onChange={(v) => {
                  setFeature(v as WebSearchFeatureFilter);
                  setPage(1);
                }}
                options={FEATURE_OPTIONS}
                ariaLabel="Filter web tool type"
              />
            </div>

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
          </div>
        </div>

        <div className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm overflow-hidden">
          {loadingActivity && items.length === 0 ? (
            <div className="p-8 text-center text-xs text-ink-500 dark:text-ink-400">
              Loading web tool activity…
            </div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center space-y-1.5">
              <Globe className="w-5 h-5 mx-auto text-ink-400" aria-hidden="true" />
              <div className="text-xs font-medium text-ink-700 dark:text-paper-200">
                No web tool calls recorded in this window
              </div>
              <p className="text-[11px] text-ink-500 dark:text-ink-400 max-w-md mx-auto">
                Click <span className="font-medium">Test Key</span> above or ask the AI assistant a live web question — searches and page reads will appear here.
              </p>
            </div>
          ) : (
            <table className="w-full table-fixed text-left border-collapse">
              <thead>
                <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 text-[10px] font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                  <th className="py-2.5 pl-4 pr-2 w-[132px]">Time</th>
                  <th className="py-2.5 px-2 w-[130px]">Tool</th>
                  <th className="py-2.5 px-2 w-[104px]">Status</th>
                  <th className="py-2.5 px-2 w-[88px]">Latency</th>
                  <th className="py-2.5 px-2 w-[190px]">User</th>
                  <th className="py-2.5 pl-2 pr-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800/80 text-xs">
                {items.map((item) => {
                  const isOk = item.outcome === 'ok';
                  const isTimeout = item.outcome === 'timeout';
                  return (
                    <tr key={item.id} className="hover:bg-paper-50/70 dark:hover:bg-ink-800/40">
                      <td className="py-2.5 pl-4 pr-2 text-[11px] text-ink-500 dark:text-ink-400 tabular-nums whitespace-nowrap">
                        {formatDateTime(item.createdAt)}
                      </td>
                      <td className="py-2.5 px-2">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-800/70 text-[10px] font-medium text-ink-700 dark:text-paper-200 whitespace-nowrap">
                          {item.feature === 'web_search' ? (
                            <Search className="w-2.5 h-2.5" aria-hidden="true" />
                          ) : (
                            <FileText className="w-2.5 h-2.5" aria-hidden="true" />
                          )}
                          <span>{item.feature === 'web_search' ? 'Web Search' : 'Page Reader'}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium whitespace-nowrap ${
                            isOk
                              ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/25'
                              : isTimeout
                              ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-300/70 dark:border-amber-800'
                              : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-300/70 dark:border-red-900'
                          }`}
                        >
                          {isOk ? (
                            <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                          ) : isTimeout ? (
                            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                          ) : (
                            <XCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                          )}
                          <span>
                            {isOk
                              ? 'OK'
                              : isTimeout
                              ? 'Timeout'
                              : item.httpStatus
                              ? `HTTP ${item.httpStatus}`
                              : 'Failed'}
                          </span>
                        </span>
                      </td>
                      <td className="py-2.5 px-2 text-[11px] text-ink-700 dark:text-paper-200 tabular-nums whitespace-nowrap">
                        {formatLatency(item.latencyMs)}
                      </td>
                      <td className="py-2.5 px-2 text-[11px] text-ink-600 dark:text-paper-300 truncate">
                        {item.user ? item.user.email : '—'}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-[11px] truncate">
                        {item.errorSummary ? (
                          <span
                            className="text-red-600 dark:text-red-300"
                            title={item.errorSummary}
                          >
                            {item.errorSummary}
                          </span>
                        ) : (
                          <span className="text-ink-400 dark:text-ink-500">
                            {item.feature === 'web_search' ? '1 Serper credit used' : 'Direct HTTP fetch (0 credits)'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {total > 0 && (
            <div className="px-4 py-2.5 border-t border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-500 dark:text-ink-400">
              <div className="tabular-nums">
                Showing{' '}
                <span className="font-medium text-ink-900 dark:text-paper-100">
                  {startIndex}–{endIndex}
                </span>{' '}
                of <span className="font-medium text-ink-900 dark:text-paper-100">{total}</span>{' '}
                {total === 1 ? 'request' : 'requests'}
              </div>

              <div className="flex items-center gap-2">
                <div className="w-[106px]">
                  <CustomSelect
                    value={String(pageSize)}
                    onChange={(v) => {
                      setPageSize(Number(v) || 10);
                      setPage(1);
                    }}
                    options={PAGE_SIZE_OPTIONS}
                    ariaLabel="Requests per page"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1 || loadingActivity}
                  className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Prev</span>
                </button>

                <span className="tabular-nums px-1.5 text-ink-700 dark:text-paper-200">
                  {page} / {totalPages}
                </span>

                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages || loadingActivity}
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
    </div>
  );
}
