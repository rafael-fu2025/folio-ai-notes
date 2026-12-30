'use client';

import { useEffect, useState } from 'react';
import { Copy, Database, KeyRound, Loader2, Lock, Plus, Settings, ShieldCheck, Trash2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { WORKSPACE_TIERS, normalizeTier } from '@/lib/tiers';
import { SERVICE_CATALOG, serviceLabel } from '@/lib/services';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { CustomSelect } from '@/components/ui/CustomSelect';

interface Props {
  open: boolean;
  initialTab?: 'recipes' | 'mcp' | 'privacy';
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({ open, initialTab = 'recipes', onClose, onToast }: Props) {
  // Subscribe only to the slices this modal renders (shallow-compared) so
  // unrelated workspace updates do not re-render an open settings dialog.
  const {
    recipes,
    addRecipe,
    deleteRecipe,
    clearWorkspace,
    user,
    dbConnected,
    dbError,
  } = useWorkspaceStore(
    useShallow((s) => ({
      recipes: s.recipes,
      addRecipe: s.addRecipe,
      deleteRecipe: s.deleteRecipe,
      clearWorkspace: s.clearWorkspace,
      user: s.user,
      dbConnected: s.dbConnected,
      dbError: s.dbError,
    }))
  );

  const [tab, setTab] = useState<'recipes' | 'mcp' | 'privacy'>(initialTab);
  const [recipeName, setRecipeName] = useState('');
  const [recipePrompt, setRecipePrompt] = useState('');
  const [addingRecipe, setAddingRecipe] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [pendingDeleteRecipe, setPendingDeleteRecipe] = useState<{ id: string; name: string } | null>(null);

  // Two-Factor Authentication (TOTP 2FA) state
  const [mfaLoaded, setMfaLoaded] = useState(false);
  const [mfaEnabled, setMfaEnabled] = useState(Boolean(user?.mfaEnabled));
  const [mfaRecoveryRemaining, setMfaRecoveryRemaining] = useState(0);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaErr, setMfaErr] = useState<string | null>(null);
  const [mfaSetup, setMfaSetup] = useState<{
    secret: string;
    otpauthUri: string;
    qrDataUrl?: string;
  } | null>(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState('');
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[] | null>(null);
  const [mfaDisableOpen, setMfaDisableOpen] = useState(false);
  const [mfaDisablePassword, setMfaDisablePassword] = useState('');
  const [mfaDisableCode, setMfaDisableCode] = useState('');

  // Per-user MCP Personal Access Tokens state
  const [mcpTokens, setMcpTokens] = useState<
    Array<{
      id: string;
      name: string;
      tokenPrefix: string;
      scope: 'read' | 'read_write';
      lastUsedAt: number | null;
      expiresAt: number | null;
      createdAt: number;
    }>
  >([]);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpErr, setMcpErr] = useState<string | null>(null);
  const [newTokenName, setNewTokenName] = useState('');
  const [newTokenScope, setNewTokenScope] = useState<'read' | 'read_write'>('read');
  const [newTokenExpiry, setNewTokenExpiry] = useState<string>('90');
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setConfirmClear(false);
      setPendingDeleteRecipe(null);
      setMfaErr(null);
      setMfaSetup(null);
      setMfaVerifyCode('');
      setMfaRecoveryCodes(null);
      setMfaDisableOpen(false);
      setMfaDisablePassword('');
      setMfaDisableCode('');
      setMcpErr(null);
      setNewTokenName('');
      setNewTokenScope('read');
      setNewTokenExpiry('90');
      setNewlyCreatedToken(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== 'mcp' || !user || user.isDefaultLocal) return;
    let cancelled = false;
    setMcpLoading(true);
    fetch('/api/mcp/tokens', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { tokens?: typeof mcpTokens } | null) => {
        if (cancelled || !data) return;
        setMcpTokens(Array.isArray(data.tokens) ? data.tokens : []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setMcpLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, user]);

  const handleCreateMcpToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim() || mcpBusy) return;
    setMcpBusy(true);
    setMcpErr(null);
    try {
      const expiresInDays = newTokenExpiry === 'never' ? null : Number(newTokenExpiry);
      const res = await fetch('/api/mcp/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newTokenName.trim(),
          scope: newTokenScope,
          expiresInDays,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMcpErr(data.error || 'Could not create MCP access token.');
        return;
      }
      if (data.record) {
        setMcpTokens((prev) => [data.record, ...prev]);
      }
      setNewlyCreatedToken(typeof data.token === 'string' ? data.token : null);
      setNewTokenName('');
      onToast('MCP access token created. Copy it now — it will not be shown again.');
    } catch {
      setMcpErr('Network error while creating MCP access token.');
    } finally {
      setMcpBusy(false);
    }
  };

  const handleRevokeMcpToken = async (id: string, name: string) => {
    if (revokingTokenId) return;
    setRevokingTokenId(id);
    setMcpErr(null);
    try {
      const res = await fetch(`/api/mcp/tokens/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMcpErr(data.error || 'Could not revoke token.');
        return;
      }
      setMcpTokens((prev) => prev.filter((t) => t.id !== id));
      onToast(`Revoked MCP token "${name}"`);
    } catch {
      setMcpErr('Network error while revoking token.');
    } finally {
      setRevokingTokenId(null);
    }
  };

  useEffect(() => {
    if (!open || tab !== 'privacy' || !user || user.isDefaultLocal) return;
    let cancelled = false;
    fetch('/api/auth/mfa', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { enabled?: boolean; recoveryCodesRemaining?: number } | null) => {
        if (cancelled || !data) return;
        setMfaEnabled(Boolean(data.enabled));
        setMfaRecoveryRemaining(
          typeof data.recoveryCodesRemaining === 'number' ? data.recoveryCodesRemaining : 0
        );
        setMfaLoaded(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, tab, user]);

  const handleStartMfaSetup = async () => {
    setMfaBusy(true);
    setMfaErr(null);
    try {
      const res = await fetch('/api/auth/mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'setup' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMfaErr(data.error || 'Could not start two-factor setup.');
        return;
      }
      setMfaSetup({
        secret: data.secret,
        otpauthUri: data.otpauthUri,
        qrDataUrl: typeof data.qrDataUrl === 'string' ? data.qrDataUrl : undefined,
      });
      setMfaVerifyCode('');
    } catch {
      setMfaErr('Network error while starting two-factor setup.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleEnableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaVerifyCode.trim() || mfaBusy) return;
    setMfaBusy(true);
    setMfaErr(null);
    try {
      const res = await fetch('/api/auth/mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enable', code: mfaVerifyCode.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMfaErr(data.error || 'Invalid verification code.');
        return;
      }
      setMfaEnabled(true);
      setMfaSetup(null);
      setMfaVerifyCode('');
      const codes = Array.isArray(data.recoveryCodes) ? (data.recoveryCodes as string[]) : [];
      setMfaRecoveryCodes(codes);
      setMfaRecoveryRemaining(codes.length);
      onToast('Two-factor authentication enabled. Save your recovery codes.');
    } catch {
      setMfaErr('Network error while enabling two-factor authentication.');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaDisablePassword || !mfaDisableCode.trim() || mfaBusy) return;
    setMfaBusy(true);
    setMfaErr(null);
    try {
      const res = await fetch('/api/auth/mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'disable',
          password: mfaDisablePassword,
          code: mfaDisableCode.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMfaErr(data.error || 'Could not disable two-factor authentication.');
        return;
      }
      setMfaEnabled(false);
      setMfaRecoveryRemaining(0);
      setMfaDisableOpen(false);
      setMfaDisablePassword('');
      setMfaDisableCode('');
      setMfaRecoveryCodes(null);
      onToast('Two-factor authentication disabled.');
    } catch {
      setMfaErr('Network error while disabling two-factor authentication.');
    } finally {
      setMfaBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const mcpEndpointUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/api/mcp` : 'https://<your-folio-host>/api/mcp';

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'folio-notes': {
          url: mcpEndpointUrl,
          headers: {
            Authorization: `Bearer ${newlyCreatedToken || '<YOUR_PERSONAL_MCP_TOKEN>'}`,
          },
        },
      },
    },
    null,
    2
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/45 animate-backdrop-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="w-full max-w-2xl max-h-[86vh] flex flex-col r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden animate-dialog-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-12 px-5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
            <h3 id="settings-modal-title" className="text-sm font-semibold">Workspace Settings</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 r-control text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0 flex-col sm:flex-row">
          <div className="sm:w-44 shrink-0 p-2.5 border-b sm:border-b-0 sm:border-r border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/60 flex sm:flex-col gap-1 overflow-x-auto">
            {([
              ['recipes', 'AI Recipes'],
              ['mcp', 'MCP & Integrations'],
              ['privacy', 'Privacy & Data'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={`px-2.5 py-1.5 r-control text-left text-xs font-medium whitespace-nowrap ${
                  tab === key
                    ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                    : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 text-xs space-y-4">
            {tab === 'recipes' && (
              <div className="space-y-4">
                {Array.isArray(user?.disabledServices) && user.disabledServices.includes('ai') && (
                  <div
                    role="alert"
                    className="p-3 r-control border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300"
                  >
                    {serviceLabel('ai')} has been disabled for your account. Recipes cannot be run.
                  </div>
                )}
                {recipes.length === 0 ? (
                  <div className="p-4 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                    No AI recipes saved yet. Add your first reusable prompt below.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {recipes.map((r) => (
                      <div
                        key={r.id}
                        className="p-3 r-control border border-paper-200 dark:border-ink-800 flex items-start justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold">{r.name}</div>
                          <div className="text-[11px] text-ink-500 dark:text-ink-400 mt-0.5">{r.prompt}</div>
                        </div>
                        <button
                          onClick={() => setPendingDeleteRecipe({ id: r.id, name: r.name })}
                          className="p-1 r-control text-ink-400 hover:text-red-600"
                          aria-label="Delete recipe"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!recipeName.trim() || !recipePrompt.trim() || addingRecipe) return;
                    setAddingRecipe(true);
                    const ok = await addRecipe(recipeName.trim(), recipePrompt.trim());
                    setAddingRecipe(false);
                    if (ok) {
                      setRecipeName('');
                      setRecipePrompt('');
                      onToast('Recipe saved');
                    } else {
                      onToast('Failed to save recipe');
                    }
                  }}
                  className="p-3.5 r-panel bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 space-y-2.5"
                >
                  <div className="font-semibold">Add Custom Recipe</div>
                  <input
                    type="text"
                    required
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    placeholder="Recipe name (e.g. Executive Summary, Sprint Retro)"
                    className="w-full h-8 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                  />
                  <textarea
                    rows={2}
                    required
                    value={recipePrompt}
                    onChange={(e) => setRecipePrompt(e.target.value)}
                    placeholder="Instruction prompt for your notes..."
                    className="w-full p-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                  />
                  <button
                    type="submit"
                    disabled={addingRecipe}
                    aria-busy={addingRecipe}
                    className="h-7 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {addingRecipe && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Add Recipe</span>
                  </button>
                </form>
              </div>
            )}

            {tab === 'mcp' && (
              <div className="space-y-4">
                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">Remote HTTP MCP Server</span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(mcpJson);
                        onToast('MCP JSON copied');
                      }}
                      className="text-[11px] font-medium text-accent-600 dark:text-emerald-400 hover:underline"
                    >
                      Copy JSON
                    </button>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
                    Connect Claude Desktop, Cursor, VS Code, or Antigravity directly to your personal Folio workspace via Streamable HTTP. Each token is strictly isolated to your account and automatically excludes notes marked{' '}
                    <span className="font-medium text-ink-700 dark:text-paper-200">Private</span>.
                  </p>
                  <pre className="p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 font-mono text-[11px] overflow-x-auto">
                    {mcpJson}
                  </pre>
                </div>

                {user && !user.isDefaultLocal ? (
                  <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-semibold flex items-center gap-1.5">
                        <KeyRound className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                        Personal MCP Access Tokens
                      </div>
                      <span className="text-[10px] text-ink-500 dark:text-ink-400">
                        Scoped to your account · revocable anytime
                      </span>
                    </div>

                    {mcpErr && (
                      <div
                        role="alert"
                        className="p-2.5 r-control text-[11px] text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900"
                      >
                        {mcpErr}
                      </div>
                    )}

                    {newlyCreatedToken && (
                      <div className="p-3 r-control bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-amber-900 dark:text-amber-200">
                            Copy your new token now (shown once)
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(newlyCreatedToken);
                              onToast('MCP token copied');
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-700 dark:text-emerald-300 hover:underline"
                          >
                            <Copy className="w-3 h-3" />
                            Copy Token
                          </button>
                        </div>
                        <div className="px-2.5 py-1.5 r-control bg-white dark:bg-ink-900 border border-amber-200 dark:border-amber-900/70 font-mono text-[11px] break-all select-all">
                          {newlyCreatedToken}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(mcpJson);
                              onToast('Full MCP JSON with token copied');
                            }}
                            className="h-7 px-2.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium"
                          >
                            Copy JSON with Token
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewlyCreatedToken(null)}
                            className="h-7 px-2.5 r-control border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    )}

                    <form onSubmit={handleCreateMcpToken} className="space-y-2.5 p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800">
                      <div className="font-medium text-[11px]">Generate New Token</div>
                      <div className="space-y-2">
                        <input
                          type="text"
                          required
                          maxLength={80}
                          value={newTokenName}
                          onChange={(e) => setNewTokenName(e.target.value)}
                          placeholder="Label (e.g. Cursor Laptop)"
                          className="w-full h-9 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <CustomSelect
                            ariaLabel="Token scope"
                            size="md"
                            fullWidth
                            value={newTokenScope}
                            onChange={(v) => setNewTokenScope(v as 'read' | 'read_write')}
                            options={[
                              {
                                value: 'read',
                                label: 'Read-Only',
                                description: 'View & search non-private notes',
                                badge: 'Recommended',
                              },
                              {
                                value: 'read_write',
                                label: 'Read & Write',
                                description: 'Also create & update notes',
                              },
                            ]}
                          />
                          <CustomSelect
                            ariaLabel="Token expiration"
                            size="md"
                            fullWidth
                            align="right"
                            value={newTokenExpiry}
                            onChange={setNewTokenExpiry}
                            options={[
                              { value: '30', label: 'Expires in 30 days' },
                              { value: '90', label: 'Expires in 90 days', badge: 'Default' },
                              { value: '365', label: 'Expires in 1 year' },
                              { value: 'never', label: 'No expiration' },
                            ]}
                          />
                        </div>
                      </div>
                      <button
                        type="submit"
                        disabled={mcpBusy}
                        className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {mcpBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
                        <span>Create Token</span>
                      </button>
                    </form>

                    {mcpLoading ? (
                      <div className="flex items-center gap-1.5 text-[11px] text-ink-500">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Loading tokens…
                      </div>
                    ) : mcpTokens.length === 0 ? (
                      <div className="p-3 r-control border border-dashed border-paper-300 dark:border-ink-700 text-center text-[11px] text-ink-500">
                        No active MCP access tokens yet.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {mcpTokens.map((t) => (
                          <div
                            key={t.id}
                            className="p-2.5 r-control border border-paper-200 dark:border-ink-800 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold truncate">{t.name}</span>
                                <span className="font-mono text-[10px] text-ink-500">{t.tokenPrefix}…</span>
                                <span
                                  className={`r-tag px-1.5 py-0.5 text-[10px] font-medium ${
                                    t.scope === 'read_write'
                                      ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                      : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                  }`}
                                >
                                  {t.scope === 'read_write' ? 'Read & Write' : 'Read-Only'}
                                </span>
                              </div>
                              <div className="text-[10px] text-ink-500 dark:text-ink-400 mt-0.5">
                                {t.lastUsedAt
                                  ? `Last used ${new Date(t.lastUsedAt).toLocaleDateString()}`
                                  : 'Never used'}
                                {t.expiresAt
                                  ? ` · Expires ${new Date(t.expiresAt).toLocaleDateString()}`
                                  : ' · No expiry'}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={revokingTokenId === t.id}
                              onClick={() => void handleRevokeMcpToken(t.id, t.name)}
                              className="h-7 px-2.5 shrink-0 r-control border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-medium disabled:opacity-60"
                            >
                              {revokingTokenId === t.id ? 'Revoking…' : 'Revoke'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3 r-control border border-paper-200 dark:border-ink-800 text-[11px] text-ink-500">
                    Sign in to a personal Folio account to generate scoped MCP access tokens.
                  </div>
                )}
              </div>
            )}

            {tab === 'privacy' && (
              <div className="space-y-4">
                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-2">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Database className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                    Storage Status
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    {dbConnected
                      ? 'Connected. Your notes, notebooks, transcripts, saved versions, and settings are synced automatically.'
                      : dbError || 'Not connected to storage.'}
                  </p>
                </div>

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                      Managed AI &amp; Workspace Tier
                    </div>
                    <span className="r-tag px-2 py-0.5 text-[10px] font-semibold bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                      {WORKSPACE_TIERS[normalizeTier(user?.tier)].label} Plan
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    AI providers and models are configured centrally by your workspace administrator. {WORKSPACE_TIERS[normalizeTier(user?.tier)].description}
                  </p>
                </div>

                {Array.isArray(user?.disabledServices) && user.disabledServices.length > 0 && (
                  <div className="r-panel border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 p-3.5 space-y-1.5">
                    <div className="font-semibold text-amber-900 dark:text-amber-200">Services disabled for your account</div>
                    <ul className="space-y-1 text-[11px] text-amber-800 dark:text-amber-300">
                      {user.disabledServices.map((key) => {
                        const spec = SERVICE_CATALOG.find((s) => s.key === key);
                        return (
                          <li key={key}>
                            <span className="font-medium">{spec?.label || key}</span>
                            {spec?.description ? ` — ${spec.description}` : ''}
                          </li>
                        );
                      })}
                    </ul>
                    <p className="text-[10px] text-amber-700 dark:text-amber-400">
                      Contact your workspace administrator to restore access.
                    </p>
                  </div>
                )}

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Lock className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                    Per-Note Privacy Locks
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    Click the lock icon in any note header to exclude that note from AI chat, summaries, and semantic search indexing.
                  </p>
                </div>

                {user && !user.isDefaultLocal && (
                  <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-semibold flex items-center gap-1.5">
                        <KeyRound className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                        Two-Factor Authentication (2FA)
                      </div>
                      <span
                        className={`r-tag px-2 py-0.5 text-[10px] font-semibold ${
                          mfaEnabled
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                            : 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300'
                        }`}
                      >
                        {mfaEnabled ? 'Enabled' : 'Off'}
                      </span>
                    </div>

                    <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                      Protect your account with a 6-digit authenticator code (Google Authenticator, 1Password, Authy, Bitwarden, or Apple Passwords).
                      {mfaEnabled && mfaLoaded
                        ? ` ${mfaRecoveryRemaining} single-use recovery code${mfaRecoveryRemaining === 1 ? '' : 's'} remaining.`
                        : ''}
                    </p>

                    {mfaErr && (
                      <div
                        role="alert"
                        className="p-2.5 r-control text-[11px] text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900"
                      >
                        {mfaErr}
                      </div>
                    )}

                    {mfaRecoveryCodes && mfaRecoveryCodes.length > 0 && (
                      <div className="p-3 r-control bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-amber-900 dark:text-amber-200">
                            Save these recovery codes now
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(mfaRecoveryCodes.join('\n'));
                              onToast('Recovery codes copied');
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-700 dark:text-emerald-300 hover:underline"
                          >
                            <Copy className="w-3 h-3" />
                            Copy All
                          </button>
                        </div>
                        <p className="text-[11px] text-amber-800 dark:text-amber-300">
                          Each code works once if you lose access to your authenticator app. They will not be shown again.
                        </p>
                        <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                          {mfaRecoveryCodes.map((code) => (
                            <div
                              key={code}
                              className="px-2 py-1 r-control bg-white dark:bg-ink-900 border border-amber-200 dark:border-amber-900/70 text-center select-all"
                            >
                              {code}
                            </div>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setMfaRecoveryCodes(null)}
                          className="h-7 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium"
                        >
                          I saved my recovery codes
                        </button>
                      </div>
                    )}

                    {!mfaEnabled && !mfaSetup && (
                      <button
                        type="button"
                        disabled={mfaBusy}
                        onClick={() => void handleStartMfaSetup()}
                        className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {mfaBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Set Up Two-Factor Authentication</span>
                      </button>
                    )}

                    {!mfaEnabled && mfaSetup && (
                      <form onSubmit={handleEnableMfa} className="space-y-3 pt-1">
                        <div className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 space-y-3">
                          <div>
                            <div className="text-[11px] font-semibold">
                              1. Scan this QR code with your authenticator app
                            </div>
                            <p className="text-[10px] text-ink-500 dark:text-ink-400 mt-0.5">
                              Works with Google Authenticator, Apple Passwords, 1Password, Authy, Bitwarden, or Microsoft Authenticator.
                            </p>
                          </div>

                          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3">
                            {mfaSetup.qrDataUrl && (
                              <div className="shrink-0 p-2.5 rounded-lg bg-white border border-paper-200 dark:border-ink-700 shadow-sm">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={mfaSetup.qrDataUrl}
                                  alt="Two-factor authentication QR code for your authenticator app"
                                  width={168}
                                  height={168}
                                  className="w-[168px] h-[168px] block"
                                />
                              </div>
                            )}

                            <div className="flex-1 min-w-0 w-full space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-medium text-ink-600 dark:text-paper-300">
                                  Can&apos;t scan? Enter setup key manually:
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(mfaSetup.secret);
                                    onToast('Secret key copied');
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-600 dark:text-emerald-400 hover:underline shrink-0"
                                >
                                  <Copy className="w-3 h-3" />
                                  Copy Key
                                </button>
                              </div>
                              <div className="px-2.5 py-1.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] tracking-wider break-all select-all">
                                {mfaSetup.secret.replace(/(.{4})/g, '$1 ').trim()}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-ink-500 dark:text-ink-400">
                                <span>Time-based (TOTP · 6 digits · 30s)</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(mfaSetup.otpauthUri);
                                    onToast('otpauth:// URI copied');
                                  }}
                                  className="text-accent-600 dark:text-emerald-400 hover:underline"
                                >
                                  Copy otpauth:// URI
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label htmlFor="settings-mfa-verify" className="block text-[11px] font-medium">
                            2. Enter the 6-digit code from your app to activate
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              id="settings-mfa-verify"
                              type="text"
                              required
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              value={mfaVerifyCode}
                              onChange={(e) => setMfaVerifyCode(e.target.value)}
                              placeholder="123456"
                              className="flex-1 h-8 px-2.5 r-control font-mono tracking-wider placeholder:font-sans placeholder:tracking-normal bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                            />
                            <button
                              type="submit"
                              disabled={mfaBusy}
                              className="h-8 px-3 r-control bg-accent-600 hover:bg-accent-700 text-white font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                            >
                              {mfaBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>Enable 2FA</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMfaSetup(null);
                                setMfaVerifyCode('');
                                setMfaErr(null);
                              }}
                              className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 text-ink-600 dark:text-ink-300"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      </form>
                    )}

                    {mfaEnabled && !mfaDisableOpen && (
                      <button
                        type="button"
                        onClick={() => {
                          setMfaDisableOpen(true);
                          setMfaErr(null);
                        }}
                        className="h-8 px-3 r-control border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium"
                      >
                        Disable Two-Factor Authentication
                      </button>
                    )}

                    {mfaEnabled && mfaDisableOpen && (
                      <form onSubmit={handleDisableMfa} className="space-y-2 pt-1">
                        <input
                          type="password"
                          required
                          autoComplete="current-password"
                          value={mfaDisablePassword}
                          onChange={(e) => setMfaDisablePassword(e.target.value)}
                          placeholder="Current password"
                          className="w-full h-8 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                        />
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={mfaDisableCode}
                          onChange={(e) => setMfaDisableCode(e.target.value)}
                          placeholder="6-digit authenticator code or recovery code"
                          className="w-full h-8 px-2.5 r-control font-mono tracking-wider placeholder:font-sans placeholder:tracking-normal bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={mfaBusy}
                            className="h-8 px-3 r-control bg-red-600 hover:bg-red-700 text-white font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                          >
                            {mfaBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                            <span>Confirm Disable</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMfaDisableOpen(false);
                              setMfaDisablePassword('');
                              setMfaDisableCode('');
                              setMfaErr(null);
                            }}
                            className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold">Clear All Workspace Data</div>
                    <div className="text-[11px] text-ink-500 dark:text-ink-400">
                      Permanently delete all your notebooks, notes, transcripts, saved versions, and recipes.
                    </div>
                  </div>
                  <button
                    onClick={() => setConfirmClear(true)}
                    className="h-8 px-3 shrink-0 r-control border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium"
                  >
                    Clear Data
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        title="Clear All Workspace Data?"
        description="This will permanently delete all your notebooks, notes, transcripts, saved versions, and recipes. This cannot be undone."
        confirmLabel="Clear Everything"
        danger
        onCancel={() => setConfirmClear(false)}
        onConfirm={async () => {
          setConfirmClear(false);
          const ok = await clearWorkspace();
          if (ok) {
            onClose();
            onToast('All workspace data cleared');
          } else {
            onToast('Failed to clear workspace data');
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteRecipe)}
        title="Delete AI Recipe?"
        description={`Remove "${pendingDeleteRecipe?.name ?? ''}" from your saved AI recipes?`}
        confirmLabel="Delete Recipe"
        danger
        onCancel={() => setPendingDeleteRecipe(null)}
        onConfirm={async () => {
          if (!pendingDeleteRecipe) return;
          const target = pendingDeleteRecipe;
          setPendingDeleteRecipe(null);
          await deleteRecipe(target.id);
          onToast(`Deleted recipe "${target.name}"`);
        }}
      />
    </div>
  );
}
