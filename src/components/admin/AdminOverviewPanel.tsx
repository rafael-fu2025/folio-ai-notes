'use client';

import { useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Bug,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  Globe,
  History,
  Lightbulb,
  Loader2,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  RefreshCw,
  Shield,
  Users,
  AlertTriangle,
} from 'lucide-react';
import type { AiConfig } from '@/lib/types';
import type { AdminSection } from '@/lib/workspaceRoutes';

export interface OverviewStats {
  totalUsers: number;
  totalNotes: number;
  totalNotebooks: number;
  totalChunks: number;
  totalEmbeddings: number;
  totalAttachments: number;
  totalAudioRecordings: number;
  totalCalendarEvents: number;
  totalRecipes: number;
}

export interface OverviewInsights {
  ai24h: {
    totalRequests: number;
    llmRequests: number;
    ttsRequests: number;
    webSearchRequests: number;
    transcriptionRequests: number;
    okCount: number;
    errorCount: number;
    successRate: number;
    avgLatencyMs: number | null;
  };
  traffic: {
    uniqueVisitors24h: number;
    views24h: number;
    uniqueVisitors7d: number;
    views7d: number;
    topLocation: string;
  };
  feedback: {
    newCount: number;
    openCount: number;
    totalCount: number;
    recent: Array<{
      id: string;
      kind: 'feature' | 'feedback' | 'bug';
      title: string;
      status: string;
      senderName: string;
      createdAt: number;
    }>;
  };
  dailyTrend: Array<{
    date: string;
    aiRequests: number;
    uniqueVisitors: number;
  }>;
  recentAudit: Array<{
    id: string;
    actorName: string;
    action: string;
    targetType: string;
    createdAt: number;
  }>;
  activeSessions: number;
  activeUsers7d: number;
  totalFlashcards: number;
  totalAudioOverviews: number;
  oauthGoogleConfigured: boolean;
  oauthGithubConfigured: boolean;
  turnstileConfigured: boolean;
}

interface Props {
  stats: OverviewStats;
  insights: OverviewInsights | null;
  savedAi: AiConfig;
  transcription: {
    configured: boolean;
    keyCount: number;
    geminiModel: string;
    geminiTtsModel: string;
    geminiVoice: string;
    hasFishApiKey?: boolean;
    hasElevenlabsApiKey?: boolean;
  };
  webSearch: {
    configured: boolean;
    keyCount: number;
    source: 'admin' | 'env' | 'none';
    keyWarning: string | null;
  };
  email: {
    configured: boolean;
    host: string;
  };
  testing: boolean;
  testState: { ok: boolean; msg: string } | null;
  reindexing: boolean;
  reindexMsg: string | null;
  onTestConnection: () => void;
  onReindexAll: () => void;
  onRefresh: () => Promise<void>;
  onNavigateSection: (section: AdminSection) => void;
}

function formatLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

