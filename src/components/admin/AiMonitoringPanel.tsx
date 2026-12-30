'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  FileSearch,
  Filter,
  Flag,
  Globe,
  Loader2,
  Mic,
  MoreHorizontal,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  UserCheck,
  Volume2,
} from 'lucide-react';
import type { AiConfig } from '@/lib/types';
import type { ServiceKey } from '@/lib/services';
import type { AdminSection } from '@/lib/workspaceRoutes';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/DropdownMenu';
import { Modal } from '@/components/ui/Modal';
import { VoiceCreditsCard } from '@/components/admin/VoiceCreditsCard';

interface MonitoringSummary {
  totalRequests: number;
  llmRequests?: number;
  serviceRequests?: number;
  okCount: number;
  emptyCount: number;
  errorCount: number;
  timeoutCount: number;
  successRate: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
}

interface ServiceHealthRow {
  serviceKey: 'tts' | 'web_search' | 'web_fetch' | 'transcription';
  label: string;
  provider: string;
  configured: boolean;
  configSummary: string;
  configSection: 'transcription' | 'websearch';
  totalRequests: number;
  okCount: number;
  emptyCount: number;
  errorCount: number;
  timeoutCount: number;
  successRate: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  lastError: string;
  lastErrorAt: number | null;
  lastRequestAt: number | null;
  lastModelId: string;
  health: 'healthy' | 'degraded' | 'failing' | 'idle';
}

interface ModelHealthRow {
  modelId: string;
  displayName: string;
  logo: string;
  configured: boolean;
  disabled: boolean;
  isDefault: boolean;
  totalRequests: number;
  okCount: number;
  emptyCount: number;
  errorCount: number;
  timeoutCount: number;
  successRate: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  avgFirstTokenMs: number | null;
  lastError: string;
  lastErrorAt: number | null;
  lastRequestAt: number | null;
  health: 'healthy' | 'degraded' | 'failing' | 'idle';
}

interface UserUsageRow {
  userId: string;
  name: string;
  email: string;
  role: string;
  disabled: boolean;
  disabledServices: ServiceKey[];
  totalRequests: number;
  okCount: number;
  emptyCount: number;
  errorCount: number;
  timeoutCount: number;
  successRate: number;
  avgLatencyMs: number | null;
  topModelId: string;
  topModelLabel: string;
  lastRequestAt: number;
  warningsSent: number;
  lastWarningAt: number | null;
}

interface RecentRequestRow {
  id: string;
  userId: string | null;
  userName: string;
  userEmail: string;
  feature: string;
  modelId: string;
  provider?: string;
  modelLabel: string;
  outcome: 'ok' | 'empty' | 'error' | 'timeout';
  httpStatus: number | null;
  latencyMs: number;
  firstTokenMs: number | null;
  errorSummary: string;
  createdAt: number;
}

