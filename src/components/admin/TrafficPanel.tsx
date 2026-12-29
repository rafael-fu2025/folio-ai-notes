'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Laptop,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Smartphone,
  Tablet,
  Users,
  X,
} from 'lucide-react';
import { CustomSelect } from '@/components/ui/CustomSelect';

type TrafficRange = '24h' | '7d' | '30d' | '90d';

interface TrafficPayload {
  range: TrafficRange;
  summary: {
    totalVisits: number;
    uniqueVisitors: number;
    uniqueIps: number;
    signedInVisits: number;
    anonymousVisits: number;
    topLocation: string;
  };
  trend: Array<{ bucket: string; visits: number; uniqueVisitors: number }>;
  byCountry: Array<{ country: string; visits: number; uniqueVisitors: number }>;
  byCity: Array<{
    city: string;
    region: string;
    country: string;
    visits: number;
    uniqueVisitors: number;
  }>;
  byPage: Array<{ path: string; visits: number; uniqueVisitors: number }>;
  byReferrer: Array<{ referrer: string; visits: number }>;
  byDevice: { desktop: number; mobile: number; tablet: number };
  recent: {
    items: Array<{
      id: string;
      visitorHash: string;
      ipAddress: string;
      maskedIp: string;
      country: string;
      region: string;
      city: string;
      path: string;
      referrerHost: string;
      browser: string;
      os: string;
      deviceType: string;
      userEmail: string | null;
      userName: string | null;
      createdAt: number;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

interface TrafficPanelProps {
  onToast: (msg: string, ok?: boolean) => void;
}

const RANGE_OPTIONS: Array<{ value: TrafficRange; label: string }> = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
];

const regionFormatter =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

function formatCountryName(code: string): string {
  const clean = (code || '').trim().toUpperCase();
  if (!clean || clean === 'UNKNOWN') return 'Unknown';
  if (/^[A-Z]{2}$/.test(clean) && regionFormatter) {
    try {
      return regionFormatter.of(clean) || clean;
    } catch {
      return clean;
    }
  }
  return clean;
}

function formatLocationLabel(city: string, region: string, country: string): string {
  const parts: string[] = [];
  if (city && city !== 'Unknown') parts.push(city);
  if (region && region !== city) parts.push(region);
  if (country && country !== 'Unknown') parts.push(formatCountryName(country));
  return parts.length > 0 ? parts.join(', ') : 'Unknown location';
}

function formatRelativeOrDate(ms: number): string {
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

export function TrafficPanel({ onToast }: TrafficPanelProps) {
  const [range, setRange] = useState<TrafficRange>('7d');
  const [locationTab, setLocationTab] = useState<'cities' | 'countries'>('cities');
  const [countryFilter, setCountryFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [showFullIps, setShowFullIps] = useState(false);

  const [data, setData] = useState<TrafficPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 260);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadTraffic = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        range,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (countryFilter) qs.set('country', countryFilter);
      if (searchQuery) qs.set('q', searchQuery);

      const res = await fetch(`/api/admin/traffic?${qs.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json().catch(() => null)) as
        | (TrafficPayload & { error?: string })
        | null;
      if (!res.ok || !json) {
        setError(json?.error || 'Could not load visitor analytics.');
        return;
      }
      setData(json);
    } catch {
      setError('Network error while loading visitor analytics.');
    } finally {
      setLoading(false);
    }
  }, [range, page, pageSize, countryFilter, searchQuery]);

  useEffect(() => {
    void loadTraffic();
  }, [loadTraffic]);

  const maxTrendVisits = useMemo(() => {
    if (!data?.trend?.length) return 1;
    return Math.max(1, ...data.trend.map((b) => b.visits));
  }, [data]);

  const totalDevices = useMemo(() => {
    if (!data) return 0;
    return data.byDevice.desktop + data.byDevice.mobile + data.byDevice.tablet;
  }, [data]);

  const copyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      onToast('IP address copied');
    } catch {
      onToast('Could not copy IP address', false);
    }
  };

  const showingStart =
    data && data.recent.total > 0 ? (data.recent.page - 1) * data.recent.pageSize + 1 : 0;
  const showingEnd =
    data && data.recent.total > 0
      ? Math.min(data.recent.total, data.recent.page * data.recent.pageSize)
      : 0;

  return (
    <div className="space-y-5">
      {/* Header & controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink-950 dark:text-paper-50">
            Visitor Traffic &amp; Locations
          </h2>
          <p className="text-xs text-ink-500 dark:text-ink-400">
            Unique visitors, IP addresses, and city/country geolocation captured from live traffic (90-day retention).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-xs">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  setRange(opt.value);
                  setPage(1);
                }}
                className={`px-2.5 py-1 r-tag transition-colors ${
                  range === opt.value
                    ? 'bg-white dark:bg-ink-800 text-ink-950 dark:text-paper-50 font-medium shadow-sm'
                    : 'text-ink-500 hover:text-ink-900 dark:hover:text-paper-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowFullIps((v) => !v)}
            className={`h-8 px-2.5 r-control border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              showFullIps
                ? 'border-accent-600/40 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-emerald-300'
                : 'border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800'
            }`}
          >
            {showFullIps ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{showFullIps ? 'Mask IPs' : 'Show Full IPs'}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadTraffic()}
            disabled={loading}
            className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-xs font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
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

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Unique Visitors</span>
            <Users className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.summary.uniqueVisitors.toLocaleString() : '—'}
          </div>
          <div className="mt-1 text-[11px] text-ink-500">
            {data
              ? `${data.summary.signedInVisits} signed-in · ${data.summary.anonymousVisits} guest`
              : 'Loading...'}
          </div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Total Visits</span>
            <Eye className="w-3.5 h-3.5 text-ink-400" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.summary.totalVisits.toLocaleString() : '—'}
          </div>
          <div className="mt-1 text-[11px] text-ink-500">Non-bot page views in window</div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Unique IPs</span>
            <Globe className="w-3.5 h-3.5 text-ink-400" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-950 dark:text-paper-50">
            {data ? data.summary.uniqueIps.toLocaleString() : '—'}
          </div>
          <div className="mt-1 text-[11px] text-ink-500">Distinct network addresses</div>
        </div>

        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
          <div className="flex items-center justify-between text-[11px] text-ink-500">
            <span>Top Location</span>
            <MapPin className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
          </div>
          <div className="mt-1.5 text-lg font-semibold truncate text-ink-950 dark:text-paper-50">
            {data
              ? data.summary.topLocation
                  .split(', ')
                  .map((p) => (/^[A-Z]{2}$/.test(p) ? formatCountryName(p) : p))
                  .join(', ')
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-ink-500">
            {data ? `${data.byCountry.length} country/region group(s)` : 'Loading...'}
          </div>
        </div>
      </div>

      {/* Traffic Trend Bar Chart */}
      {data && data.trend.length > 0 && (
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">
              Visits Over Time ({range === '24h' ? 'Hourly' : 'Daily'})
            </div>
            <div className="flex items-center gap-3 text-[11px] text-ink-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-accent-600/80 dark:bg-emerald-400/80" />
                Total visits
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-ink-900 dark:bg-paper-200" />
                Unique
              </span>
            </div>
          </div>

          <div className="h-32 flex items-end gap-1.5 pt-2 overflow-x-auto">
            {data.trend.map((b) => {
              const totalPct = Math.max(8, Math.round((b.visits / maxTrendVisits) * 100));
              const uniquePct = Math.max(
                4,
                Math.round((b.uniqueVisitors / maxTrendVisits) * 100)
              );
              return (
                <div
                  key={b.bucket}
                  title={`${b.bucket}: ${b.visits} visits (${b.uniqueVisitors} unique)`}
                  className="flex-1 min-w-[24px] h-full flex flex-col items-center justify-end gap-1"
                >
                  <div className="w-full flex-1 flex items-end justify-center gap-0.5">
                    <div
                      className="w-2.5 rounded-t bg-accent-600/75 dark:bg-emerald-400/75 transition-all"
                      style={{ height: `${totalPct}%` }}
                    />
                    <div
                      className="w-2 rounded-t bg-ink-900/80 dark:bg-paper-200/80 transition-all"
                      style={{ height: `${uniquePct}%` }}
                    />
                  </div>
                  <span className="text-[9.5px] text-ink-400 truncate max-w-full tabular-nums">
                    {b.bucket}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Breakdown Grid: Locations + Pages/Devices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Top Locations */}
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">
              Top Locations
            </div>
            <div className="inline-flex p-0.5 r-control bg-paper-100 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-[11px]">
              <button
                type="button"
                onClick={() => setLocationTab('cities')}
                className={`px-2 py-0.5 r-tag ${
                  locationTab === 'cities'
                    ? 'bg-white dark:bg-ink-800 font-medium text-ink-950 dark:text-paper-50 shadow-sm'
                    : 'text-ink-500'
                }`}
              >
                Cities
              </button>
              <button
                type="button"
                onClick={() => setLocationTab('countries')}
                className={`px-2 py-0.5 r-tag ${
                  locationTab === 'countries'
                    ? 'bg-white dark:bg-ink-800 font-medium text-ink-950 dark:text-paper-50 shadow-sm'
                    : 'text-ink-500'
                }`}
              >
                Countries
              </button>
            </div>
          </div>

          {!data || (locationTab === 'cities' ? data.byCity.length === 0 : data.byCountry.length === 0) ? (
            <p className="text-xs text-ink-400 py-6 text-center">No location data recorded yet.</p>
          ) : locationTab === 'cities' ? (
            <div className="space-y-2 text-xs">
              {data.byCity.map((row, idx) => {
                const maxU = Math.max(1, data.byCity[0]?.uniqueVisitors || 1);
                const pct = Math.max(6, Math.round((row.uniqueVisitors / maxU) * 100));
                return (
                  <button
                    key={`${row.city}-${row.country}-${idx}`}
                    type="button"
                    onClick={() => {
                      if (row.country && /^[A-Z]{2}$/.test(row.country)) {
                        setCountryFilter((prev) => (prev === row.country ? '' : row.country));
                        setPage(1);
                      }
                    }}
                    className="w-full text-left group space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-ink-800 dark:text-paper-100 group-hover:text-accent-700 dark:group-hover:text-emerald-300">
                        {formatLocationLabel(row.city, row.region, row.country)}
                      </span>
                      <span className="shrink-0 tabular-nums text-[11px] text-ink-500">
                        <strong className="text-ink-900 dark:text-paper-50">{row.uniqueVisitors}</strong> unique ·{' '}
                        {row.visits} views
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-paper-100 dark:bg-ink-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-accent-600/80 dark:bg-emerald-400/80"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {data.byCountry.map((row) => {
                const maxU = Math.max(1, data.byCountry[0]?.uniqueVisitors || 1);
                const pct = Math.max(6, Math.round((row.uniqueVisitors / maxU) * 100));
                const active = countryFilter === row.country;
                return (
                  <button
                    key={row.country}
                    type="button"
                    onClick={() => {
                      if (/^[A-Z]{2}$/.test(row.country)) {
                        setCountryFilter((prev) => (prev === row.country ? '' : row.country));
                        setPage(1);
                      }
                    }}
                    className={`w-full text-left space-y-1 p-1 -mx-1 rounded-lg transition-colors ${
                      active ? 'bg-accent-50/70 dark:bg-accent-900/30' : 'hover:bg-paper-50 dark:hover:bg-ink-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-ink-800 dark:text-paper-100">
                        {formatCountryName(row.country)}{' '}
                        {/^[A-Z]{2}$/.test(row.country) && (
                          <span className="text-[10px] font-mono text-ink-400">({row.country})</span>
                        )}
                      </span>
                      <span className="shrink-0 tabular-nums text-[11px] text-ink-500">
                        <strong className="text-ink-900 dark:text-paper-50">{row.uniqueVisitors}</strong> unique ·{' '}
                        {row.visits} views
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-paper-100 dark:bg-ink-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-accent-600/80 dark:bg-emerald-400/80"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Top Pages, Referrers & Devices */}
        <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-4">
          <div className="space-y-2">
            <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">Top Pages</div>
            {!data || data.byPage.length === 0 ? (
              <p className="text-xs text-ink-400 py-3">No page views recorded yet.</p>
            ) : (
              <div className="space-y-1.5 text-xs">
                {data.byPage.slice(0, 6).map((p) => (
                  <div key={p.path} className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-ink-700 dark:text-paper-200 truncate">
                      {p.path}
                    </span>
                    <span className="shrink-0 tabular-nums text-[11px] text-ink-500">
                      {p.uniqueVisitors} unique · {p.visits} views
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-paper-200 dark:border-ink-800 space-y-2">
            <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">Top Referrers</div>
            {!data || data.byReferrer.length === 0 ? (
              <p className="text-xs text-ink-400">None yet.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {data.byReferrer.map((r) => (
                  <span
                    key={r.referrer}
                    className="px-2 py-1 r-tag text-[11px] bg-paper-100 dark:bg-ink-800 text-ink-700 dark:text-paper-200 inline-flex items-center gap-1.5"
                  >
                    <span>{r.referrer}</span>
                    <span className="font-semibold tabular-nums text-ink-950 dark:text-paper-50">
                      {r.visits}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-paper-200 dark:border-ink-800 space-y-2">
            <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">Devices</div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              {(
                [
                  ['Desktop', data?.byDevice.desktop ?? 0, Laptop],
                  ['Mobile', data?.byDevice.mobile ?? 0, Smartphone],
                  ['Tablet', data?.byDevice.tablet ?? 0, Tablet],
                ] as const
              ).map(([label, count, Icon]) => {
                const pct = totalDevices > 0 ? Math.round((count / totalDevices) * 100) : 0;
                return (
                  <div
                    key={label}
                    className="p-2.5 r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950"
                  >
                    <div className="flex items-center gap-1.5 text-[11px] text-ink-500">
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </div>
                    <div className="mt-1 font-semibold tabular-nums text-ink-900 dark:text-paper-50">
                      {pct}% <span className="text-[10px] font-normal text-ink-400">({count})</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Recent Visitors Table */}
      <div className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 overflow-hidden">
        <div className="p-4 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-ink-900 dark:text-paper-100">
              Recent Visitors
            </h3>
            {countryFilter && (
              <button
                type="button"
                onClick={() => {
                  setCountryFilter('');
                  setPage(1);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/30"
              >
                <span>Country: {formatCountryName(countryFilter)}</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search IP, city, path, or email..."
                className="h-8 w-56 pl-8 pr-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
            </div>

            <div className="w-28">
              <CustomSelect
                ariaLabel="Rows per page"
                value={String(pageSize)}
                onChange={(val) => {
                  setPageSize(Number(val) || 25);
                  setPage(1);
                }}
                options={[
                  { value: '10', label: '10 / page' },
                  { value: '25', label: '25 / page' },
                  { value: '50', label: '50 / page' },
                  { value: '100', label: '100 / page' },
                ]}
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/60 text-[11px] text-ink-500">
                <th className="py-2.5 px-3 font-medium">Time</th>
                <th className="py-2.5 px-3 font-medium">Visitor</th>
                <th className="py-2.5 px-3 font-medium">IP Address</th>
                <th className="py-2.5 px-3 font-medium">Location</th>
                <th className="py-2.5 px-3 font-medium">Page</th>
                <th className="py-2.5 px-3 font-medium">Device</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800/70">
              {loading && !data ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-ink-400">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Loading visitor log...
                    </span>
                  </td>
                </tr>
              ) : !data || data.recent.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-ink-400">
                    No visits match the selected filter yet.
                  </td>
                </tr>
              ) : (
                data.recent.items.map((row) => {
                  const displayIp = showFullIps ? row.ipAddress : row.maskedIp;
                  const DeviceIcon =
                    row.deviceType === 'mobile'
                      ? Smartphone
                      : row.deviceType === 'tablet'
                      ? Tablet
                      : Laptop;
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-paper-50/80 dark:hover:bg-ink-800/30 transition-colors"
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap text-ink-500 tabular-nums">
                        {formatRelativeOrDate(row.createdAt)}
                      </td>
                      <td className="py-2.5 px-3">
                        {row.userEmail ? (
                          <div>
                            <div className="font-medium text-ink-900 dark:text-paper-50 truncate max-w-[180px]">
                              {row.userName || row.userEmail}
                            </div>
                            <div className="text-[10.5px] text-ink-400 truncate max-w-[180px]">
                              {row.userEmail}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                            Guest #{row.visitorHash.slice(0, 6)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-700 dark:text-paper-200">
                          <span>{displayIp}</span>
                          {showFullIps && row.ipAddress && row.ipAddress !== 'Unknown' && (
                            <button
                              type="button"
                              onClick={() => void copyIp(row.ipAddress)}
                              aria-label="Copy IP address"
                              className="p-0.5 rounded text-ink-400 hover:text-ink-900 dark:hover:text-paper-50"
                            >
                              <Copy className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-ink-700 dark:text-paper-200">
                        {formatLocationLabel(row.city, row.region, row.country)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-[11px] text-ink-800 dark:text-paper-100 truncate max-w-[180px]">
                          {row.path}
                        </div>
                        {row.referrerHost && (
                          <div className="text-[10px] text-ink-400 truncate max-w-[180px]">
                            via {row.referrerHost}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-ink-600 dark:text-paper-300">
                        <span className="inline-flex items-center gap-1.5">
                          <DeviceIcon className="w-3.5 h-3.5 text-ink-400" />
                          <span>
                            {row.browser} · {row.os}
                          </span>
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {data && (
          <div className="px-4 py-3 border-t border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
            <span className="tabular-nums">
              {data.recent.total > 0
                ? `Showing ${showingStart}–${showingEnd} of ${data.recent.total.toLocaleString()} visits`
                : '0 visits'}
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
                Page {data.recent.page} of {data.recent.totalPages}
              </span>
              <button
                type="button"
                disabled={page >= data.recent.totalPages || loading}
                onClick={() => setPage((p) => Math.min(data.recent.totalPages, p + 1))}
                className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