function formatShortDay(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function formatAuditAction(action: string): string {
  return action
    .replace(/[._]/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function AdminOverviewPanel({
  stats,
  insights,
  savedAi,
  transcription,
  webSearch,
  email,
  testing,
  testState,
  reindexing,
  reindexMsg,
  onTestConnection,
  onReindexAll,
  onRefresh,
  onNavigateSection,
}: Props) {
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const ai24 = insights?.ai24h;
  const traffic = insights?.traffic;
  const feedback = insights?.feedback;
  const trend = insights?.dailyTrend ?? [];
  const maxAi = Math.max(1, ...trend.map((d) => d.aiRequests));
  const maxVisitors = Math.max(1, ...trend.map((d) => d.uniqueVisitors));
  const totalTrendAi = trend.reduce((sum, d) => sum + d.aiRequests, 0);
  const totalTrendVisitors = trend.reduce((sum, d) => sum + d.uniqueVisitors, 0);

  const aiKeyCount = (savedAi.hasApiKey ? 1 : 0) + (savedAi.backupKeyCount ?? 0);
  const authMethods = [
    insights?.oauthGoogleConfigured ? 'Google' : null,
    insights?.oauthGithubConfigured ? 'GitHub' : null,
    insights?.turnstileConfigured ? 'Turnstile' : null,
  ].filter(Boolean) as string[];

  const services = [
    {
      label: 'Global AI Provider',
      icon: Cpu,
      ok: Boolean(savedAi.endpointUrl),
      warn: false,
      detail: savedAi.endpointUrl
        ? `${savedAi.modelDisplayName || savedAi.model || 'Model set'} · ${aiKeyCount} key${aiKeyCount === 1 ? '' : 's'}`
        : 'Endpoint not configured',
      section: 'ai' as AdminSection,
    },
    {
      label: 'Voice, TTS & Live Transcribe',
      icon: Mic,
      ok: Boolean(
        transcription.configured ||
          transcription.hasFishApiKey ||
          transcription.hasElevenlabsApiKey
      ),
      warn: false,
      detail: [
        transcription.configured
          ? `Gemini (${transcription.geminiVoice}, ${transcription.keyCount} key${transcription.keyCount === 1 ? '' : 's'})`
          : null,
        transcription.hasFishApiKey ? 'Fish Audio' : null,
        transcription.hasElevenlabsApiKey ? 'ElevenLabs' : null,
      ]
        .filter(Boolean)
        .join(' + ') || 'Add a Gemini, Fish Audio, or ElevenLabs key',
      section: 'transcription' as AdminSection,
    },
    {
      label: 'Web Search (Serper)',
      icon: Globe,
      ok: webSearch.configured && !webSearch.keyWarning,
      warn: Boolean(webSearch.keyWarning),
      detail: webSearch.keyWarning
        ? 'Check key format warning'
        : webSearch.configured
        ? `${webSearch.keyCount} key${webSearch.keyCount === 1 ? '' : 's'} (${webSearch.source})`
        : 'Optional — not configured',
      section: 'websearch' as AdminSection,
    },
    {
      label: 'Email / SMTP',
      icon: Mail,
      ok: email.configured,
      warn: false,
      detail: email.configured ? email.host || 'SMTP ready' : 'Configure SMTP env vars',
      section: 'email' as AdminSection,
    },
    {
      label: 'OAuth & Bot Protection',
      icon: Shield,
      ok: authMethods.length > 0,
      warn: false,
      detail: authMethods.length > 0 ? authMethods.join(' · ') : 'Password login only',
      section: 'system' as AdminSection,
    },
  ];

  const configuredCount = services.filter((s) => s.ok).length;

  return (
    <div className="max-w-6xl space-y-5 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">System Overview</h1>
          <p className="text-xs text-ink-500 dark:text-ink-400">
            Live AI &amp; API health, visitor traffic, user feedback, and workspace capacity across Folio.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('monitoring')}
            className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Activity className="w-3.5 h-3.5" aria-hidden="true" />
            <span>AI Monitoring</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('ai')}
            className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Configure Global AI</span>
          </button>
        </div>
      </div>

      {/* Top KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigateSection('monitoring')}
          className="text-left p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:border-paper-300 dark:hover:border-ink-700 transition-colors space-y-1.5 group"
        >
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>AI &amp; API Requests (24h)</span>
            <Activity className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums">
              {ai24 ? ai24.totalRequests.toLocaleString() : '—'}
            </span>
            {ai24 && ai24.totalRequests > 0 ? (
              <span
                className={`r-tag px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                  ai24.successRate >= 95
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                    : ai24.successRate >= 85
                    ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                    : 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                }`}
              >
                {ai24.successRate}% ok
              </span>
            ) : (
              <span className="text-[10px] text-ink-400">Idle</span>
            )}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
            {ai24
              ? `${ai24.llmRequests} LLM · ${ai24.ttsRequests} TTS · ${ai24.webSearchRequests} Web · avg ${formatLatency(ai24.avgLatencyMs)}`
              : 'Loading telemetry…'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateSection('traffic')}
          className="text-left p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:border-paper-300 dark:hover:border-ink-700 transition-colors space-y-1.5 group"
        >
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Unique Visitors (24h)</span>
            <Globe className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums">
              {traffic ? traffic.uniqueVisitors24h.toLocaleString() : '—'}
            </span>
            {traffic && (
              <span className="text-[10px] text-ink-500 dark:text-ink-400 tabular-nums">
                {traffic.views24h.toLocaleString()} views
              </span>
            )}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
            {traffic
              ? `7d: ${traffic.uniqueVisitors7d.toLocaleString()} unique${
                  traffic.topLocation ? ` · Top: ${traffic.topLocation}` : ''
                }`
              : 'Loading traffic…'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateSection('users')}
          className="text-left p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:border-paper-300 dark:hover:border-ink-700 transition-colors space-y-1.5 group"
        >
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Registered Accounts</span>
            <Users className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums">
              {stats.totalUsers.toLocaleString()}
            </span>
            {insights && (
              <span className="text-[10px] text-ink-500 dark:text-ink-400 tabular-nums">
                {insights.activeSessions} session{insights.activeSessions === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
            {insights
              ? `${insights.activeUsers7d} active in last 7 days`
              : 'Managed centrally'}
          </div>
        </button>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
            <span>Workspace Knowledge</span>
            <FileText className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums">
              {stats.totalNotes.toLocaleString()}
            </span>
            <span className="text-[10px] text-ink-500 dark:text-ink-400 tabular-nums">
              {stats.totalNotebooks} notebook{stats.totalNotebooks === 1 ? '' : 's'}
            </span>
          </div>
          <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
            {stats.totalChunks.toLocaleString()} search chunks ·{' '}
            {insights ? `${insights.totalFlashcards} cards · ${insights.totalAudioOverviews} audio` : `${stats.totalEmbeddings} vectors`}
          </div>
        </div>
      </div>

      {/* Middle Row: 7-Day Activity Pulse + Service Readiness */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-7 p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <BarChart3 className="w-4 h-4 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                7-Day Activity Pulse
              </h2>
              <p className="text-[11px] text-ink-500 dark:text-ink-400">
                Daily AI &amp; external API calls alongside unique site visitors (UTC).
              </p>
            </div>
            <div className="flex items-center gap-3 text-[10px] text-ink-600 dark:text-ink-300">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-accent-600 dark:bg-emerald-500 inline-block" />
                <span>AI Calls ({totalTrendAi.toLocaleString()})</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-sky-500/80 dark:bg-sky-400/80 inline-block" />
                <span>Visitors ({totalTrendVisitors.toLocaleString()})</span>
              </span>
            </div>
          </div>

          {trend.length === 0 ? (
            <div className="h-36 flex items-center justify-center text-ink-400 text-[11px]">
              No activity recorded in the last 7 days yet.
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-2 items-end h-36 pt-3">
              {trend.map((day) => {
                const aiPct = day.aiRequests > 0 ? Math.max(8, Math.round((day.aiRequests / maxAi) * 100)) : 3;
                const visPct =
                  day.uniqueVisitors > 0 ? Math.max(8, Math.round((day.uniqueVisitors / maxVisitors) * 100)) : 3;
                return (
                  <div key={day.date} className="flex flex-col items-center gap-1.5 h-full">
                    <div
                      className="w-full flex-1 flex items-end justify-center gap-1 px-1"
                      title={`${formatShortDay(day.date)}: ${day.aiRequests} AI requests, ${day.uniqueVisitors} unique visitors`}
                    >
                      <div
                        className={`w-3.5 rounded-t transition-all ${
                          day.aiRequests > 0
                            ? 'bg-accent-600 dark:bg-emerald-500'
                            : 'bg-paper-200 dark:bg-ink-800'
                        }`}
                        style={{ height: `${aiPct}%` }}
                      />
                      <div
                        className={`w-3.5 rounded-t transition-all ${
                          day.uniqueVisitors > 0
                            ? 'bg-sky-500/85 dark:bg-sky-400/85'
                            : 'bg-paper-200 dark:bg-ink-800'
                        }`}
                        style={{ height: `${visPct}%` }}
                      />
                    </div>
                    <div className="text-[10px] text-ink-500 dark:text-ink-400 tabular-nums whitespace-nowrap">
                      {formatShortDay(day.date)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="pt-2.5 border-t border-paper-200/70 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="text-ink-500 dark:text-ink-400">
              {ai24 && ai24.errorCount > 0 ? (
                <span className="text-amber-700 dark:text-amber-300">
                  {ai24.errorCount} failed/empty AI call{ai24.errorCount === 1 ? '' : 's'} in last 24h
                </span>
              ) : (
                <span>Zero AI errors in the last 24 hours</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigateSection('monitoring')}
                className="font-medium text-accent-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
              >
                <span>Inspect APIs</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onNavigateSection('traffic')}
                className="font-medium text-sky-700 dark:text-sky-400 hover:underline inline-flex items-center gap-0.5"
              >
                <span>Traffic</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        </section>

        <section className="lg:col-span-5 p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Service Readiness</h2>
              <p className="text-[11px] text-ink-500 dark:text-ink-400">
                {configuredCount} of {services.length} core integrations active
              </p>
            </div>
            <span
              className={`r-tag px-2 py-0.5 text-[10px] font-medium ${
                configuredCount === services.length
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                  : 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300'
              }`}
            >
              {configuredCount}/{services.length} ready
            </span>
          </div>

          <div className="divide-y divide-paper-200/70 dark:divide-ink-800">
            {services.map((svc) => {
              const Icon = svc.icon;
              return (
                <button
                  key={svc.label}
                  type="button"
                  onClick={() => onNavigateSection(svc.section)}
                  className="w-full py-2.5 flex items-center justify-between gap-2 text-left hover:bg-paper-50/70 dark:hover:bg-ink-950/40 -mx-2 px-2 rounded transition-colors group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-md bg-paper-100 dark:bg-ink-800 flex items-center justify-center shrink-0">
                      <Icon className="w-3.5 h-3.5 text-ink-700 dark:text-paper-200" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium text-ink-900 dark:text-paper-100 truncate">
                        {svc.label}
                      </div>
                      <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
                        {svc.detail}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {svc.warn ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-label="Warning" />
                    ) : svc.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-label="Configured" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-paper-400 dark:bg-ink-600" aria-label="Not configured" />
                    )}
                    <ArrowUpRight className="w-3.5 h-3.5 text-ink-400 group-hover:text-ink-900 dark:group-hover:text-paper-100 transition-colors" />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Third Row: Global AI Status & Quick Actions + User Feedback Inbox */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Global AI Status &amp; Maintenance</h2>
            <span
              className={`r-tag px-2 py-0.5 text-[10px] font-medium ${
                savedAi.endpointUrl
                  ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
              }`}
            >
              {savedAi.endpointUrl ? 'Active for All Users' : 'Setup Needed'}
            </span>
          </div>
          <p className="text-xs text-ink-600 dark:text-paper-200 leading-relaxed">
            Every workspace account automatically uses the AI provider configured here. Individual accounts cannot view your API key or modify endpoint settings.
          </p>
          <div className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-[11px] font-mono space-y-1">
            <div className="truncate">
              <span className="text-ink-500 dark:text-ink-400">Endpoint: </span>
              <span>{savedAi.endpointUrl || 'Not set'}</span>
            </div>
            <div className="truncate">
              <span className="text-ink-500 dark:text-ink-400">Model: </span>
              <span>
                {savedAi.modelDisplayName
                  ? `${savedAi.modelDisplayName}${savedAi.model ? ` (${savedAi.model})` : ''}`
                  : savedAi.model || 'Not set'}
              </span>
            </div>
            <div className="truncate">
              <span className="text-ink-500 dark:text-ink-400">Keys: </span>
              <span>
                {savedAi.hasApiKey
                  ? `Primary stored${savedAi.apiKeyHint ? ` (${savedAi.apiKeyHint})` : ''}`
                  : 'No primary key'}
                {(savedAi.backupKeyCount ?? 0) > 0
                  ? ` · ${savedAi.backupKeyCount} backup${savedAi.backupKeyCount === 1 ? '' : 's'} stored`
                  : ''}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={onTestConnection}
              disabled={testing}
              aria-busy={testing}
              className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>{testing ? 'Testing' : 'Test Connection'}</span>
            </button>
            <button
              type="button"
              onClick={onReindexAll}
              disabled={reindexing}
              aria-busy={reindexing}
              className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {reindexing && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>{reindexing ? 'Indexing' : 'Re-index All Workspaces'}</span>
            </button>
          </div>
          {testState && (
            <div
              role={testState.ok ? 'status' : 'alert'}
              className={`p-2.5 r-control border text-[11px] ${
                testState.ok
                  ? 'border-accent-600/30 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-emerald-300'
                  : 'border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
              }`}
            >
              {testState.msg}
            </div>
          )}
          {reindexMsg && (
            <div
              role="status"
              className="p-2.5 r-control border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] text-ink-600 dark:text-paper-300"
            >
              {reindexMsg}
            </div>
          )}
        </section>

        <section className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 flex flex-col justify-between gap-3">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <MessageSquarePlus className="w-4 h-4 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  Feedback &amp; Feature Requests
                </h2>
                {feedback && feedback.newCount > 0 && (
                  <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                    {feedback.newCount} new
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => onNavigateSection('feedback')}
                className="text-[11px] font-medium text-accent-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
              >
                <span>Open inbox</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
            </div>

            {!feedback || feedback.recent.length === 0 ? (
              <div className="py-8 text-center text-ink-500 dark:text-ink-400 bg-paper-50/60 dark:bg-ink-950/40 r-control border border-dashed border-paper-200 dark:border-ink-800">
                No open feedback or feature requests right now.
              </div>
            ) : (
              <div className="divide-y divide-paper-200/70 dark:divide-ink-800">
                {feedback.recent.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigateSection('feedback')}
                    className="w-full py-2.5 flex items-start justify-between gap-2 text-left hover:bg-paper-50/70 dark:hover:bg-ink-950/40 -mx-2 px-2 rounded transition-colors"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        {item.kind === 'feature' ? (
                          <Lightbulb className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                        ) : item.kind === 'bug' ? (
                          <Bug className="w-3 h-3 text-red-600 dark:text-red-400 shrink-0" />
                        ) : (
                          <MessageSquare className="w-3 h-3 text-sky-600 dark:text-sky-400 shrink-0" />
                        )}
                        <span className="font-medium text-ink-900 dark:text-paper-100 truncate">
                          {item.title}
                        </span>
                      </div>
                      <div className="text-[10px] text-ink-500 dark:text-ink-400">
                        {item.senderName} · {formatRelativeTime(item.createdAt)}
                      </div>
                    </div>
                    <span className="r-tag px-1.5 py-0.5 text-[10px] capitalize bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300 shrink-0">
                      {item.status.replace('_', ' ')}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {feedback && (
            <div className="pt-2.5 border-t border-paper-200/70 dark:border-ink-800 flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
              <span>{feedback.openCount} open · {feedback.totalCount} total submissions</span>
              <span>Submitted via login header dialog</span>
            </div>
          )}
        </section>
      </div>

      {/* Bottom Row: Recent Admin Audit Activity + Storage & Content Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold flex items-center gap-1.5">
              <History className="w-4 h-4 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
              Recent Admin Activity
            </h2>
            <button
              type="button"
              onClick={() => onNavigateSection('audit')}
              className="text-[11px] font-medium text-accent-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
            >
              <span>Full audit log</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>

          {!insights || insights.recentAudit.length === 0 ? (
            <div className="py-6 text-center text-ink-500 dark:text-ink-400 bg-paper-50/60 dark:bg-ink-950/40 r-control border border-dashed border-paper-200 dark:border-ink-800">
              No recent administrative events logged yet.
            </div>
          ) : (
            <div className="divide-y divide-paper-200/70 dark:divide-ink-800">
              {insights.recentAudit.map((entry) => (
                <div key={entry.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-ink-900 dark:text-paper-100 truncate">
                      {formatAuditAction(entry.action)}
                    </div>
                    <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
                      {entry.actorName}
                      {entry.targetType ? ` · ${entry.targetType}` : ''}
                    </div>
                  </div>
                  <span className="text-[10px] text-ink-500 dark:text-ink-400 whitespace-nowrap tabular-nums">
                    {formatRelativeTime(entry.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold flex items-center gap-1.5">
              <Database className="w-4 h-4 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
              Storage &amp; Content Breakdown
            </h2>
            <span className="text-[10px] text-ink-500 dark:text-ink-400">
              Across all workspaces
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {[
              ['Notes', stats.totalNotes],
              ['Notebooks', stats.totalNotebooks],
              ['Search Chunks', stats.totalChunks],
              ['Vector Embeddings', stats.totalEmbeddings],
              ['Study Flashcards', insights?.totalFlashcards ?? 0],
              ['Audio Overviews', insights?.totalAudioOverviews ?? 0],
              ['Uploaded Attachments', stats.totalAttachments],
              ['Audio Recordings', stats.totalAudioRecordings],
              ['Calendar Events', stats.totalCalendarEvents],
              ['Saved AI Recipes', stats.totalRecipes],
            ].map(([label, val]) => (
              <div
                key={String(label)}
                className="px-3 py-2 r-control bg-paper-50/80 dark:bg-ink-950/60 border border-paper-200/80 dark:border-ink-800/80 flex items-center justify-between gap-2"
              >
                <span className="text-[11px] text-ink-600 dark:text-paper-300 truncate">{label}</span>
                <span className="font-semibold tabular-nums text-ink-900 dark:text-paper-100">
                  {Number(val).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
