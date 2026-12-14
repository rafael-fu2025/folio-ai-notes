'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowLeft,
  Bookmark,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sun,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  AiConfig,
  AiProviderProfile,
  AuthUser,
  EMPTY_AI_CONFIG,
  UserRole,
  WorkspaceTier,
} from '@/lib/types';
import { CustomSelect, SelectOption } from '@/components/ui/CustomSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface AdminStats {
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

interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  tier?: WorkspaceTier;
  noteCount: number;
  createdAt: number;
}

type AdminSection = 'overview' | 'ai' | 'users' | 'system';

const MODELS_CACHE_KEY = 'folio:fetched-models:v1';

function normalizeEndpointKey(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function loadCachedModels(endpointUrl: string): string[] {
  if (typeof window === 'undefined') return [];
  const key = normalizeEndpointKey(endpointUrl);
  if (!key) return [];
  try {
    const raw = window.localStorage.getItem(MODELS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<string, string[]>;
    const list = parsed?.[key];
    return Array.isArray(list) ? list.filter((m) => typeof m === 'string' && m.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function saveCachedModels(endpointUrl: string, models: string[]): void {
  if (typeof window === 'undefined') return;
  const key = normalizeEndpointKey(endpointUrl);
  if (!key) return;
  try {
    const raw = window.localStorage.getItem(MODELS_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    window.localStorage.setItem(MODELS_CACHE_KEY, JSON.stringify({ ...parsed, [key]: models }));
  } catch {
    // ignore storage errors
  }
}

export function AdminConsole() {
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [section, setSection] = useState<AdminSection>('overview');
  const [darkMode, setDarkMode] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [adminUser, setAdminUser] = useState<AuthUser | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);

  // Global AI configuration state
  const [draft, setDraft] = useState<AiConfig>({ ...EMPTY_AI_CONFIG });
  const [savedAi, setSavedAi] = useState<AiConfig>({ ...EMPTY_AI_CONFIG });
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [manualModelInput, setManualModelInput] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelsNotice, setModelsNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testState, setTestState] = useState<{ ok: boolean; msg: string } | null>(null);
  const [savingAi, setSavingAi] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [reindexMsg, setReindexMsg] = useState<string | null>(null);
  const [aiProfiles, setAiProfiles] = useState<AiProviderProfile[]>([]);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [profileName, setProfileName] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [switchingProfileId, setSwitchingProfileId] = useState<string | null>(null);
  const [pendingDeleteProfile, setPendingDeleteProfile] = useState<AiProviderProfile | null>(null);

  // User provisioning state
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [newTier, setNewTier] = useState<WorkspaceTier>('personal');
  const [creatingUser, setCreatingUser] = useState(false);
  const [pendingDeleteUser, setPendingDeleteUser] = useState<AdminUserRow | null>(null);

  // Sign-in form for non-admin screen
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/admin/overview', { cache: 'no-store' });
      if (res.status === 403) {
        setForbidden(true);
        setLoading(false);
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setLoadError(data.error || 'Could not load admin dashboard.');
        setLoading(false);
        return;
      }
      const data = (await res.json()) as {
        admin: AuthUser;
        aiConfig: AiConfig;
        aiProfiles?: AiProviderProfile[];
        stats: AdminStats;
        users: AdminUserRow[];
      };
      setForbidden(false);
      setAdminUser(data.admin);
      setStats(data.stats);
      setUsers(data.users);
      const profiles = Array.isArray(data.aiProfiles) ? data.aiProfiles : [];
      setAiProfiles(profiles);
      if (data.aiConfig?.activeProfileId) {
        const activeProf = profiles.find((pr) => pr.id === data.aiConfig.activeProfileId);
        if (activeProf) {
          setEditingProfileId(activeProf.id);
          setProfileName(activeProf.name);
        }
      }
      setSavedAi(data.aiConfig);
      setDraft(data.aiConfig);
      const cached = loadCachedModels(data.aiConfig.endpointUrl);
      setFetchedModels(cached);
      setManualModelInput(false);
    } catch {
      setLoadError('Network error while loading admin dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const isDark = document.documentElement.classList.contains('dark');
    setDarkMode(isDark);
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    const cached = loadCachedModels(draft.endpointUrl);
    setFetchedModels(cached);
    if (cached.length === 0) {
      setManualModelInput(false);
    }
  }, [draft.endpointUrl]);

  const toggleDark = () => {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle('dark', next);
  };

  const modelOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = fetchedModels.map((m) => ({ value: m, label: m }));
    if (draft.model && !fetchedModels.includes(draft.model)) {
      opts.unshift({ value: draft.model, label: draft.model, badge: 'Current' });
    }
    return opts;
  }, [fetchedModels, draft.model]);

  const applyPreset = (preset: 'openai' | 'openrouter' | 'ollama' | 'lmstudio') => {
    if (preset === 'openai') {
      setDraft((prev) => ({
        ...prev,
        provider: 'custom',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
      }));
    } else if (preset === 'openrouter') {
      setDraft((prev) => ({
        ...prev,
        provider: 'custom',
        endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
        model: 'anthropic/claude-3.5-sonnet',
      }));
    } else if (preset === 'ollama') {
      setDraft((prev) => ({
        ...prev,
        provider: 'local',
        endpointUrl: 'http://localhost:11434/v1/chat/completions',
        model: 'llama3.2',
        apiKey: '',
      }));
    } else {
      setDraft((prev) => ({
        ...prev,
        provider: 'local',
        endpointUrl: 'http://localhost:1234/v1/chat/completions',
        model: 'local-model',
        apiKey: '',
      }));
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelsNotice(null);
    try {
      const res = await fetch('/api/ai/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiConfig: draft }),
      });
      const data = (await res.json()) as { ok: boolean; models: string[]; message: string };
      if (data.ok && data.models.length > 0) {
        saveCachedModels(draft.endpointUrl, data.models);
        setFetchedModels(data.models);
        setManualModelInput(false);
        if (!draft.model || !data.models.includes(draft.model)) {
          setDraft((prev) => ({ ...prev, model: data.models[0] }));
        }
        setModelsNotice({ ok: true, msg: data.message });
      } else {
        setModelsNotice({ ok: false, msg: data.message || 'No models found.' });
      }
    } catch {
      setModelsNotice({ ok: false, msg: 'Could not reach model list endpoint.' });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestState(null);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiConfig: draft }),
      });
      const data = (await res.json()) as { ok: boolean; message: string };
      setTestState({ ok: data.ok, msg: data.message });
    } catch {
      setTestState({ ok: false, msg: 'Could not reach /api/ai/test.' });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAi = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAi(true);
    try {
      const res = await fetch('/api/admin/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...draft,
          activeProfileId: editingProfileId ?? draft.activeProfileId ?? null,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; aiConfig?: AiConfig; error?: string };
      if (res.ok && data.aiConfig) {
        setSavedAi(data.aiConfig);
        setDraft(data.aiConfig);
        // If editing an existing saved profile, keep it synced too
        if (editingProfileId && profileName.trim()) {
          const profRes = await fetch('/api/admin/ai/profiles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: editingProfileId,
              name: profileName.trim(),
              aiConfig: data.aiConfig,
              activate: false,
            }),
          });
          const profData = (await profRes.json().catch(() => ({}))) as {
            profiles?: AiProviderProfile[];
          };
          if (profRes.ok && Array.isArray(profData.profiles)) {
            setAiProfiles(profData.profiles);
          }
        }
        showToast('Global AI configuration saved for all accounts.');
      } else {
        showToast(data.error || 'Failed to save global AI settings.');
      }
    } catch {
      showToast('Network error while saving AI settings.');
    } finally {
      setSavingAi(false);
    }
  };

  const handleSaveProfile = async (activate = false) => {
    const inferredName =
      profileName.trim() ||
      (draft.model?.trim() ? `${draft.provider === 'local' ? 'Local' : 'Custom'} (${draft.model.trim()})` : '');
    if (!inferredName) {
      showToast('Enter a profile name before saving.');
      return;
    }
    setSavingProfile(true);
    try {
      const res = await fetch('/api/admin/ai/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingProfileId,
          name: inferredName,
          aiConfig: draft,
          activate,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        profile?: AiProviderProfile;
        aiConfig?: AiConfig;
        profiles?: AiProviderProfile[];
        error?: string;
      };
      if (res.ok && data.profile) {
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        setEditingProfileId(data.profile.id);
        setProfileName(data.profile.name);
        if (data.aiConfig) {
          setSavedAi(data.aiConfig);
          setDraft(data.aiConfig);
        }
        showToast(
          activate
            ? `Saved and switched to "${data.profile.name}".`
            : `Saved provider profile "${data.profile.name}".`
        );
      } else {
        showToast(data.error || 'Failed to save provider profile.');
      }
    } catch {
      showToast('Network error while saving provider profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSwitchProfile = async (profile: AiProviderProfile) => {
    setSwitchingProfileId(profile.id);
    setTestState(null);
    setModelsNotice(null);
    try {
      const res = await fetch(`/api/admin/ai/profiles/${profile.id}`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        aiConfig?: AiConfig;
        profiles?: AiProviderProfile[];
        error?: string;
      };
      if (res.ok && data.aiConfig) {
        setSavedAi(data.aiConfig);
        setDraft(data.aiConfig);
        setEditingProfileId(profile.id);
        setProfileName(profile.name);
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        showToast(`Switched active provider to "${profile.name}".`);
      } else {
        showToast(data.error || 'Failed to switch provider.');
      }
    } catch {
      showToast('Network error while switching provider.');
    } finally {
      setSwitchingProfileId(null);
    }
  };

  const handleLoadProfileIntoEditor = (profile: AiProviderProfile) => {
    setDraft({
      provider: profile.provider,
      endpointUrl: profile.endpointUrl,
      model: profile.model,
      apiKey: profile.apiKey,
      apiKeys: profile.apiKeys || [],
      temperature: profile.temperature,
      tone: profile.tone,
      systemPrompt: profile.systemPrompt,
      activeProfileId: profile.id,
    });
    setEditingProfileId(profile.id);
    setProfileName(profile.name);
    setTestState(null);
    setModelsNotice(null);
  };

  const handleStartNewProvider = () => {
    setEditingProfileId(null);
    setProfileName('');
    setDraft({
      ...EMPTY_AI_CONFIG,
      systemPrompt: draft.systemPrompt || EMPTY_AI_CONFIG.systemPrompt,
      activeProfileId: null,
    });
    setTestState(null);
    setModelsNotice(null);
    showToast('Ready to configure a new provider. Your saved providers are untouched.');
  };

  const handleDeleteProfile = async (profile: AiProviderProfile) => {
    setPendingDeleteProfile(null);
    try {
      const res = await fetch(`/api/admin/ai/profiles/${profile.id}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        profiles?: AiProviderProfile[];
        error?: string;
      };
      if (res.ok) {
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        if (editingProfileId === profile.id) {
          setEditingProfileId(null);
          setProfileName('');
        }
        if (savedAi.activeProfileId === profile.id) {
          setSavedAi((prev) => ({ ...prev, activeProfileId: null }));
        }
        showToast(`Deleted saved provider "${profile.name}".`);
      } else {
        showToast(data.error || 'Failed to delete provider profile.');
      }
    } catch {
      showToast('Network error while deleting provider profile.');
    }
  };

  const handleReindexAll = async () => {
    setReindexing(true);
    setReindexMsg(null);
    try {
      const res = await fetch('/api/admin/reindex', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        notesIndexed?: number;
        chunksCreated?: number;
        embeddingsCreated?: number;
        error?: string;
      };
      if (res.ok && data.ok) {
        const msg = `Indexed ${data.notesIndexed} note(s) across all workspaces into ${data.chunksCreated} chunks (${data.embeddingsCreated} vector embeddings).`;
        setReindexMsg(msg);
        showToast('Search index updated across all workspaces.');
        void loadOverview();
      } else {
        setReindexMsg(data.error || 'Re-indexing failed.');
      }
    } catch {
      setReindexMsg('Network error while re-indexing.');
    } finally {
      setReindexing(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName,
          email: newEmail,
          password: newPassword,
          role: newRole,
          tier: newTier,
        }),
      });
      const data = (await res.json()) as { user?: AdminUserRow; error?: string };
      if (res.ok && data.user) {
        setUsers((prev) => [...prev, data.user!]);
        setStats((s) => (s ? { ...s, totalUsers: s.totalUsers + 1 } : s));
        setNewName('');
        setNewEmail('');
        setNewPassword('');
        setNewRole('member');
        setNewTier('personal');
        showToast(`Created account for ${data.user.email}`);
      } else {
        showToast(data.error || 'Could not create user.');
      }
    } catch {
      showToast('Network error while creating user.');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleRoleChange = async (userId: string, role: 'admin' | 'member') => {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      const data = (await res.json()) as { user?: { role: UserRole }; error?: string };
      if (res.ok && data.user) {
        setUsers((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, role: data.user!.role } : u))
        );
        showToast('Updated account role.');
      } else {
        showToast(data.error || 'Could not update role.');
      }
    } catch {
      showToast('Network error while updating role.');
    }
  };

  const handleTierChange = async (userId: string, tier: WorkspaceTier) => {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier }),
      });
      const data = (await res.json()) as { user?: { tier?: WorkspaceTier }; error?: string };
      if (res.ok && data.user) {
        setUsers((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, tier: data.user!.tier ?? tier } : u))
        );
        showToast('Updated workspace tier.');
      } else {
        showToast(data.error || 'Could not update tier.');
      }
    } catch {
      showToast('Network error while updating tier.');
    }
  };

  const handleDeleteUser = async (target: AdminUserRow) => {
    setPendingDeleteUser(null);
    try {
      const res = await fetch(`/api/admin/users/${target.id}`, { method: 'DELETE' });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && data.ok) {
        setUsers((prev) => prev.filter((u) => u.id !== target.id));
        setStats((s) => (s ? { ...s, totalUsers: Math.max(0, s.totalUsers - 1) } : s));
        showToast(`Removed ${target.email}`);
      } else {
        showToast(data.error || 'Could not delete account.');
      }
    } catch {
      showToast('Network error while deleting account.');
    }
  };

  const handleAdminSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      const data = (await res.json()) as { user?: AuthUser; error?: string };
      if (!res.ok) {
        setLoginErr(data.error || 'Invalid credentials.');
      } else if (!data.user?.isAdmin) {
        setLoginErr('This account does not have administrator privileges.');
      } else {
        await loadOverview();
      }
    } catch {
      setLoginErr('Network error while signing in.');
    } finally {
      setLoginBusy(false);
    }
  };

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'folio-notes': {
          command: 'npx',
          args: ['-y', 'folio-mcp-server', '--db', 'postgresql://folio:folio_dev_password@localhost:5432/folio'],
        },
      },
    },
    null,
    2
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-50 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-ink-500">
          <Loader2 className="w-4 h-4 animate-spin text-accent-600" />
          <span>Loading Folio Admin Console...</span>
        </div>
      </div>
    );
  }

  if (forbidden) {
    return (
      <div className="min-h-screen bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-50 flex items-center justify-center px-4">
        <div className="w-full max-w-md r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-lg p-6 space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 r-control bg-accent-50 dark:bg-accent-900/40 text-accent-600 dark:text-emerald-400 flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold">Admin Access Required</h1>
              <p className="text-xs text-ink-500 dark:text-ink-400">
                Sign in with an Owner or Admin account to configure Folio.
              </p>
            </div>
          </div>

          <form onSubmit={handleAdminSignIn} className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold mb-1">Admin Email</label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="owner@company.com"
                className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Password</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
            </div>
            {loginErr && (
              <div className="p-2.5 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]">
                {loginErr}
              </div>
            )}
            <button
              type="submit"
              disabled={loginBusy}
              className="w-full h-9 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {loginBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Sign In to Admin Console</span>
            </button>
          </form>

          <div className="pt-3 border-t border-paper-200 dark:border-ink-800 flex justify-between items-center text-xs">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-ink-600 dark:text-ink-400 hover:text-ink-950 dark:hover:text-paper-50"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Workspace</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-50 flex flex-col">
      {/* Top Bar */}
      <header className="h-14 px-5 bg-white dark:bg-ink-900 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between shrink-0 sticky top-0 z-20">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 r-control bg-accent-600 text-paper-50 flex items-center justify-center">
            <Shield className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-tight">Folio Admin Console</span>
              <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300">
                {adminUser?.role || 'owner'}
              </span>
            </div>
            <p className="text-[11px] text-ink-500 dark:text-ink-400">
              Global AI configuration, accounts, and system control
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleDark}
            className="h-8 w-8 r-control border border-paper-200 dark:border-ink-800 flex items-center justify-center text-ink-600 dark:text-paper-300 hover:bg-paper-100 dark:hover:bg-ink-800"
            aria-label="Toggle theme"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          <Link
            href="/"
            className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Workspace</span>
          </Link>
        </div>
      </header>

      <div className="flex flex-1 min-h-0 flex-col md:flex-row max-w-7xl w-full mx-auto">
        {/* Admin Navigation Rail */}
        <aside className="md:w-60 shrink-0 p-4 md:border-r border-b md:border-b-0 border-paper-200 dark:border-ink-800 flex md:flex-col gap-1.5 overflow-x-auto">
          {([
            ['overview', 'Overview', LayoutDashboard],
            ['ai', 'AI Configuration', Cpu],
            ['users', 'Users & Roles', Users],
            ['system', 'System & Security', ShieldCheck],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSection(key)}
              className={`px-3 py-2 r-control text-left text-xs font-medium inline-flex items-center gap-2.5 whitespace-nowrap transition-colors ${
                section === key
                  ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 shadow-sm'
                  : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/70 dark:hover:bg-ink-800/70'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          ))}

          {adminUser && (
            <div className="hidden md:block mt-auto pt-4 border-t border-paper-200 dark:border-ink-800">
              <div className="text-[11px] font-semibold truncate">{adminUser.name}</div>
              <div className="text-[10px] text-ink-500 dark:text-ink-400 truncate">
                {adminUser.email}
              </div>
            </div>
          )}
        </aside>

        {/* Main Admin Content */}
        <main className="flex-1 min-h-0 p-5 md:p-8 pb-16 space-y-6 overflow-y-auto">
          {loadError && (
            <div className="p-3 r-panel border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
              {loadError}
            </div>
          )}

          {section === 'overview' && stats && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-semibold tracking-tight">System Overview</h1>
                  <p className="text-xs text-ink-500 dark:text-ink-400">
                    Centralized health and usage across all Folio accounts.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSection('ai')}
                    className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Cpu className="w-3.5 h-3.5" />
                    <span>Configure Global AI</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500">
                    <span>Global AI Model</span>
                    <Cpu className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  </div>
                  <div className="text-sm font-semibold truncate" title={savedAi.model}>
                    {savedAi.endpointUrl ? savedAi.model || 'Configured' : 'Not configured'}
                  </div>
                  <div className="text-[11px] text-ink-500">
                    {savedAi.provider === 'custom' ? 'Custom HTTPS' : 'Local Endpoint'}
                  </div>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500">
                    <span>Registered Accounts</span>
                    <Users className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  </div>
                  <div className="text-xl font-semibold tabular-nums">{stats.totalUsers}</div>
                  <div className="text-[11px] text-ink-500">Managed centrally</div>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500">
                    <span>Total Notes</span>
                    <FileText className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  </div>
                  <div className="text-xl font-semibold tabular-nums">{stats.totalNotes}</div>
                  <div className="text-[11px] text-ink-500">
                    Across {stats.totalNotebooks} notebook(s)
                  </div>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500">
                    <span>Search Index</span>
                    <Activity className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  </div>
                  <div className="text-xl font-semibold tabular-nums">{stats.totalChunks}</div>
                  <div className="text-[11px] text-ink-500">
                    {stats.totalEmbeddings} vector embedding(s)
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Global AI Status</h2>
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
                  <p className="text-xs text-ink-600 dark:text-ink-400 leading-relaxed">
                    Every workspace account automatically uses the AI provider configured here. Individual accounts cannot view your API key or modify endpoint settings.
                  </p>
                  <div className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-[11px] font-mono space-y-1">
                    <div className="truncate">
                      <span className="text-ink-400">Endpoint: </span>
                      <span>{savedAi.endpointUrl || 'Not set'}</span>
                    </div>
                    <div className="truncate">
                      <span className="text-ink-400">Model: </span>
                      <span>{savedAi.model || 'Not set'}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={testing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{testing ? 'Testing' : 'Test Connection'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReindexAll}
                      disabled={reindexing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {reindexing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{reindexing ? 'Indexing' : 'Re-index All Workspaces'}</span>
                    </button>
                  </div>
                  {testState && (
                    <div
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
                    <div className="p-2.5 r-control border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] text-ink-600 dark:text-paper-300">
                      {reindexMsg}
                    </div>
                  )}
                </div>

                <div className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3">
                  <h2 className="text-sm font-semibold">Storage &amp; Activity</h2>
                  <div className="divide-y divide-paper-200/70 dark:divide-ink-800 text-xs">
                    {[
                      ['Uploaded Attachments', stats.totalAttachments],
                      ['Calendar Events', stats.totalCalendarEvents],
                      ['Saved AI Recipes', stats.totalRecipes],
                      ['Audio Recordings', stats.totalAudioRecordings],
                    ].map(([label, val]) => (
                      <div key={String(label)} className="py-2.5 flex items-center justify-between">
                        <span className="text-ink-600 dark:text-ink-400">{label}</span>
                        <span className="font-semibold tabular-nums">{val}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {section === 'ai' && (
            <div className="max-w-3xl space-y-5">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Global AI Configuration</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Configure the AI provider once here. All Folio accounts automatically use this model and endpoint—API keys stay encrypted on the server and are never exposed to regular users.
                </p>
              </div>

              <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3 text-xs shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bookmark className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                    <span className="font-semibold">Saved Providers</span>
                    <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                      {aiProfiles.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleStartNewProvider}
                    className="inline-flex items-center gap-1 r-tag px-2.5 py-1 text-[11px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-800 dark:text-paper-100"
                  >
                    <Plus className="w-3 h-3" />
                    <span>New Provider</span>
                  </button>
                </div>

                {aiProfiles.length === 0 ? (
                  <p className="text-[11px] text-ink-500 dark:text-ink-400">
                    No saved providers yet. Give your current configuration a name below and click <strong>Save Profile</strong> so you can switch between providers anytime without losing keys or settings.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {aiProfiles.map((prof) => {
                      const isActive = savedAi.activeProfileId === prof.id;
                      const isEditing = editingProfileId === prof.id;
                      const totalKeys = (prof.apiKey ? 1 : 0) + (prof.apiKeys?.length || 0);
                      let hostLabel = prof.endpointUrl;
                      try {
                        hostLabel = new URL(prof.endpointUrl).host || prof.endpointUrl;
                      } catch {
                        // keep raw
                      }
                      return (
                        <div
                          key={prof.id}
                          className={`p-3 r-control border flex flex-col justify-between gap-2 transition-colors ${
                            isActive
                              ? 'border-accent-600 bg-accent-50/50 dark:bg-accent-900/20'
                              : isEditing
                              ? 'border-ink-400 dark:border-ink-600 bg-paper-50 dark:bg-ink-950'
                              : 'border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/60'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-semibold truncate">{prof.name}</span>
                              {isActive && (
                                <span className="shrink-0 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-accent-600 text-white">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[10px] font-mono text-ink-500 dark:text-ink-400 truncate">
                              {prof.model || 'No model'} · {hostLabel || 'No URL'}
                              {totalKeys > 0 ? ` · ${totalKeys} key${totalKeys === 1 ? '' : 's'}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-paper-200/70 dark:border-ink-800/70">
                            <div className="flex items-center gap-1.5">
                              {!isActive && (
                                <button
                                  type="button"
                                  disabled={switchingProfileId === prof.id}
                                  onClick={() => void handleSwitchProfile(prof)}
                                  className="r-tag px-2 py-0.5 text-[10px] font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1"
                                >
                                  {switchingProfileId === prof.id && (
                                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                  )}
                                  <span>Switch</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleLoadProfileIntoEditor(prof)}
                                className="r-tag px-2 py-0.5 text-[10px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200"
                              >
                                {isEditing ? 'Editing' : 'Load'}
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => setPendingDeleteProfile(prof)}
                              aria-label={`Delete saved provider ${prof.name}`}
                              className="p-1 r-tag text-ink-400 hover:text-red-600 transition-colors"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <form
                onSubmit={handleSaveAi}
                className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-4 text-xs shadow-sm"
              >
                <div className="flex flex-col sm:flex-row sm:items-end gap-2 pb-3 border-b border-paper-200 dark:border-ink-800">
                  <div className="flex-1">
                    <label className="block font-semibold mb-1">
                      Provider Profile Name{' '}
                      <span className="font-normal text-ink-400">
                        ({editingProfileId ? 'updating saved profile' : 'save to switch later without losing settings'})
                      </span>
                    </label>
                    <input
                      type="text"
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      placeholder="e.g. Local Ollama, OpenRouter Luna, OpenAI Primary"
                      className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={savingProfile}
                    onClick={() => void handleSaveProfile(false)}
                    className="h-9 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-60"
                  >
                    {savingProfile ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Bookmark className="w-3.5 h-3.5" />
                    )}
                    <span>{editingProfileId ? 'Update Profile' : 'Save Profile'}</span>
                  </button>
                </div>
                <div>
                  <label className="block font-semibold mb-1.5">AI Provider Mode</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {([
                      ['local', 'Local Endpoint', 'Ollama, LM Studio, vLLM, or LocalAI'],
                      ['custom', 'Custom HTTPS', 'OpenAI, OpenRouter, or custom gateway'],
                    ] as const).map(([val, title, desc]) => (
                      <label
                        key={val}
                        className={`cursor-pointer r-control border p-2.5 flex items-start gap-2 ${
                          draft.provider === val
                            ? 'border-accent-600 bg-accent-50/60 dark:bg-accent-900/30'
                            : 'border-paper-200 dark:border-ink-800'
                        }`}
                      >
                        <input
                          type="radio"
                          checked={draft.provider === val}
                          onChange={() => setDraft((prev) => ({ ...prev, provider: val }))}
                          className="mt-0.5 accent-[#2F5D50]"
                        />
                        <div>
                          <div className="font-medium">{title}</div>
                          <div className="text-[11px] text-ink-500 dark:text-ink-400">{desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold">Chat Completions Endpoint URL</label>
                    <div className="flex items-center gap-1">
                      {(['ollama', 'lmstudio', 'openai', 'openrouter'] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => applyPreset(p)}
                          className="r-tag px-2 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700"
                        >
                          {p === 'lmstudio'
                            ? 'LM Studio'
                            : p === 'openrouter'
                            ? 'OpenRouter'
                            : p === 'openai'
                            ? 'OpenAI'
                            : 'Ollama'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="text"
                    required
                    value={draft.endpointUrl}
                    onChange={(e) => setDraft((prev) => ({ ...prev, endpointUrl: e.target.value }))}
                    placeholder="http://localhost:11434/v1/chat/completions"
                    className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="font-semibold">Model</label>
                        <div className="flex items-center gap-2">
                          {fetchedModels.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setManualModelInput((v) => !v)}
                              className="text-[10px] text-ink-500 hover:text-ink-900 dark:hover:text-paper-100 underline"
                            >
                              {manualModelInput ? 'Pick from list' : 'Type manually'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={fetchingModels}
                            aria-busy={fetchingModels}
                            onClick={handleFetchModels}
                            className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200 disabled:opacity-50"
                          >
                            {fetchingModels ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            <span>Fetch Models</span>
                          </button>
                        </div>
                      </div>

                      {fetchedModels.length > 0 && !manualModelInput ? (
                        <CustomSelect
                          value={draft.model}
                          onChange={(v) => setDraft((prev) => ({ ...prev, model: v }))}
                          size="md"
                          fullWidth
                          searchable={modelOptions.length > 8}
                          searchPlaceholder="Filter models..."
                          ariaLabel="Select global AI model"
                          options={modelOptions}
                        />
                      ) : (
                        <input
                          type="text"
                          required
                          value={draft.model}
                          onChange={(e) => setDraft((prev) => ({ ...prev, model: e.target.value }))}
                          placeholder="llama3.2 or gpt-4o-mini"
                          className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                        />
                      )}
                      {modelsNotice && (
                        <p
                          className={`mt-1 text-[10px] ${
                            modelsNotice.ok
                              ? 'text-accent-700 dark:text-emerald-300'
                              : 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {modelsNotice.msg}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block font-semibold mb-1">Primary API Key (optional for local)</label>
                      <input
                        type="password"
                        value={draft.apiKey}
                        onChange={(e) => setDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
                        placeholder="sk-..."
                        className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                      />
                    </div>
                  </div>

                  <div className="pt-2 border-t border-paper-200 dark:border-ink-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                        <span className="font-semibold">Backup API Keys (Auto-Failover)</span>
                        {(draft.apiKeys?.length ?? 0) > 0 && (
                          <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/20">
                            {draft.apiKeys!.length} backup{draft.apiKeys!.length === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            apiKeys: [...(prev.apiKeys || []), ''],
                          }))
                        }
                        className="inline-flex items-center gap-1 r-tag px-2 py-1 text-[11px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add Backup Key</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-ink-500">
                      If the primary key hits a quota, billing, or rate limit (HTTP 429 / 401 / 402 / 403), Folio automatically switches to the next saved key in order.
                    </p>
                    {(draft.apiKeys || []).length > 0 && (
                      <div className="space-y-2">
                        {(draft.apiKeys || []).map((bKey, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <span className="shrink-0 w-14 text-[10px] font-mono text-ink-500">
                              Key #{idx + 2}
                            </span>
                            <input
                              type="password"
                              value={bKey}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraft((prev) => {
                                  const next = [...(prev.apiKeys || [])];
                                  next[idx] = val;
                                  return { ...prev, apiKeys: next };
                                });
                              }}
                              placeholder={`Backup API key #${idx + 2} (sk-...)`}
                              className="flex-1 h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  apiKeys: (prev.apiKeys || []).filter((_, i) => i !== idx),
                                }))
                              }
                              aria-label={`Remove backup key #${idx + 2}`}
                              className="h-9 w-9 shrink-0 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex justify-between mb-1">
                      <label className="font-semibold">Temperature</label>
                      <span className="font-mono tabular-nums text-ink-500">{draft.temperature}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={draft.temperature}
                      onChange={(e) => setDraft((prev) => ({ ...prev, temperature: Number(e.target.value) }))}
                      className="w-full accent-[#2F5D50]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Default Response Style</label>
                    <CustomSelect
                      value={draft.tone}
                      onChange={(v) => setDraft((prev) => ({ ...prev, tone: v as AiConfig['tone'] }))}
                      size="md"
                      fullWidth
                      ariaLabel="Default Response Style"
                      options={[
                        { value: 'concise', label: 'Concise & Editorial', description: 'Tight prose, minimal fluff' },
                        { value: 'executive', label: 'Executive Brief', description: 'Decisions & top-line takeaways' },
                        { value: 'detailed', label: 'Detailed Technical', description: 'Thorough steps & edge cases' },
                      ]}
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold mb-1">Global System Prompt</label>
                  <textarea
                    rows={3}
                    value={draft.systemPrompt}
                    onChange={(e) => setDraft((prev) => ({ ...prev, systemPrompt: e.target.value }))}
                    className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 leading-relaxed focus:outline-none focus:border-accent-600"
                  />
                </div>

                {testState && (
                  <div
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
                  <div className="p-2.5 r-control border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] text-ink-600 dark:text-paper-300">
                    {reindexMsg}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-paper-200 dark:border-ink-800">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={testing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{testing ? 'Testing' : 'Test Connection'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReindexAll}
                      disabled={reindexing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {reindexing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{reindexing ? 'Indexing' : 'Re-index All'}</span>
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={savingAi}
                    className="h-8 px-4 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {savingAi && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{savingAi ? 'Saving' : 'Save Global AI Settings'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {section === 'users' && (
            <div className="space-y-6">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Users &amp; Roles</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Manage workspace accounts and control who has admin access to Folio&apos;s AI settings.
                </p>
              </div>

              <form
                onSubmit={handleCreateUser}
                className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3 text-xs shadow-sm"
              >
                <div className="font-semibold flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  <span>Add Account</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Full name"
                    className="h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                  />
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="email@example.com"
                    className="h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                  />
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Password (min 6 chars)"
                    className="h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                  />
                  <div>
                    <CustomSelect
                      value={newRole}
                      onChange={(v) => setNewRole(v as 'member' | 'admin')}
                      size="sm"
                      fullWidth
                      ariaLabel="Account role"
                      options={[
                        { value: 'member', label: 'Member' },
                        { value: 'admin', label: 'Admin' },
                      ]}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1">
                      <CustomSelect
                        value={newTier}
                        onChange={(v) => setNewTier(v as WorkspaceTier)}
                        size="sm"
                        fullWidth
                        ariaLabel="Workspace tier"
                        options={[
                          { value: 'personal', label: 'Personal' },
                          { value: 'pro', label: 'Expanded' },
                          { value: 'team', label: 'Team' },
                        ]}
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={creatingUser}
                      className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-60"
                    >
                      {creatingUser ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      <span>Add</span>
                    </button>
                  </div>
                </div>
              </form>

              <div className="r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 overflow-x-auto shadow-sm">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/70 text-[10px] uppercase tracking-wider text-ink-500">
                      <th className="py-2.5 px-3.5 font-semibold">Account</th>
                      <th className="py-2.5 px-3 font-semibold w-32">Role</th>
                      <th className="py-2.5 px-3 font-semibold w-32">Tier</th>
                      <th className="py-2.5 px-3 font-semibold w-20 text-right">Notes</th>
                      <th className="py-2.5 px-3 font-semibold w-32">Joined</th>
                      <th className="py-2.5 px-3.5 font-semibold w-16 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800">
                    {users.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-ink-400">
                          No registered accounts yet. The first account you register becomes the Owner.
                        </td>
                      </tr>
                    ) : (
                      users.map((u) => (
                        <tr key={u.id} className="hover:bg-paper-50/70 dark:hover:bg-ink-800/40">
                          <td className="py-2.5 px-3.5">
                            <div className="font-medium text-ink-900 dark:text-paper-100">{u.name}</div>
                            <div className="text-[11px] text-ink-500 dark:text-ink-400">{u.email}</div>
                          </td>
                          <td className="py-2 px-3">
                            {u.role === 'owner' ? (
                              <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-semibold bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                                <Shield className="w-3 h-3" />
                                Owner
                              </span>
                            ) : (
                              <CustomSelect
                                value={u.role}
                                onChange={(val) => handleRoleChange(u.id, val as 'admin' | 'member')}
                                size="sm"
                                fullWidth
                                ariaLabel={`Role for ${u.email}`}
                                options={[
                                  { value: 'member', label: 'Member' },
                                  { value: 'admin', label: 'Admin' },
                                ]}
                              />
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <CustomSelect
                              value={u.tier || 'personal'}
                              onChange={(val) => handleTierChange(u.id, val as WorkspaceTier)}
                              size="sm"
                              fullWidth
                              ariaLabel={`Tier for ${u.email}`}
                              options={[
                                { value: 'personal', label: 'Personal' },
                                { value: 'pro', label: 'Expanded' },
                                { value: 'team', label: 'Team' },
                              ]}
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-ink-600 dark:text-paper-300">
                            {u.noteCount}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-ink-500 tabular-nums">
                            {new Date(u.createdAt).toLocaleDateString()}
                          </td>
                          <td className="py-2.5 px-3.5 text-right">
                            {u.role !== 'owner' && u.id !== adminUser?.id ? (
                              <button
                                type="button"
                                onClick={() => setPendingDeleteUser(u)}
                                className="p-1.5 r-control text-ink-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                                aria-label={`Delete ${u.email}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <span className="text-[10px] text-ink-400">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'system' && (
            <div className="max-w-3xl space-y-5 text-xs">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">System &amp; Security</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Security posture, database status, and MCP integration settings.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                    <span>Centralized AI Credentials</span>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
                    API keys are encrypted at rest using AES-256-GCM and resolved exclusively on the server. Regular accounts never receive your endpoint URL or API key.
                  </p>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                    <span>PostgreSQL + pgvector</span>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
                    Connected and automatically migrating. Hybrid full-text + vector search stays scoped per account while sharing your global AI configuration.
                  </p>
                </div>
              </div>

              <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">MCP Server Configuration</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(mcpJson);
                      showToast('MCP JSON copied');
                    }}
                    className="text-[11px] font-medium text-accent-600 dark:text-emerald-400 hover:underline"
                  >
                    Copy JSON
                  </button>
                </div>
                <p className="text-[11px] text-ink-500 dark:text-ink-400">
                  Connect external AI tools like Claude Desktop or Cursor to your Folio database.
                </p>
                <pre className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 font-mono text-[11px] overflow-x-auto">
                  {mcpJson}
                </pre>
              </div>
            </div>
          )}
        </main>
      </div>

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-3.5 py-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium shadow-lg inline-flex items-center gap-2 animate-menu-in">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 dark:text-accent-600" />
          <span>{toast}</span>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteUser)}
        title="Delete User Account?"
        description={`Permanently delete "${pendingDeleteUser?.email ?? ''}" and all of their notes, notebooks, and data? This cannot be undone.`}
        confirmLabel="Delete Account"
        danger
        onCancel={() => setPendingDeleteUser(null)}
        onConfirm={() => {
          if (pendingDeleteUser) void handleDeleteUser(pendingDeleteUser);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteProfile)}
        title="Delete Saved Provider?"
        description={`Remove "${pendingDeleteProfile?.name ?? ''}" from your saved provider profiles? Your currently active AI configuration will remain intact.`}
        confirmLabel="Delete Provider"
        danger
        onCancel={() => setPendingDeleteProfile(null)}
        onConfirm={() => {
          if (pendingDeleteProfile) void handleDeleteProfile(pendingDeleteProfile);
        }}
      />
    </div>
  );
}