interface PaginationInfo {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface MonitoringPayload {
  window: '24h' | '7d' | '30d';
  windowLabel: string;
  summary: MonitoringSummary;
  services?: ServiceHealthRow[];
  models: ModelHealthRow[];
  users: UserUsageRow[];
  usersPagination: PaginationInfo;
  recent: RecentRequestRow[];
  recentPagination: PaginationInfo;
}

function PaginationBar({
  page,
  totalPages,
  total,
  pageSize,
  pageSizeOptions,
  onPageChange,
  onPageSizeChange,
  itemLabel,
  loading,
}: {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  pageSizeOptions: Array<{ value: string; label: string }>;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  itemLabel: string;
  loading?: boolean;
}) {
  if (total === 0) return null;
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);
  return (
    <div className="px-4 py-2.5 border-t border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-600 dark:text-ink-400">
      <div>
        Showing <span className="font-medium text-ink-900 dark:text-paper-100 tabular-nums">{start}–{end}</span> of{' '}
        <span className="font-medium text-ink-900 dark:text-paper-100 tabular-nums">{total.toLocaleString()}</span> {itemLabel}
      </div>
      <div className="flex items-center gap-2">
        <CustomSelect
          ariaLabel={`Rows per page for ${itemLabel}`}
          size="sm"
          align="right"
          value={String(pageSize)}
          onChange={(v) => onPageSizeChange(Number(v))}
          options={pageSizeOptions}
        />
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            disabled={loading || page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            aria-label={`Previous ${itemLabel} page`}
            className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <span className="px-2 tabular-nums text-[11px]">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            disabled={loading || page >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
            aria-label={`Next ${itemLabel} page`}
            className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

interface Props {
  onAiConfigUpdated: (aiConfig: AiConfig) => void;
  onUserUpdated?: () => void;
  onNavigateSection?: (section: AdminSection) => void;
  onToast: (msg: string, ok?: boolean) => void;
}

const WARNING_REASONS = [
  {
    value: 'Excessive AI request volume',
    label: 'Excessive AI request volume',
    description: 'High burst or sustained usage above normal fair-use levels',
  },
  {
    value: 'Suspected automated or scripted requests',
    label: 'Suspected automated or scripted requests',
    description: 'Bot-like or looped API traffic pattern detected',
  },
  {
    value: 'Repeated failed or abusive prompts',
    label: 'Repeated failed or abusive prompts',
    description: 'Unusual error rate or policy-violating prompt pattern',
  },
  {
    value: 'Fair-use policy reminder',
    label: 'Fair-use policy reminder',
    description: 'General courtesy notice to keep shared models responsive',
  },
];

function formatLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatTimeAgo(ts: number | null | undefined): string {
  if (!ts) return '—';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function serviceIcon(serviceKey: ServiceHealthRow['serviceKey']) {
  switch (serviceKey) {
    case 'tts':
      return <Volume2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />;
    case 'web_search':
      return <Globe className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />;
    case 'web_fetch':
      return <FileSearch className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />;
    case 'transcription':
      return <Mic className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />;
  }
}

function featureBadgeInfo(feature: string): { label: string; className: string } {
  switch (feature) {
    case 'tts':
      return {
        label: 'Gemini TTS',
        className: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300',
      };
    case 'web_search':
      return {
        label: 'Web Search',
        className: 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300',
      };
    case 'web_fetch':
      return {
        label: 'Web Fetch',
        className: 'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300',
      };
    case 'transcription':
      return {
        label: 'Live Transcribe',
        className: 'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300',
      };
    default:
      return {
        label: feature,
        className: 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300',
      };
  }
}

export function AiMonitoringPanel({
  onAiConfigUpdated,
  onUserUpdated,
  onNavigateSection,
  onToast,
}: Props) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [serviceFilter, setServiceFilter] = useState<string>('all');
  const [modelFilter, setModelFilter] = useState<string>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<string>('all');
  const [userFilter, setUserFilter] = useState<{ id: string; label: string } | null>(null);

  // Pagination & search state for all 3 sections
  const [modelQuery, setModelQuery] = useState('');
  const [modelPage, setModelPage] = useState(1);
  const [modelPageSize, setModelPageSize] = useState(10);

  const [userQueryInput, setUserQueryInput] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [userPage, setUserPage] = useState(1);
  const [userPageSize, setUserPageSize] = useState(10);

  const [recentPage, setRecentPage] = useState(1);
  const [recentPageSize, setRecentPageSize] = useState(25);

  const [data, setData] = useState<MonitoringPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [togglingModelId, setTogglingModelId] = useState<string | null>(null);
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);

  // Debounce user leaderboard search
  useEffect(() => {
    const t = setTimeout(() => {
      setUserQuery(userQueryInput.trim());
      setUserPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [userQueryInput]);

  // Warning email modal state
  const [warnTarget, setWarnTarget] = useState<UserUsageRow | null>(null);
  const [warnReason, setWarnReason] = useState<string>(WARNING_REASONS[0].value);
  const [warnMessage, setWarnMessage] = useState('');
  const [sendingWarn, setSendingWarn] = useState(false);

  const loadMonitoring = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        window: windowKey,
        recentPage: String(recentPage),
        recentPageSize: String(recentPageSize),
        userPage: String(userPage),
        userPageSize: String(userPageSize),
      });
      if (serviceFilter !== 'all') qs.set('service', serviceFilter);
      if (modelFilter !== 'all') qs.set('model', modelFilter);
      if (outcomeFilter !== 'all') qs.set('outcome', outcomeFilter);
      if (userFilter) qs.set('userId', userFilter.id);
      if (userQuery) qs.set('userQuery', userQuery);

      const res = await fetch(`/api/admin/ai/monitoring?${qs.toString()}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || 'Could not load AI monitoring metrics.');
        return;
      }
      setData(json as MonitoringPayload);
    } catch {
      setError('Network error while loading AI monitoring metrics.');
    } finally {
      setLoading(false);
    }
  }, [
    windowKey,
    serviceFilter,
    modelFilter,
    outcomeFilter,
    userFilter,
    userQuery,
    userPage,
    userPageSize,
    recentPage,
    recentPageSize,
  ]);

  useEffect(() => {
    void loadMonitoring();
  }, [loadMonitoring]);

  const handleToggleModel = async (row: ModelHealthRow) => {
    if (togglingModelId) return;
    setTogglingModelId(row.modelId);
    try {
      const nextDisabled = !row.disabled;
      const res = await fetch('/api/admin/ai/models/toggle', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ modelId: row.modelId, disabled: nextDisabled }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast(json.error || 'Could not update model visibility.', false);
        return;
      }
      if (json.aiConfig) {
        onAiConfigUpdated(json.aiConfig as AiConfig);
      }
      onToast(
        nextDisabled
          ? `Disabled & hid "${row.displayName || row.modelId}" from the model selector.`
          : `Re-enabled "${row.displayName || row.modelId}" in the model selector.`
      );
      await loadMonitoring();
    } catch {
      onToast('Network error while updating model.', false);
    } finally {
      setTogglingModelId(null);
    }
  };

  const handleToggleUserAiService = async (u: UserUsageRow) => {
    if (togglingUserId) return;
    setTogglingUserId(u.userId);
    try {
      const hasBlocked = u.disabledServices.includes('ai');
      const nextServices: ServiceKey[] = hasBlocked
        ? u.disabledServices.filter((s) => s !== 'ai')
        : [...u.disabledServices, 'ai'];
      const res = await fetch(`/api/admin/users/${encodeURIComponent(u.userId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ disabledServices: nextServices }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast(json.error || 'Could not update user AI access.', false);
        return;
      }
      onToast(
        hasBlocked
          ? `Restored AI access for ${u.email}.`
          : `Disabled AI access for ${u.email}.`
      );
      onUserUpdated?.();
      await loadMonitoring();
    } catch {
      onToast('Network error while updating user AI access.', false);
    } finally {
      setTogglingUserId(null);
    }
  };

  const handleSendWarning = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!warnTarget || sendingWarn) return;
    setSendingWarn(true);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(warnTarget.userId)}/warn-usage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            reason: warnReason,
            message: warnMessage.trim(),
            requestCount: warnTarget.totalRequests,
            windowLabel: data?.windowLabel || 'last 24 hours',
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast(json.error || 'Could not send usage warning email.', false);
        return;
      }
      onToast(`Fair-use warning email sent to ${json.sentTo || warnTarget.email}.`);
      setWarnTarget(null);
      setWarnMessage('');
      await loadMonitoring();
    } catch {
      onToast('Network error while sending warning email.', false);
    } finally {
      setSendingWarn(false);
    }
  };

  const summary = data?.summary;
  const unhealthyModelCount = (data?.models || []).filter(
    (m) => !m.disabled && (m.health === 'failing' || m.health === 'degraded')
  ).length;
  const unhealthyServiceCount = (data?.services || []).filter(
    (s) => s.health === 'failing' || s.health === 'degraded'
  ).length;
  const unhealthyCount = unhealthyModelCount + unhealthyServiceCount;
  const disabledModelCount = (data?.models || []).filter((m) => m.disabled).length;

  const modelFilterOptions = [
    { value: 'all', label: 'All models' },
    ...(data?.models || []).map((m) => ({
      value: m.modelId,
      label: m.displayName || m.modelId,
      description: m.displayName ? m.modelId : undefined,
    })),
  ];

  // Client-side search & pagination for Model Health table
  const filteredModels = useMemo(() => {
    const all = data?.models || [];
    const q = modelQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (m) =>
        m.modelId.toLowerCase().includes(q) ||
        (m.displayName || '').toLowerCase().includes(q)
    );
  }, [data?.models, modelQuery]);

  const modelTotalPages = Math.max(1, Math.ceil(filteredModels.length / modelPageSize));
  const safeModelPage = Math.min(modelPage, modelTotalPages);
  const pagedModels = useMemo(() => {
    const start = (safeModelPage - 1) * modelPageSize;
    return filteredModels.slice(start, start + modelPageSize);
  }, [filteredModels, safeModelPage, modelPageSize]);

  return (
    <div className="max-w-6xl space-y-5 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">AI &amp; External API Monitoring</h1>
          <p className="text-xs text-ink-500 dark:text-ink-400">
            Track LLM models, Gemini TTS, Web Search (Serper), Live Transcription, and per-user request volume. Metadata only — prompts and note contents are never stored.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <CustomSelect
            ariaLabel="Monitoring time range"
            size="md"
            align="right"
            value={windowKey}
            onChange={(v) => {
              setWindowKey(v as '24h' | '7d' | '30d');
              setUserPage(1);
              setRecentPage(1);
            }}
            options={[
              { value: '24h', label: 'Last 24 hours' },
              { value: '7d', label: 'Last 7 days' },
              { value: '30d', label: 'Last 30 days' },
            ]}
          />
          <button
            type="button"
            onClick={() => void loadMonitoring()}
            disabled={loading}
            className="h-9 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 font-medium disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="text-[11px] text-ink-500 dark:text-ink-400">Total Requests</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">
            {summary ? summary.totalRequests.toLocaleString() : '—'}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 mt-1">
            {summary
              ? `${summary.okCount} ok · ${summary.emptyCount} empty · ${summary.errorCount + summary.timeoutCount} failed${
                  typeof summary.serviceRequests === 'number' && summary.serviceRequests > 0
                    ? ` · ${summary.serviceRequests} TTS/Web/Live`
                    : ''
                }`
              : 'Loading…'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="text-[11px] text-ink-500 dark:text-ink-400">Success Rate</div>
          <div
            className={`text-2xl font-semibold tabular-nums mt-1 ${
              !summary || summary.totalRequests === 0
                ? ''
                : summary.successRate >= 95
                ? 'text-emerald-700 dark:text-emerald-400'
                : summary.successRate >= 85
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {summary && summary.totalRequests > 0 ? `${summary.successRate}%` : '—'}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 mt-1">
            Counts only non-empty replies
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="text-[11px] text-ink-500 dark:text-ink-400 flex items-center gap-1">
            <Clock className="w-3 h-3" />
            <span>Avg / P95 Latency</span>
          </div>
          <div className="text-2xl font-semibold tabular-nums mt-1">
            {summary ? formatLatency(summary.avgLatencyMs) : '—'}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 mt-1">
            P95: {summary ? formatLatency(summary.p95LatencyMs) : '—'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="text-[11px] text-ink-500 dark:text-ink-400">API &amp; Model Health</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">
            {unhealthyCount > 0 ? (
              <span className="text-red-600 dark:text-red-400">{unhealthyCount} degraded</span>
            ) : (
              <span className="text-emerald-700 dark:text-emerald-400">All healthy</span>
            )}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 mt-1">
            {disabledModelCount} hidden from selector
          </div>
        </div>
      </div>

      {/* External APIs: Gemini TTS, Web Search (Serper), Web Page Reader, Live Transcription */}
      {data?.services && data.services.length > 0 && (
        <section className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <Globe className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                Voice, Web Search &amp; External APIs
              </h2>
              <p className="text-[11px] text-ink-500 dark:text-ink-400">
                Real-time health, success rates, and latency for Gemini TTS, Serper Web Search, Web Page Reader, and Live Transcription.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 divide-y md:divide-y-0 md:gap-px bg-paper-200/70 dark:bg-ink-800/70">
            {data.services.map((svc) => {
              const isSelected = serviceFilter === svc.serviceKey;
              const failedCount = svc.errorCount + svc.timeoutCount;
              return (
                <div
                  key={svc.serviceKey}
                  className={`p-4 bg-white dark:bg-ink-900 flex flex-col justify-between gap-3 ${
                    isSelected ? 'ring-1 ring-inset ring-accent-600/60 dark:ring-emerald-500/60' : ''
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {serviceIcon(svc.serviceKey)}
                        <span className="font-semibold text-xs text-ink-900 dark:text-paper-100 truncate">
                          {svc.label}
                        </span>
                      </div>
                      {!svc.configured ? (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500 whitespace-nowrap">
                          Not set
                        </span>
                      ) : svc.health === 'failing' ? (
                        <span className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 whitespace-nowrap">
                          <AlertTriangle className="w-3 h-3" />
                          Failing
                        </span>
                      ) : svc.health === 'degraded' ? (
                        <span className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 whitespace-nowrap">
                          <AlertTriangle className="w-3 h-3" />
                          Degraded
                        </span>
                      ) : svc.health === 'healthy' ? (
                        <span className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                          <CheckCircle2 className="w-3 h-3" />
                          Healthy
                        </span>
                      ) : (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500 whitespace-nowrap">
                          Idle
                        </span>
                      )}
                    </div>

                    <div
                      className="text-[10px] text-ink-500 dark:text-ink-400 truncate"
                      title={svc.configSummary}
                    >
                      {svc.configSummary}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <div>
                        <div className="text-[10px] text-ink-500">Requests</div>
                        <div className="font-semibold tabular-nums text-sm">
                          {svc.totalRequests.toLocaleString()}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-ink-500">Success</div>
                        <div
                          className={`font-semibold tabular-nums text-sm ${
                            svc.totalRequests === 0
                              ? 'text-ink-400'
                              : svc.successRate >= 95
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : svc.successRate >= 85
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {svc.totalRequests > 0 ? `${svc.successRate}%` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-ink-500">Avg / P95</div>
                        <div className="font-semibold tabular-nums text-[11px] leading-tight mt-0.5">
                          {formatLatency(svc.avgLatencyMs)}
                        </div>
                        <div className="text-[9px] text-ink-500 tabular-nums">
                          p95 {formatLatency(svc.p95LatencyMs)}
                        </div>
                      </div>
                    </div>

                    {svc.lastError ? (
                      <div
                        className="text-[10px] text-red-700 dark:text-red-300 bg-red-50/70 dark:bg-red-950/30 px-2 py-1 r-control truncate"
                        title={svc.lastError}
                      >
                        {svc.lastError}
                      </div>
                    ) : (
                      <div className="text-[10px] text-ink-500 dark:text-ink-400">
                        {svc.lastRequestAt
                          ? `Last call ${formatTimeAgo(svc.lastRequestAt)}${
                              failedCount > 0 ? ` · ${failedCount} failed` : ''
                            }`
                          : `No calls in ${data.windowLabel}`}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-paper-200/70 dark:border-ink-800/70">
                    <button
                      type="button"
                      onClick={() => {
                        setServiceFilter((cur) => (cur === svc.serviceKey ? 'all' : svc.serviceKey));
                        setModelFilter('all');
                        setRecentPage(1);
                      }}
                      className={`text-[11px] font-medium hover:underline ${
                        isSelected
                          ? 'text-accent-700 dark:text-emerald-300'
                          : 'text-ink-700 dark:text-paper-200'
                      }`}
                    >
                      {isSelected ? 'Showing logs ✓' : 'Filter logs'}
                    </button>
                    {onNavigateSection && (
                      <button
                        type="button"
                        onClick={() => onNavigateSection(svc.configSection)}
                        className="inline-flex items-center gap-1 text-[11px] text-ink-500 hover:text-ink-900 dark:hover:text-paper-100"
                      >
                        <Settings className="w-3 h-3" />
                        <span>Configure</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Voice Provider Credits & Limits (Gemini, Fish Audio, ElevenLabs) */}
      <VoiceCreditsCard
        onConfigure={onNavigateSection ? () => onNavigateSection('transcription') : undefined}
      />

      {/* Model Health Table */}
      <section className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
              Model Health &amp; Selector Visibility
            </h2>
            <p className="text-[11px] text-ink-500 dark:text-ink-400">
              Disable misbehaving or silent-empty models in 1 click to hide them from workspace users.
            </p>
          </div>
          <div className="relative w-full sm:w-52">
            <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={modelQuery}
              onChange={(e) => {
                setModelQuery(e.target.value);
                setModelPage(1);
              }}
              placeholder="Filter models..."
              aria-label="Filter models in health table"
              className="w-full h-7 pl-7 pr-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-[11px] focus:outline-none focus:border-accent-600"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left border-collapse">
            <thead>
              <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 text-[10px] uppercase tracking-wider text-ink-500">
                <th className="py-2 px-4 font-semibold w-[26%]">Model</th>
                <th className="py-2 px-2.5 font-semibold w-[12%]">Status</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[10%]">Requests</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[9%]">Success</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[12%]">Avg / P95</th>
                <th className="py-2 px-2.5 font-semibold w-[24%]">Last Error</th>
                <th className="py-2 px-3 font-semibold text-right w-[7%]">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800/70">
              {!data || pagedModels.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-4 text-center text-ink-500">
                    {loading ? 'Loading models…' : 'No matching models found.'}
                  </td>
                </tr>
              ) : (
                pagedModels.map((m) => {
                  const actionItems: DropdownMenuItem[] = [
                    ...(m.configured
                      ? [
                          {
                            id: 'toggle',
                            label: m.disabled ? 'Re-enable in selector' : 'Disable & hide in selector',
                            description: m.disabled
                              ? 'Make this model visible to workspace users again'
                              : 'Hide this model from workspace model picker',
                            icon: m.disabled ? (
                              <Eye className="w-3.5 h-3.5" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5" />
                            ),
                            danger: !m.disabled,
                            disabled: togglingModelId === m.modelId,
                            onClick: () => void handleToggleModel(m),
                          } as DropdownMenuItem,
                        ]
                      : []),
                    {
                      id: 'filter-logs',
                      label:
                        modelFilter === m.modelId
                          ? 'Clear recent logs filter'
                          : 'Filter recent logs by model',
                      icon: <Filter className="w-3.5 h-3.5" />,
                      dividerBefore: m.configured,
                      onClick: () => {
                        setModelFilter((cur) => {
                          const next = cur === m.modelId ? 'all' : m.modelId;
                          if (next !== 'all') setServiceFilter('llm');
                          return next;
                        });
                        setRecentPage(1);
                      },
                    },
                  ];

                  return (
                    <tr
                      key={m.modelId}
                      className={`hover:bg-paper-50/60 dark:hover:bg-ink-950/40 ${
                        m.disabled ? 'opacity-65' : ''
                      }`}
                    >
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2 min-w-0">
                          {m.logo ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={m.logo}
                              alt=""
                              className="w-5 h-5 rounded object-contain shrink-0"
                            />
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => {
                                  setModelFilter((cur) => {
                                    const next = cur === m.modelId ? 'all' : m.modelId;
                                    if (next !== 'all') setServiceFilter('llm');
                                    return next;
                                  });
                                  setRecentPage(1);
                                }}
                                className="font-semibold hover:underline text-left truncate max-w-full"
                                title="Click to filter recent requests by this model"
                              >
                                {m.displayName || m.modelId}
                              </button>
                              {m.isDefault && (
                                <span className="r-tag px-1.5 py-0.5 text-[9px] font-medium bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 shrink-0">
                                  Default
                                </span>
                              )}
                              {m.disabled && (
                                <span className="r-tag px-1.5 py-0.5 text-[9px] font-medium bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-300 shrink-0">
                                  Hidden
                                </span>
                              )}
                            </div>
                            {m.displayName && (
                              <div
                                className="text-[10px] font-mono text-ink-500 truncate"
                                title={m.modelId}
                              >
                                {m.modelId}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        {m.health === 'failing' ? (
                          <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-medium bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            Failing
                          </span>
                        ) : m.health === 'degraded' ? (
                          <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            Degraded
                          </span>
                        ) : m.health === 'healthy' ? (
                          <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            Healthy
                          </span>
                        ) : (
                          <span className="r-tag px-2 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500">
                            Idle
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">
                        <div className="font-medium">{m.totalRequests.toLocaleString()}</div>
                        {(m.emptyCount > 0 || m.errorCount + m.timeoutCount > 0) && (
                          <div className="text-[10px] text-ink-500 truncate">
                            {m.emptyCount > 0 ? `${m.emptyCount} empty` : ''}
                            {m.emptyCount > 0 && m.errorCount + m.timeoutCount > 0 ? ' · ' : ''}
                            {m.errorCount + m.timeoutCount > 0
                              ? `${m.errorCount + m.timeoutCount} err`
                              : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums font-medium">
                        {m.totalRequests > 0 ? `${m.successRate}%` : '—'}
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums whitespace-nowrap">
                        <div>{formatLatency(m.avgLatencyMs)}</div>
                        <div className="text-[10px] text-ink-500">
                          p95 {formatLatency(m.p95LatencyMs)}
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5">
                        {m.lastError ? (
                          <div
                            className="text-[11px] text-red-700 dark:text-red-300 truncate"
                            title={m.lastError}
                          >
                            {m.lastError}
                          </div>
                        ) : (
                          <span className="text-ink-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {togglingModelId === m.modelId ? (
                          <span className="inline-flex h-7 w-7 items-center justify-center text-ink-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          </span>
                        ) : (
                          <DropdownMenu
                            align="right"
                            widthClass="w-56"
                            ariaLabel={`Actions for ${m.displayName || m.modelId}`}
                            items={actionItems}
                            trigger={
                              <span
                                className="inline-flex h-7 w-7 items-center justify-center r-control border border-paper-300/80 dark:border-ink-700/80 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-ink-600 dark:text-paper-300 transition-colors"
                                title="Model actions"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </span>
                            }
                          />
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={safeModelPage}
          totalPages={modelTotalPages}
          total={filteredModels.length}
          pageSize={modelPageSize}
          pageSizeOptions={[
            { value: '10', label: '10 / page' },
            { value: '25', label: '25 / page' },
            { value: '50', label: '50 / page' },
          ]}
          onPageChange={setModelPage}
          onPageSizeChange={(size) => {
            setModelPageSize(size);
            setModelPage(1);
          }}
          itemLabel="models"
        />
      </section>

      {/* User Usage & Abuse Leaderboard */}
      <section className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
              User AI Usage &amp; Abuse Watch
            </h2>
            <p className="text-[11px] text-ink-500 dark:text-ink-400">
              Ranked by request volume ({data?.windowLabel || 'last 24 hours'}). Flag heavy or suspicious accounts with a fair-use warning email or temporarily revoke AI access.
            </p>
          </div>
          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={userQueryInput}
              onChange={(e) => setUserQueryInput(e.target.value)}
              placeholder="Search user name or email..."
              aria-label="Search users in usage leaderboard"
              className="w-full h-7 pl-7 pr-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-[11px] focus:outline-none focus:border-accent-600"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left border-collapse">
            <thead>
              <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 text-[10px] uppercase tracking-wider text-ink-500">
                <th className="py-2 px-4 font-semibold w-[28%]">User</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[10%]">Requests</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[10%]">Success</th>
                <th className="py-2 px-2.5 font-semibold w-[21%]">Top Model</th>
                <th className="py-2 px-2.5 font-semibold w-[14%]">Last Request</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[10%]">Warnings</th>
                <th className="py-2 px-3 font-semibold text-right w-[7%]">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800/70">
              {!data || data.users.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-4 text-center text-ink-500">
                    {loading
                      ? 'Loading usage leaderboard…'
                      : 'No user AI requests recorded in this time range yet.'}
                  </td>
                </tr>
              ) : (
                data.users.map((u) => {
                  const aiBlocked = u.disabledServices.includes('ai');
                  const userActionItems: DropdownMenuItem[] = [
                    {
                      id: 'warn',
                      label: 'Send fair-use warning email',
                      icon: <Flag className="w-3.5 h-3.5" />,
                      onClick: () => {
                        setWarnTarget(u);
                        setWarnReason(WARNING_REASONS[0].value);
                        setWarnMessage('');
                      },
                    },
                    ...(u.role !== 'owner'
                      ? [
                          {
                            id: 'toggle-ai',
                            label: aiBlocked ? 'Restore AI access' : 'Block AI access',
                            icon: aiBlocked ? (
                              <UserCheck className="w-3.5 h-3.5" />
                            ) : (
                              <Ban className="w-3.5 h-3.5" />
                            ),
                            danger: !aiBlocked,
                            disabled: togglingUserId === u.userId,
                            onClick: () => void handleToggleUserAiService(u),
                          } as DropdownMenuItem,
                        ]
                      : []),
                    {
                      id: 'filter-user',
                      label:
                        userFilter?.id === u.userId
                          ? 'Clear recent logs filter'
                          : 'Filter recent logs by user',
                      icon: <Filter className="w-3.5 h-3.5" />,
                      dividerBefore: true,
                      onClick: () => {
                        setUserFilter((cur) =>
                          cur?.id === u.userId ? null : { id: u.userId, label: u.email }
                        );
                        setRecentPage(1);
                      },
                    },
                  ];

                  return (
                    <tr
                      key={u.userId}
                      className="hover:bg-paper-50/60 dark:hover:bg-ink-950/40"
                    >
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              setUserFilter((cur) =>
                                cur?.id === u.userId ? null : { id: u.userId, label: u.email }
                              );
                              setRecentPage(1);
                            }}
                            className="font-semibold hover:underline text-left truncate max-w-full"
                            title="Click to filter recent requests by this user"
                          >
                            {u.name}
                          </button>
                          {aiBlocked && (
                            <span className="r-tag px-1.5 py-0.5 text-[9px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 shrink-0">
                              AI Revoked
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-ink-500 truncate" title={u.email}>
                          {u.email}
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums font-semibold">
                        {u.totalRequests.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">
                        {u.successRate}%
                      </td>
                      <td className="py-2.5 px-2.5 truncate" title={u.topModelId}>
                        {u.topModelLabel || '—'}
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap text-ink-500">
                        {formatTimeAgo(u.lastRequestAt)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">
                        {u.warningsSent > 0 ? (
                          <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300">
                            {u.warningsSent}
                          </span>
                        ) : (
                          <span className="text-ink-400">0</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {togglingUserId === u.userId ? (
                          <span className="inline-flex h-7 w-7 items-center justify-center text-ink-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          </span>
                        ) : (
                          <DropdownMenu
                            align="right"
                            widthClass="w-56"
                            ariaLabel={`Actions for ${u.email}`}
                            items={userActionItems}
                            trigger={
                              <span
                                className="inline-flex h-7 w-7 items-center justify-center r-control border border-paper-300/80 dark:border-ink-700/80 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-ink-600 dark:text-paper-300 transition-colors"
                                title="User actions"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </span>
                            }
                          />
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {data?.usersPagination && (
          <PaginationBar
            page={data.usersPagination.page}
            totalPages={data.usersPagination.totalPages}
            total={data.usersPagination.total}
            pageSize={userPageSize}
            pageSizeOptions={[
              { value: '10', label: '10 / page' },
              { value: '25', label: '25 / page' },
              { value: '50', label: '50 / page' },
            ]}
            onPageChange={setUserPage}
            onPageSizeChange={(size) => {
              setUserPageSize(size);
              setUserPage(1);
            }}
            itemLabel="users"
            loading={loading}
          />
        )}
      </section>

      {/* Recent Requests Feed */}
      <section className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Recent AI Requests</h2>
            {userFilter && (
              <div className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-accent-700 dark:text-emerald-300">
                <span>Filtered to user: {userFilter.label}</span>
                <button
                  type="button"
                  onClick={() => {
                    setUserFilter(null);
                    setRecentPage(1);
                  }}
                  className="underline hover:no-underline"
                >
                  Clear
                </button>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CustomSelect
              ariaLabel="Filter by service"
              size="sm"
              align="right"
              value={serviceFilter}
              onChange={(v) => {
                setServiceFilter(v);
                if (v !== 'all' && v !== 'llm') setModelFilter('all');
                setRecentPage(1);
              }}
              options={[
                { value: 'all', label: 'All services' },
                { value: 'llm', label: 'LLM / Chat models' },
                { value: 'tts', label: 'Voice / TTS (Gemini, Fish, ElevenLabs)' },
                { value: 'web_search', label: 'Web Search (Serper)' },
                { value: 'web_fetch', label: 'Web Page Reader' },
                { value: 'transcription', label: 'Live Transcription' },
              ]}
            />
            <CustomSelect
              ariaLabel="Filter by model"
              size="sm"
              align="right"
              value={modelFilter}
              onChange={(v) => {
                setModelFilter(v);
                if (v !== 'all') setServiceFilter('llm');
                setRecentPage(1);
              }}
              options={modelFilterOptions}
            />
            <CustomSelect
              ariaLabel="Filter by outcome"
              size="sm"
              align="right"
              value={outcomeFilter}
              onChange={(v) => {
                setOutcomeFilter(v);
                setRecentPage(1);
              }}
              options={[
                { value: 'all', label: 'All outcomes' },
                { value: 'ok', label: 'Succeeded' },
                { value: 'empty', label: 'Empty response' },
                { value: 'error', label: 'Error' },
                { value: 'timeout', label: 'Timeout' },
              ]}
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left border-collapse">
            <thead>
              <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 text-[10px] uppercase tracking-wider text-ink-500">
                <th className="py-2 px-4 font-semibold w-[9%]">Time</th>
                <th className="py-2 px-2.5 font-semibold w-[14%]">User</th>
                <th className="py-2 px-2.5 font-semibold w-[13%]">Feature</th>
                <th className="py-2 px-2.5 font-semibold w-[22%]">Model</th>
                <th className="py-2 px-2.5 font-semibold w-[10%]">Outcome</th>
                <th className="py-2 px-2.5 font-semibold text-right w-[9%]">Latency</th>
                <th className="py-2 px-4 font-semibold w-[23%]">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800/70">
              {!data || data.recent.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-4 text-center text-ink-500">
                    {loading ? 'Loading recent requests…' : 'No matching AI requests found.'}
                  </td>
                </tr>
              ) : (
                data.recent.map((r) => (
                  <tr key={r.id} className="hover:bg-paper-50/60 dark:hover:bg-ink-950/40">
                    <td className="py-2 px-4 whitespace-nowrap text-ink-500">
                      {formatTimeAgo(r.createdAt)}
                    </td>
                    <td className="py-2 px-3 max-w-[160px] truncate" title={r.userEmail}>
                      {r.userName}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {(() => {
                        const badge = featureBadgeInfo(r.feature);
                        return (
                          <span className={`r-tag px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}>
                            {badge.label}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="py-2 px-3 max-w-[180px] truncate" title={r.modelId}>
                      {r.modelLabel}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`r-tag px-1.5 py-0.5 text-[10px] font-medium ${
                          r.outcome === 'ok'
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                            : r.outcome === 'empty'
                            ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                            : 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {r.outcome === 'ok'
                          ? 'OK'
                          : r.outcome === 'empty'
                          ? 'Empty'
                          : r.outcome === 'timeout'
                          ? 'Timeout'
                          : r.httpStatus
                          ? `HTTP ${r.httpStatus}`
                          : 'Error'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">
                      {formatLatency(r.latencyMs)}
                    </td>
                    <td
                      className="py-2 px-4 max-w-[240px] truncate text-[11px] text-ink-500"
                      title={r.errorSummary}
                    >
                      {r.errorSummary || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {data?.recentPagination && (
          <PaginationBar
            page={data.recentPagination.page}
            totalPages={data.recentPagination.totalPages}
            total={data.recentPagination.total}
            pageSize={recentPageSize}
            pageSizeOptions={[
              { value: '10', label: '10 / page' },
              { value: '25', label: '25 / page' },
              { value: '50', label: '50 / page' },
              { value: '100', label: '100 / page' },
            ]}
            onPageChange={setRecentPage}
            onPageSizeChange={(size) => {
              setRecentPageSize(size);
              setRecentPage(1);
            }}
            itemLabel="requests"
            loading={loading}
          />
        )}
      </section>

      {/* Fair-Use Warning Email Modal */}
      <Modal
        open={Boolean(warnTarget)}
        onClose={() => !sendingWarn && setWarnTarget(null)}
        busy={sendingWarn}
        className="max-w-md"
        title={
          <span className="inline-flex items-center gap-2">
            <Flag className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            Send Fair-Use Warning Email
          </span>
        }
      >
        {warnTarget && (
          <form onSubmit={handleSendWarning} className="p-5 space-y-3.5 text-xs">
            <div className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 space-y-0.5">
              <div className="font-semibold">{warnTarget.name}</div>
              <div className="text-[11px] text-ink-500">{warnTarget.email}</div>
              <div className="text-[10px] text-ink-500 pt-1">
                {warnTarget.totalRequests.toLocaleString()} AI requests in {data?.windowLabel || 'last 24 hours'} · {warnTarget.warningsSent} prior warning{warnTarget.warningsSent === 1 ? '' : 's'}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium">Warning Reason</label>
              <CustomSelect
                ariaLabel="Warning reason"
                size="md"
                fullWidth
                value={warnReason}
                onChange={setWarnReason}
                options={WARNING_REASONS}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="warn-usage-message" className="block text-[11px] font-medium">
                Additional Note <span className="font-normal text-ink-500">(optional)</span>
              </label>
              <textarea
                id="warn-usage-message"
                rows={3}
                maxLength={1500}
                value={warnMessage}
                onChange={(e) => setWarnMessage(e.target.value)}
                placeholder="Add any specific guidance or follow-up details for this user..."
                className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={sendingWarn}
                onClick={() => setWarnTarget(null)}
                className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingWarn}
                className="h-8 px-3.5 r-control bg-amber-600 hover:bg-amber-700 text-white font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                {sendingWarn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Send Warning Email</span>
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
