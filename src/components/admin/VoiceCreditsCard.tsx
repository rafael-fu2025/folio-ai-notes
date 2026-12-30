'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  ExternalLink,
  RefreshCw,
  Settings,
} from 'lucide-react';
import type { VoiceCreditsPayload } from '@/lib/voiceCredits';
import {
  DEFAULT_TTS_PROVIDER_ORDER,
  normalizeTtsProviderOrder,
  type TtsProviderId,
} from '@/lib/backupTts';

interface Props {
  /** Optional jump link to Admin Console → Transcription when rendered inside Monitoring. */
  onConfigure?: () => void;
  /** Increment to trigger a refresh after saving new keys in the Transcription tab. */
  refreshSignal?: number;
}

function formatCreditNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1000) {
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatResetDate(ts: number | null): string {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function VoiceCreditsCard({ onConfigure, refreshSignal = 0 }: Props) {
  const [data, setData] = useState<VoiceCreditsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCredits = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/transcription/credits', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || 'Could not load voice provider balances.');
        return;
      }
      setData(json as VoiceCreditsPayload);
    } catch {
      setError('Network error while checking voice provider balances.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCredits();
  }, [loadCredits, refreshSignal]);

  const el = data?.elevenlabs;
  const elPctRemaining =
    el && el.totalLimit > 0 ? Math.max(0, Math.min(100, Math.round((el.totalRemaining / el.totalLimit) * 100))) : 0;

  const fish = data?.fish;
  const fishHasPackage = Boolean(fish && (fish.totalPackageLimit > 0 || fish.totalPackageBalance > 0));
  const fishPctRemaining =
    fish && fish.totalPackageLimit > 0
      ? Math.max(0, Math.min(100, Math.round((fish.totalPackageBalance / fish.totalPackageLimit) * 100)))
      : fish && fish.totalTopUp > 0
      ? Math.max(0, Math.min(100, Math.round((fish.totalRemaining / fish.totalTopUp) * 100)))
      : null;

  const gem = data?.gemini;
  const providerOrder: TtsProviderId[] = normalizeTtsProviderOrder(
    data?.providerOrder ?? DEFAULT_TTS_PROVIDER_ORDER
  );

  const slotLabelFor = (idx: number): string =>
    idx === 0 ? 'Primary' : idx === 1 ? 'Backup #1' : 'Backup #2';

  const renderProviderCard = (provider: TtsProviderId, idx: number) => {
    const rank = idx + 1;
    const slotLabel = slotLabelFor(idx);

    if (provider === 'gemini') {
      return (
        <div
          key="gemini"
          className="p-4 bg-white dark:bg-ink-900 flex flex-col justify-between gap-3"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-ink-900 dark:text-paper-100">
                {rank}. Google Gemini <span className="font-normal text-ink-500">({slotLabel})</span>
              </div>
              {!gem ? (
                <span className="text-[10px] text-ink-400">Checking…</span>
              ) : !gem.configured ? (
                <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500">
                  Not set
                </span>
              ) : gem.errorKeys === 0 ? (
                <span className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                  {gem.validKeys}/{gem.totalKeys} key{gem.totalKeys === 1 ? '' : 's'} valid
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                  {gem.validKeys}/{gem.totalKeys} valid
                </span>
              )}
            </div>

            {gem && gem.configured ? (
              <>
                <div className="grid grid-cols-2 gap-2 pt-0.5">
                  <div>
                    <div className="text-[10px] text-ink-500">Folio Calls (24h)</div>
                    <div className="text-base font-semibold tabular-nums">
                      {gem.requests24h.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-ink-500">Quota 429s (24h)</div>
                    <div
                      className={`text-base font-semibold tabular-nums ${
                        gem.rateLimited24h > 0
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {gem.rateLimited24h.toLocaleString()}
                    </div>
                  </div>
                </div>

                {gem.lastQuotaError ? (
                  <div
                    className="text-[10px] text-amber-800 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/30 px-2 py-1 r-control truncate"
                    title={gem.lastQuotaError}
                  >
                    {gem.lastQuotaError}
                  </div>
                ) : (
                  <div className="text-[10px] text-ink-500 dark:text-ink-400">
                    Google does not expose a REST quota balance API; showing key health &amp; Folio-tracked 24h usage.
                  </div>
                )}

                {gem.keys.length > 1 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {gem.keys.map((k, kIdx) => (
                      <span
                        key={`${k.keyHint}-${kIdx}`}
                        title={k.error || 'Key verified'}
                        className={`r-tag px-1.5 py-0.5 text-[10px] font-mono ${
                          k.ok
                            ? 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300'
                            : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {k.keyHint} {k.ok ? '✓' : '✕'}
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="text-[11px] text-ink-500 dark:text-ink-400">
                {loading ? 'Loading Gemini status…' : 'Add a Gemini API key to enable live transcription and Gemini TTS.'}
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-paper-200/70 dark:border-ink-800/70 flex items-center justify-between text-[10px] text-ink-500">
            <span>Quota managed in AI Studio</span>
            <a
              href="https://aistudio.google.com/usage"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-accent-700 dark:text-emerald-400 hover:underline"
            >
              <span>AI Studio</span>
              <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      );
    }

    if (provider === 'fish') {
      return (
        <div
          key="fish"
          className="p-4 bg-white dark:bg-ink-900 flex flex-col justify-between gap-3"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-ink-900 dark:text-paper-100">
                {rank}. Fish Audio <span className="font-normal text-ink-500">({slotLabel})</span>
              </div>
              {!fish ? (
                <span className="text-[10px] text-ink-400">Checking…</span>
              ) : !fish.configured ? (
                <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500">
                  Not set
                </span>
              ) : fish.activeModel === 's3-pro-free' ? (
                <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                  s3-pro-free ($0)
                </span>
              ) : fish.errorKeys === 0 ? (
                <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                  {fish.validKeys}/{fish.totalKeys} key{fish.totalKeys === 1 ? '' : 's'}
                </span>
              ) : (
                <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                  {fish.validKeys}/{fish.totalKeys} valid
                </span>
              )}
            </div>

            {fish && fish.configured ? (
              <>
                <div className="flex items-baseline justify-between gap-2 pt-0.5">
                  <div>
                    <div className="text-[10px] text-ink-500">
                      {fishHasPackage ? 'Remaining Credits' : 'Remaining API Credit'}
                      {fish.totalKeys > 1 ? ` (${fish.validKeys} keys combined)` : ''}
                    </div>
                    <div className="text-base font-semibold tabular-nums">
                      {fishHasPackage
                        ? fish.totalPackageBalance.toLocaleString()
                        : `$${formatCreditNum(fish.totalRemaining)}`}
                    </div>
                  </div>
                  {fishHasPackage && fish.totalPackageLimit > 0 ? (
                    <div className="text-right">
                      <div className="text-[10px] text-ink-500">Total Limit</div>
                      <div className="text-xs font-medium tabular-nums text-ink-600 dark:text-paper-300">
                        {fish.totalPackageLimit.toLocaleString()}
                      </div>
                    </div>
                  ) : fish.totalTopUp > 0 ? (
                    <div className="text-right">
                      <div className="text-[10px] text-ink-500">Total Top-Up</div>
                      <div className="text-xs font-medium tabular-nums text-ink-600 dark:text-paper-300">
                        ${formatCreditNum(fish.totalTopUp)}
                      </div>
                    </div>
                  ) : null}
                </div>

                {fishPctRemaining !== null && (
                  <div className="h-1.5 w-full rounded-full bg-paper-200 dark:bg-ink-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        fishPctRemaining >= 25
                          ? 'bg-emerald-600 dark:bg-emerald-500'
                          : fishPctRemaining >= 10
                          ? 'bg-amber-500'
                          : 'bg-red-500'
                      }`}
                      style={{ width: `${fishPctRemaining}%` }}
                    />
                  </div>
                )}

                <div className="text-[10px] text-ink-500 dark:text-ink-400">
                  {fishHasPackage && fish.totalPackageLimit > 0
                    ? `Used: ${Math.max(0, fish.totalPackageLimit - fish.totalPackageBalance).toLocaleString()} (${fishPctRemaining ?? 0}% left)${
                        fish.earliestResetAt ? ` · Resets ${formatResetDate(fish.earliestResetAt)}` : ''
                      }`
                    : `API wallet only (Web Studio credits aren't usable via API) · Model: ${fish.activeModel}`}
                  {fishHasPackage && fish.totalRemaining > 0
                    ? ` · API wallet: $${formatCreditNum(fish.totalRemaining)}`
                    : ''}
                </div>

                {fish.keys.length > 1 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {fish.keys.map((k, kIdx) => (
                      <span
                        key={`${k.keyHint}-${kIdx}`}
                        title={
                          k.error ||
                          `${k.packageBalance.toLocaleString()} / ${k.packageTotal.toLocaleString()} credits${
                            k.totalCredit > 0 ? ` · API wallet $${formatCreditNum(k.totalCredit)}` : ''
                          }`
                        }
                        className={`r-tag px-1.5 py-0.5 text-[10px] font-mono ${
                          k.ok
                            ? 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300'
                            : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {k.keyHint}:{' '}
                        {k.ok
                          ? k.packageTotal > 0 || k.packageBalance > 0
                            ? k.packageBalance.toLocaleString()
                            : `$${formatCreditNum(k.totalCredit)}`
                          : k.error || 'err'}
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="text-[11px] text-ink-500 dark:text-ink-400">
                {loading ? 'Loading Fish Audio balance…' : 'Add a Fish Audio key to view live credits.'}
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-paper-200/70 dark:border-ink-800/70 flex items-center justify-between text-[10px] text-ink-500">
            <span>Live via /wallet/self/package</span>
            <a
              href="https://fish.audio/go-api/billing"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-accent-700 dark:text-emerald-400 hover:underline"
            >
              <span>Billing</span>
              <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      );
    }

    return (
      <div
        key="elevenlabs"
        className="p-4 bg-white dark:bg-ink-900 flex flex-col justify-between gap-3"
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="font-semibold text-ink-900 dark:text-paper-100">
              {rank}. ElevenLabs <span className="font-normal text-ink-500">({slotLabel})</span>
            </div>
            {!el ? (
              <span className="text-[10px] text-ink-400">Checking…</span>
            ) : !el.configured ? (
              <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500">
                Not set
              </span>
            ) : el.errorKeys === 0 ? (
              <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                {el.validKeys}/{el.totalKeys} key{el.totalKeys === 1 ? '' : 's'}
              </span>
            ) : (
              <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                {el.validKeys}/{el.totalKeys} valid
              </span>
            )}
          </div>

          {el && el.configured ? (
            <>
              <div className="flex items-baseline justify-between gap-2 pt-0.5">
                <div>
                  <div className="text-[10px] text-ink-500">
                    Remaining Chars{el.totalKeys > 1 ? ` (${el.validKeys} keys combined)` : ''}
                  </div>
                  <div className="text-base font-semibold tabular-nums">
                    {el.totalRemaining.toLocaleString()}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] text-ink-500">Total Limit</div>
                  <div className="text-xs font-medium tabular-nums text-ink-600 dark:text-paper-300">
                    {el.totalLimit.toLocaleString()}
                  </div>
                </div>
              </div>

              {el.totalLimit > 0 && (
                <div className="h-1.5 w-full rounded-full bg-paper-200 dark:bg-ink-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      elPctRemaining >= 25
                        ? 'bg-emerald-600 dark:bg-emerald-500'
                        : elPctRemaining >= 10
                        ? 'bg-amber-500'
                        : 'bg-red-500'
                    }`}
                    style={{ width: `${elPctRemaining}%` }}
                  />
                </div>
              )}

              <div className="text-[10px] text-ink-500 dark:text-ink-400">
                Used: {el.totalUsed.toLocaleString()} ({elPctRemaining}% left)
                {el.earliestResetAt ? ` · Resets ${formatResetDate(el.earliestResetAt)}` : ''}
              </div>

              {el.keys.length > 1 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {el.keys.map((k, kIdx) => (
                    <span
                      key={`${k.keyHint}-${kIdx}`}
                      title={
                        k.error ||
                        `${k.remaining.toLocaleString()} / ${k.limit.toLocaleString()} chars${
                          k.tier ? ` (${k.tier})` : ''
                        }`
                      }
                      className={`r-tag px-1.5 py-0.5 text-[10px] font-mono ${
                        k.ok
                          ? 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300'
                          : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                      }`}
                    >
                      {k.keyHint}: {k.ok ? k.remaining.toLocaleString() : k.error || 'err'}
                    </span>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="text-[11px] text-ink-500 dark:text-ink-400">
              {loading ? 'Loading ElevenLabs quota…' : 'Add an ElevenLabs key to view remaining character quota.'}
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-paper-200/70 dark:border-ink-800/70 flex items-center justify-between text-[10px] text-ink-500">
          <span>Live via /v1/user/subscription</span>
          <a
            href="https://elevenlabs.io/app/subscription"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-accent-700 dark:text-emerald-400 hover:underline"
          >
            <span>Usage</span>
            <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    );
  };

  return (
    <section className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 overflow-hidden text-xs">
      <div className="px-4 py-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-1.5">
            <Coins className="w-4 h-4 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
            Voice Provider Credits &amp; Limits
          </h2>
          <p className="text-[11px] text-ink-500 dark:text-ink-400">
            Ordered by active TTS failover priority · combined totals across all configured keys per provider.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onConfigure && (
            <button
              type="button"
              onClick={onConfigure}
              className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1"
            >
              <Settings className="w-3 h-3" aria-hidden="true" />
              <span>Manage Keys</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadCredits()}
            disabled={loading}
            className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{loading ? 'Checking…' : 'Refresh Balances'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="m-3 p-2.5 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:gap-px bg-paper-200/70 dark:bg-ink-800/70">
        {providerOrder.map((provider, idx) => renderProviderCard(provider, idx))}
      </div>
    </section>
  );
}
