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
  Mic,
  Moon,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sun,
  Trash2,
  UserPlus,
  Users,
  X,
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

type AdminSection = 'overview' | 'ai' | 'transcription' | 'users' | 'system';

const MODELS_CACHE_KEY = 'folio:fetched-models:v1';
const ADMIN_THEME_KEY = 'folio-admin-theme';
const SHARED_THEME_KEY = 'folio-theme';
const MCP_DB_URL_PLACEHOLDER = 'postgresql://<user>:<password>@<host>:5432/<db>';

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
    return Array.isArray(list)
      ? list.filter((m) => typeof m === 'string' && m.trim().length > 0)
      : [];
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

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function extractError(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const rec = data as { error?: unknown; message?: unknown };
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error;
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message;
  }
  return fallback;
}

/**
 * Convert a server config/profile payload into a safe draft. The API never
 * returns plaintext keys; blanks are always shown so leaving them untouched
 * preserves stored secrets on save.
 */
function toMaskedDraft(config: AiConfig): AiConfig {
  const endpointUrl = typeof config.endpointUrl === 'string' ? config.endpointUrl : '';
  const temperature =
    typeof config.temperature === 'number' && Number.isFinite(config.temperature)
      ? config.temperature
      : EMPTY_AI_CONFIG.temperature;
  return {
    provider: config.provider === 'custom' ? 'custom' : 'local',
    endpointUrl,
    model: config.model || '',
    modelDisplayName: config.modelDisplayName || '',
    apiKey: '',
    apiKeys: [],
    temperature,
    tone:
      config.tone === 'executive' || config.tone === 'detailed'
        ? config.tone
        : 'concise',
    systemPrompt:
      typeof config.systemPrompt === 'string'
        ? config.systemPrompt
        : EMPTY_AI_CONFIG.systemPrompt,
    activeProfileId: config.activeProfileId ?? null,
    endpointConfigured: config.endpointConfigured ?? Boolean(endpointUrl),
    hasApiKey: Boolean(config.hasApiKey),
    apiKeyHint: config.apiKeyHint ?? null,
    backupKeyCount: typeof config.backupKeyCount === 'number' ? config.backupKeyCount : 0,
  };
}

function profileToDraft(profile: AiProviderProfile, activeProfileId: string | null): AiConfig {
  return {
    provider: profile.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: profile.endpointUrl || '',
    model: profile.model || '',
    modelDisplayName: profile.modelDisplayName || '',
    apiKey: '',
    apiKeys: [],
    temperature: profile.temperature,
    tone: profile.tone,
    systemPrompt: profile.systemPrompt,
    activeProfileId,
    endpointConfigured: profile.endpointConfigured ?? Boolean(profile.endpointUrl),
    hasApiKey: Boolean(profile.hasApiKey),
    apiKeyHint: profile.apiKeyHint ?? null,
    backupKeyCount:
      typeof profile.backupKeyCount === 'number' ? profile.backupKeyCount : 0,
  };
}

/**
 * Build the outgoing AI config payload. Blank key fields are omitted so the
 * server keeps stored secrets; explicit clear flags only travel when no new
 * replacement value was typed.
 */
function buildAiConfigPayload(
  config: AiConfig,
  opts: {
    activeProfileId: string | null;
    clearPrimaryKey: boolean;
    clearBackupKeys: boolean;
  }
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    provider: config.provider,
    endpointUrl: config.endpointUrl.trim(),
    model: config.model.trim(),
    modelDisplayName: (config.modelDisplayName || '').trim(),
    temperature: config.temperature,
    tone: config.tone,
    systemPrompt: config.systemPrompt,
    activeProfileId: opts.activeProfileId,
  };

  const typedPrimary = config.apiKey?.trim() ?? '';
  if (typedPrimary) {
    payload.apiKey = typedPrimary;
  } else if (opts.clearPrimaryKey) {
    payload.clearApiKey = true;
  }

  const typedBackups = (config.apiKeys || [])
    .map((k) => (k || '').trim())
    .filter(Boolean);
  if (typedBackups.length > 0) {
    payload.apiKeys = typedBackups;
  } else if (opts.clearBackupKeys) {
    payload.clearApiKeys = true;
  }

  return payload;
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

  // Global AI configuration state (draft never holds stored plaintext keys)
  const [draft, setDraft] = useState<AiConfig>({ ...EMPTY_AI_CONFIG });
  const [savedAi, setSavedAi] = useState<AiConfig>({ ...EMPTY_AI_CONFIG });
  const [clearPrimaryKey, setClearPrimaryKey] = useState(false);
  const [clearBackupKeys, setClearBackupKeys] = useState(false);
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
  const [profileNameError, setProfileNameError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [switchingProfileId, setSwitchingProfileId] = useState<string | null>(null);
  const [pendingDeleteProfile, setPendingDeleteProfile] = useState<AiProviderProfile | null>(null);

  // Global transcription settings (Gemini Live)
  const [trDraft, setTrDraft] = useState<{
    geminiApiKey: string;
    geminiApiKeys: string[];
    geminiModel: string;
    vocabulary: string;
    hasGeminiApiKey: boolean;
    geminiApiKeyHint: string | null;
    backupKeyCount: number;
    keyCount: number;
    configured: boolean;
  }>({
    geminiApiKey: '',
    geminiApiKeys: [],
    geminiModel: 'gemini-transcribe-live-1',
    vocabulary: '',
    hasGeminiApiKey: false,
    geminiApiKeyHint: null,
    backupKeyCount: 0,
    keyCount: 0,
    configured: false,
  });
  const [clearGeminiKey, setClearGeminiKey] = useState(false);
  const [clearGeminiBackupKeys, setClearGeminiBackupKeys] = useState(false);
  const [savingTranscription, setSavingTranscription] = useState(false);

  // User provisioning state
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [newTier, setNewTier] = useState<WorkspaceTier>('personal');
  const [creatingUser, setCreatingUser] = useState(false);
  const [createUserErr, setCreateUserErr] = useState<string | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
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

  const checkAuthFailure = useCallback((res: Response): boolean => {
    if (res.status === 401 || res.status === 403) {
      setForbidden(true);
      return true;
    }
    return false;
  }, []);

  const loadOverview = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent ?? false;
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/admin/overview', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (res.status === 401 || res.status === 403) {
        setForbidden(true);
        return;
      }
      const data = await readJsonSafe<{
        admin: AuthUser;
        aiConfig: AiConfig;
        aiProfiles?: AiProviderProfile[];
        transcription?: {
          configured?: boolean;
          hasGeminiApiKey?: boolean;
          geminiApiKeyHint?: string | null;
          backupKeyCount?: number;
          keyCount?: number;
          geminiModel?: string;
          vocabulary?: string;
        };
        stats: AdminStats;
        users: AdminUserRow[];
        error?: string;
        message?: string;
      }>(res);
      if (!res.ok || !data) {
        setLoadError(extractError(data, 'Could not load admin dashboard.'));
        return;
      }
      setForbidden(false);
      setAdminUser(data.admin);
      setStats(data.stats);
      setUsers(Array.isArray(data.users) ? data.users : []);
      const profiles = Array.isArray(data.aiProfiles) ? data.aiProfiles : [];
      setAiProfiles(profiles);
      const maskedConfig = toMaskedDraft(data.aiConfig || EMPTY_AI_CONFIG);
      if (maskedConfig.activeProfileId) {
        const activeProf = profiles.find((pr) => pr.id === maskedConfig.activeProfileId);
        if (activeProf) {
          setEditingProfileId(activeProf.id);
          setProfileName(activeProf.name);
        } else {
          setEditingProfileId(null);
          setProfileName('');
        }
      } else {
        setEditingProfileId(null);
        setProfileName('');
      }
      setProfileNameError(null);
      setSavedAi(maskedConfig);
      setDraft(maskedConfig);
      setClearPrimaryKey(false);
      setClearBackupKeys(false);
      const cached = loadCachedModels(maskedConfig.endpointUrl);
      setFetchedModels(cached);
      setManualModelInput(false);
      const tr = data.transcription;
      setTrDraft({
        geminiApiKey: '',
        geminiApiKeys: [],
        geminiModel: tr?.geminiModel || 'gemini-transcribe-live-1',
        vocabulary: tr?.vocabulary || '',
        hasGeminiApiKey: Boolean(tr?.hasGeminiApiKey),
        geminiApiKeyHint: tr?.geminiApiKeyHint ?? null,
        backupKeyCount: typeof tr?.backupKeyCount === 'number' ? tr.backupKeyCount : 0,
        keyCount: typeof tr?.keyCount === 'number' ? tr.keyCount : 0,
        configured: Boolean(tr?.configured),
      });
      setClearGeminiKey(false);
      setClearGeminiBackupKeys(false);
    } catch {
      setLoadError('Network error while loading admin dashboard.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const handleSaveTranscription = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTranscription(true);
    try {
      const payload: Record<string, unknown> = {
        geminiModel: trDraft.geminiModel.trim() || 'gemini-transcribe-live-1',
        vocabulary: trDraft.vocabulary,
      };
      const typedKey = trDraft.geminiApiKey.trim();
      if (typedKey) {
        payload.geminiApiKey = typedKey;
      } else if (clearGeminiKey) {
        payload.clearGeminiApiKey = true;
      }
      const typedBackups = trDraft.geminiApiKeys.map((k) => k.trim()).filter(Boolean);
      if (typedBackups.length > 0) {
        payload.geminiApiKeys = typedBackups;
      } else if (clearGeminiBackupKeys) {
        payload.clearGeminiApiKeys = true;
      }
      const res = await fetch('/api/admin/transcription', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        transcription?: {
          configured?: boolean;
          hasGeminiApiKey?: boolean;
          geminiApiKeyHint?: string | null;
          backupKeyCount?: number;
          keyCount?: number;
          geminiModel?: string;
          vocabulary?: string;
        };
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.transcription) {
        const tr = data.transcription;
        setTrDraft({
          geminiApiKey: '',
          geminiApiKeys: [],
          geminiModel: tr.geminiModel || 'gemini-transcribe-live-1',
          vocabulary: tr.vocabulary || '',
          hasGeminiApiKey: Boolean(tr.hasGeminiApiKey),
          geminiApiKeyHint: tr.geminiApiKeyHint ?? null,
          backupKeyCount: typeof tr.backupKeyCount === 'number' ? tr.backupKeyCount : 0,
          keyCount: typeof tr.keyCount === 'number' ? tr.keyCount : 0,
          configured: Boolean(tr.configured),
        });
        setClearGeminiKey(false);
        setClearGeminiBackupKeys(false);
        showToast('Transcription settings saved.');
      } else {
        showToast(extractError(data, 'Failed to save transcription settings.'));
      }
    } catch {
      showToast('Network error while saving transcription settings.');
    } finally {
      setSavingTranscription(false);
    }
  };

  useEffect(() => {
    try {
      const stored =
        window.localStorage.getItem(ADMIN_THEME_KEY) ??
        window.localStorage.getItem(SHARED_THEME_KEY);
      const isDark =
        stored === 'dark' ||
        (stored === null && document.documentElement.classList.contains('dark'));
      setDarkMode(isDark);
      document.documentElement.classList.toggle('dark', isDark);
    } catch {
      // ignore storage errors; fall back to the current document theme
    }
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
    try {
      window.localStorage.setItem(ADMIN_THEME_KEY, next ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  };

  const modelOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = fetchedModels.map((m) => ({ value: m, label: m }));
    if (draft.model && !fetchedModels.includes(draft.model)) {
      opts.unshift({ value: draft.model, label: draft.model, badge: 'Current' });
    }
    return opts;
  }, [fetchedModels, draft.model]);

  const buildDraftTestConfig = () => {
    const { activeProfileId: _activeProfileId, ...rest } = buildAiConfigPayload(draft, {
      activeProfileId: null,
      clearPrimaryKey,
      clearBackupKeys,
    });
    return rest;
  };

  const applyPreset = (preset: 'openai' | 'openrouter' | 'ollama' | 'lmstudio') => {
    if (preset === 'openai') {
      // Custom presets keep any stored key unless the user replaces it explicitly.
      setClearPrimaryKey(false);
      setDraft((prev) => ({
        ...prev,
        provider: 'custom',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
        modelDisplayName: '',
      }));
    } else if (preset === 'openrouter') {
      setClearPrimaryKey(false);
      setDraft((prev) => ({
        ...prev,
        provider: 'custom',
        endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
        model: 'anthropic/claude-3.5-sonnet',
        modelDisplayName: '',
      }));
    } else {
      const hadStoredOrTypedKey = Boolean(draft.hasApiKey || draft.apiKey?.trim());
      setDraft((prev) => ({
        ...prev,
        provider: 'local',
        endpointUrl:
          preset === 'ollama'
            ? 'http://localhost:11434/v1/chat/completions'
            : 'http://localhost:1234/v1/chat/completions',
        model: preset === 'ollama' ? 'llama3.2' : 'local-model',
        modelDisplayName: '',
        apiKey: '',
      }));
      // Local presets clear the primary key field; mark the stored key for removal
      // so an old cloud key is not silently reused when saving.
      if (hadStoredOrTypedKey) setClearPrimaryKey(true);
    }
  };

  const handleFetchModels = async () => {
    if (!draft.endpointUrl.trim()) {
      setModelsNotice({ ok: false, msg: 'Enter an endpoint URL first.' });
      return;
    }
    setFetchingModels(true);
    setModelsNotice(null);
    try {
      const res = await fetch('/api/ai/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ aiConfig: buildDraftTestConfig() }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        models?: string[];
        source?: string;
        message?: string;
        error?: string;
      }>(res);
      const models = Array.isArray(data?.models)
        ? data!.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : [];
      if (res.ok && data?.ok && models.length > 0) {
        saveCachedModels(draft.endpointUrl, models);
        setFetchedModels(models);
        setManualModelInput(false);
        if (!draft.model || !models.includes(draft.model)) {
          setDraft((prev) => ({ ...prev, model: models[0] }));
        }
        setModelsNotice({
          ok: true,
          msg:
            typeof data.message === 'string' && data.message.trim()
              ? data.message
              : `Found ${models.length} model${models.length === 1 ? '' : 's'}.`,
        });
      } else {
        setModelsNotice({ ok: false, msg: extractError(data, 'No models found.') });
      }
    } catch {
      setModelsNotice({ ok: false, msg: 'Could not reach model list endpoint.' });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestConnection = async () => {
    if (!draft.endpointUrl.trim()) {
      setTestState({ ok: false, msg: 'Enter an OpenAI-compatible endpoint URL first.' });
      return;
    }
    setTesting(true);
    setTestState(null);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ aiConfig: buildDraftTestConfig() }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      const ok = Boolean(data?.ok);
      const msg = ok
        ? typeof data?.message === 'string' && data.message.trim()
          ? data.message
          : 'Connection succeeded.'
        : extractError(data, 'Endpoint unreachable.');
      setTestState({ ok, msg });
    } catch {
      setTestState({ ok: false, msg: 'Could not reach /api/ai/test.' });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.endpointUrl.trim()) {
      showToast('Enter a chat completions endpoint URL.');
      return;
    }
    if (!draft.model.trim()) {
      showToast('Enter a model name.');
      return;
    }
    setSavingAi(true);
    try {
      const payload = buildAiConfigPayload(draft, {
        activeProfileId: editingProfileId ?? draft.activeProfileId ?? null,
        clearPrimaryKey,
        clearBackupKeys,
      });
      const res = await fetch('/api/admin/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        aiConfig?: AiConfig;
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.aiConfig) {
        const masked = toMaskedDraft(data.aiConfig);
        // Build the profile sync payload before resetting flags/draft so newly
        // typed keys and explicit clears also reach the named profile.
        const profilePayload =
          editingProfileId && profileName.trim()
            ? buildAiConfigPayload(draft, {
                activeProfileId: editingProfileId,
                clearPrimaryKey,
                clearBackupKeys,
              })
            : null;

        setSavedAi(masked);
        setDraft(masked);
        setClearPrimaryKey(false);
        setClearBackupKeys(false);

        let profileSynced = false;
        let profileSyncError: string | null = null;
        if (editingProfileId && profilePayload) {
          try {
            const profRes = await fetch('/api/admin/ai/profiles', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({
                id: editingProfileId,
                name: profileName.trim(),
                aiConfig: profilePayload,
                activate: false,
              }),
            });
            if (checkAuthFailure(profRes)) return;
            const profData = await readJsonSafe<{
              profiles?: AiProviderProfile[];
              error?: string;
              message?: string;
            }>(profRes);
            if (profRes.status === 404) {
              await loadOverview({ silent: true });
              profileSyncError = 'The saved profile no longer exists and was removed from the list.';
            } else if (profRes.ok && Array.isArray(profData?.profiles)) {
              setAiProfiles(profData!.profiles);
              profileSynced = true;
            } else {
              profileSyncError = extractError(profData, 'Could not sync the saved profile.');
            }
          } catch {
            profileSyncError = 'Network error while syncing the saved profile.';
          }
        }

        if (editingProfileId && !profilePayload) {
          showToast(
            'Global AI configuration saved. Enter a profile name to update the saved profile.'
          );
        } else if (profileSyncError) {
          showToast(`Global AI saved, but profile sync failed: ${profileSyncError}`);
        } else if (profileSynced) {
          showToast('Global AI configuration and saved profile updated.');
        } else {
          showToast('Global AI configuration saved for all accounts.');
        }
      } else {
        showToast(extractError(data, 'Failed to save global AI settings.'));
      }
    } catch {
      showToast('Network error while saving AI settings.');
    } finally {
      setSavingAi(false);
    }
  };

  const handleSaveProfile = async (activate = false) => {
    const cleanName = profileName.trim();
    if (!cleanName) {
      const msg = 'Enter a profile name to save profile.';
      setProfileNameError(msg);
      showToast(msg);
      return;
    }
    if (!draft.endpointUrl.trim()) {
      showToast('Enter a chat completions endpoint URL first.');
      return;
    }
    if (!draft.model.trim()) {
      showToast('Enter a model name first.');
      return;
    }
    setProfileNameError(null);
    setSavingProfile(true);
    try {
      const payload = buildAiConfigPayload(draft, {
        activeProfileId: applyProfileActiveId(activate),
        clearPrimaryKey,
        clearBackupKeys,
      });
      const res = await fetch('/api/admin/ai/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          id: editingProfileId,
          name: cleanName,
          aiConfig: payload,
          activate,
        }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        profile?: AiProviderProfile;
        aiConfig?: AiConfig;
        profiles?: AiProviderProfile[];
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.profile) {
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        setEditingProfileId(data.profile.id);
        setProfileName(data.profile.name);
        setProfileNameError(null);
        setClearPrimaryKey(false);
        setClearBackupKeys(false);
        if (data.aiConfig) {
          const masked = toMaskedDraft(data.aiConfig);
          setSavedAi(masked);
          setDraft(masked);
        } else {
          // Keep the current active-profile pointer; refresh masked key metadata
          // from the saved profile so the placeholders stay accurate.
          setDraft(profileToDraft(data.profile, savedAi.activeProfileId ?? null));
        }
        showToast(
          activate
            ? `Saved and switched to "${data.profile.name}".`
            : `Saved provider profile "${data.profile.name}".`
        );
      } else {
        showToast(extractError(data, 'Failed to save provider profile.'));
      }
    } catch {
      showToast('Network error while saving provider profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  function applyProfileActiveId(activate: boolean): string | null {
    if (activate) return editingProfileId ?? draft.activeProfileId ?? null;
    return draft.activeProfileId ?? null;
  }

  const handleSwitchProfile = async (profile: AiProviderProfile) => {
    setSwitchingProfileId(profile.id);
    setTestState(null);
    setModelsNotice(null);
    try {
      const res = await fetch(`/api/admin/ai/profiles/${profile.id}`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        aiConfig?: AiConfig;
        profiles?: AiProviderProfile[];
        error?: string;
        message?: string;
      }>(res);
      if (res.status === 404) {
        await loadOverview({ silent: true });
        showToast(extractError(data, 'That saved provider no longer exists.'));
        return;
      }
      if (res.ok && data?.aiConfig) {
        const masked = toMaskedDraft(data.aiConfig);
        setSavedAi(masked);
        setDraft(masked);
        setEditingProfileId(profile.id);
        setProfileName(profile.name);
        setProfileNameError(null);
        setClearPrimaryKey(false);
        setClearBackupKeys(false);
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        showToast(`Switched active provider to "${profile.name}".`);
      } else {
        showToast(extractError(data, 'Failed to switch provider.'));
      }
    } catch {
      showToast('Network error while switching provider.');
    } finally {
      setSwitchingProfileId(null);
    }
  };

  const handleLoadProfileIntoEditor = (profile: AiProviderProfile) => {
    setDraft(profileToDraft(profile, profile.id));
    setEditingProfileId(profile.id);
    setProfileName(profile.name);
    setProfileNameError(null);
    setClearPrimaryKey(false);
    setClearBackupKeys(false);
    setTestState(null);
    setModelsNotice(null);
  };

  const handleStartNewProvider = () => {
    setEditingProfileId(null);
    setProfileName('');
    setProfileNameError(null);
    setDraft({
      ...EMPTY_AI_CONFIG,
      apiKeys: [],
      systemPrompt: draft.systemPrompt || EMPTY_AI_CONFIG.systemPrompt,
      activeProfileId: null,
      endpointConfigured: false,
      hasApiKey: false,
      apiKeyHint: null,
      backupKeyCount: 0,
    });
    setClearPrimaryKey(false);
    setClearBackupKeys(false);
    setTestState(null);
    setModelsNotice(null);
    showToast('Ready to configure a new provider. Your saved providers are untouched.');
  };

  const handleDeleteProfile = async (profile: AiProviderProfile) => {
    setPendingDeleteProfile(null);
    const wasActive = savedAi.activeProfileId === profile.id;
    try {
      const res = await fetch(`/api/admin/ai/profiles/${profile.id}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        profiles?: AiProviderProfile[];
        error?: string;
        message?: string;
      }>(res);
      if (res.status === 404) {
        await loadOverview({ silent: true });
        showToast(extractError(data, 'That saved provider no longer exists.'));
        return;
      }
      if (res.ok) {
        if (Array.isArray(data?.profiles)) {
          setAiProfiles(data!.profiles);
        } else {
          setAiProfiles((prev) => prev.filter((p) => p.id !== profile.id));
        }
        if (editingProfileId === profile.id) {
          setEditingProfileId(null);
          setProfileName('');
          setProfileNameError(null);
        }
        setClearPrimaryKey(false);
        setClearBackupKeys(false);
        if (wasActive) {
          // Backend clears active_profile_id and keeps the live settings intact.
          setSavedAi((prev) => ({ ...prev, activeProfileId: null }));
          setDraft((prev) => ({ ...prev, activeProfileId: null }));
          await loadOverview({ silent: true });
          showToast(
            `Deleted saved provider "${profile.name}". Current AI settings remain active.`
          );
        } else if (!Array.isArray(data?.profiles)) {
          await loadOverview({ silent: true });
          showToast(`Deleted saved provider "${profile.name}".`);
        } else {
          showToast(`Deleted saved provider "${profile.name}".`);
        }
      } else {
        showToast(extractError(data, 'Failed to delete provider profile.'));
      }
    } catch {
      showToast('Network error while deleting provider profile.');
    }
  };

  const handleReindexAll = async () => {
    setReindexing(true);
    setReindexMsg(null);
    try {
      const res = await fetch('/api/admin/reindex', {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        notesIndexed?: number;
        chunksCreated?: number;
        embeddingsCreated?: number;
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.ok) {
        const msg = `Indexed ${data.notesIndexed ?? 0} note(s) across all workspaces into ${
          data.chunksCreated ?? 0
        } chunks (${data.embeddingsCreated ?? 0} vector embeddings).`;
        setReindexMsg(msg);
        showToast('Search index updated across all workspaces.');
        await loadOverview({ silent: true });
      } else {
        setReindexMsg(extractError(data, 'Re-indexing failed.'));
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
    setCreateUserErr(null);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          name: newName.trim(),
          email: newEmail.trim(),
          password: newPassword,
          role: newRole,
          tier: newTier,
        }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ user?: AdminUserRow; error?: string; message?: string }>(
        res
      );
      if (res.ok && data?.user) {
        const created = data.user;
        setUsers((prev) => [...prev, created]);
        setStats((s) => (s ? { ...s, totalUsers: s.totalUsers + 1 } : s));
        setNewName('');
        setNewEmail('');
        setNewPassword('');
        setNewRole('member');
        setNewTier('personal');
        setCreateUserErr(null);
        showToast(`Created account for ${created.email}`);
      } else {
        const msg = extractError(data, 'Could not create user.');
        setCreateUserErr(msg);
        showToast(msg);
      }
    } catch {
      const msg = 'Network error while creating user.';
      setCreateUserErr(msg);
      showToast(msg);
    } finally {
      setCreatingUser(false);
    }
  };

  const handleRoleChange = async (userId: string, role: 'admin' | 'member') => {
    setUsersError(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ role }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        user?: { role?: UserRole; tier?: WorkspaceTier };
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.user) {
        const nextRole = data.user.role ?? role;
        setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, role: nextRole } : u)));
        showToast('Updated account role.');
      } else {
        const msg = extractError(data, 'Could not update role.');
        setUsersError(msg);
        showToast(msg);
      }
    } catch {
      const msg = 'Network error while updating role.';
      setUsersError(msg);
      showToast(msg);
    }
  };

  const handleTierChange = async (userId: string, tier: WorkspaceTier) => {
    setUsersError(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ tier }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        user?: { role?: UserRole; tier?: WorkspaceTier };
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.user) {
        const nextTier = data.user.tier ?? tier;
        setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, tier: nextTier } : u)));
        showToast('Updated workspace tier.');
      } else {
        const msg = extractError(data, 'Could not update tier.');
        setUsersError(msg);
        showToast(msg);
      }
    } catch {
      const msg = 'Network error while updating tier.';
      setUsersError(msg);
      showToast(msg);
    }
  };

  const handleDeleteUser = async (target: AdminUserRow) => {
    setPendingDeleteUser(null);
    setUsersError(null);
    try {
      const res = await fetch(`/api/admin/users/${target.id}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ ok?: boolean; error?: string; message?: string }>(res);
      if (res.ok && data?.ok) {
        setUsers((prev) => prev.filter((u) => u.id !== target.id));
        setStats((s) => (s ? { ...s, totalUsers: Math.max(0, s.totalUsers - 1) } : s));
        showToast(`Removed ${target.email}`);
      } else {
        const msg = extractError(data, 'Could not delete account.');
        setUsersError(msg);
        showToast(msg);
      }
    } catch {
      const msg = 'Network error while deleting account.';
      setUsersError(msg);
      showToast(msg);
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
        credentials: 'same-origin',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      const data = await readJsonSafe<{ user?: AuthUser; error?: string; message?: string }>(res);
      if (!res.ok) {
        setLoginErr(extractError(data, 'Invalid credentials.'));
      } else if (!data?.user?.isAdmin) {
        // Login sets a session cookie even for members; end that session right
        // away so a non-admin login never leaves an active member session here.
        try {
          await fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'same-origin',
          });
        } catch {
          // best effort cleanup
        }
        setLoginErr('This account does not have administrator privileges.');
      } else {
        setLoginPassword('');
        await loadOverview();
      }
    } catch {
      setLoginErr('Network error while signing in.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleCopyMcpJson = async (json: string) => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(json);
      showToast('MCP JSON copied');
    } catch {
      showToast('Could not copy MCP JSON. Copy it manually.');
    }
  };

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'folio-notes': {
          command: 'npx',
          args: ['-y', 'folio-mcp-server', '--db', MCP_DB_URL_PLACEHOLDER],
        },
      },
    },
    null,
    2
  );

  // Masked draft key metadata
  const storedBackupCount = draft.backupKeyCount ?? 0;
  const newBackupKeys = (draft.apiKeys || []).filter((k) => k.trim().length > 0).length;
  const trKeyCount = trDraft.keyCount || (trDraft.hasGeminiApiKey ? 1 : 0);
  const trTypedBackupCount = trDraft.geminiApiKeys.filter((k) => k.trim().length > 0).length;
  const trTranscriptionStatus = trDraft.hasGeminiApiKey
    ? `${trKeyCount} key${trKeyCount === 1 ? '' : 's'} configured${
        trDraft.geminiApiKeyHint
          ? ` (primary ${trDraft.geminiApiKeyHint}${
              trDraft.backupKeyCount > 0
                ? ` + ${trDraft.backupKeyCount} backup${trDraft.backupKeyCount === 1 ? '' : 's'}`
                : ''
            })`
          : ''
      }.`
    : 'Gemini Live engine is disabled until a key is saved.';
  const primaryKeyPlaceholder = draft.hasApiKey
    ? `Stored key${draft.apiKeyHint ? ` (${draft.apiKeyHint})` : ''} — leave blank to keep`
    : 'Enter API key';
  const modelUsesSelect = fetchedModels.length > 0 && !manualModelInput;

  if (loading) {
    return (
      <div className="min-h-screen bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-50 flex items-center justify-center">
        <div
          className="flex items-center gap-2.5 text-sm text-ink-500 dark:text-paper-300"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="w-4 h-4 animate-spin text-accent-600" aria-hidden="true" />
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
              <Lock className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-base font-semibold">Admin Access Required</h1>
              <p className="text-xs text-ink-500 dark:text-ink-400">
                Sign in with an Owner or Admin account to configure Folio.
              </p>
            </div>
          </div>

          <form onSubmit={handleAdminSignIn} className="space-y-3 text-xs" noValidate>
            <div>
              <label htmlFor="admin-login-email" className="block font-semibold mb-1">
                Admin Email
              </label>
              <input
                id="admin-login-email"
                type="email"
                required
                autoComplete="username"
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="owner@company.com"
                className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
            </div>
            <div>
              <label htmlFor="admin-login-password" className="block font-semibold mb-1">
                Password
              </label>
              <input
                id="admin-login-password"
                type="password"
                required
                autoComplete="current-password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
            </div>
            {loginErr && (
              <div
                role="alert"
                className="p-2.5 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]"
              >
                {loginErr}
              </div>
            )}
            <button
              type="submit"
              disabled={loginBusy}
              aria-busy={loginBusy}
              className="w-full h-9 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {loginBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>Sign In to Admin Console</span>
            </button>
          </form>

          <div className="pt-3 border-t border-paper-200 dark:border-ink-800 flex justify-between items-center text-xs">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-ink-600 dark:text-ink-300 hover:text-ink-950 dark:hover:text-paper-50"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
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
            <Shield className="w-4 h-4" aria-hidden="true" />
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
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-pressed={darkMode}
          >
            {darkMode ? (
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
          <Link
            href="/"
            className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to Workspace</span>
          </Link>
        </div>
      </header>

      <div className="flex flex-1 min-h-0 flex-col md:flex-row max-w-7xl w-full mx-auto">
        {/* Admin Navigation Rail */}
        <aside
          aria-label="Admin sections"
          className="md:w-60 shrink-0 p-4 md:border-r border-b md:border-b-0 border-paper-200 dark:border-ink-800 flex md:flex-col gap-1.5 overflow-x-auto"
        >
          {([
            ['overview', 'Overview', LayoutDashboard],
            ['ai', 'AI Configuration', Cpu],
            ['transcription', 'Transcription', Mic],
            ['users', 'Users & Roles', Users],
            ['system', 'System & Security', ShieldCheck],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSection(key)}
              aria-current={section === key ? 'page' : undefined}
              className={`px-3 py-2 r-control text-left text-xs font-medium inline-flex items-center gap-2.5 whitespace-nowrap transition-colors ${
                section === key
                  ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 shadow-sm'
                  : 'text-ink-600 dark:text-ink-300 hover:bg-paper-200/70 dark:hover:bg-ink-800/70'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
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
            <div
              role="alert"
              className="p-3 r-panel border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300"
            >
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
                    <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Configure Global AI</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
                    <span>Global AI Model</span>
                    <Cpu className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  </div>
                  <div className="text-sm font-semibold truncate" title={savedAi.model}>
                    {savedAi.endpointUrl
                      ? savedAi.modelDisplayName || savedAi.model || 'Configured'
                      : 'Not configured'}
                  </div>
                  <div className="text-[11px] text-ink-500 dark:text-ink-400 truncate">
                    {savedAi.modelDisplayName && savedAi.model ? (
                      <>
                        <span className="font-mono">{savedAi.model}</span> ·{' '}
                        {savedAi.provider === 'custom' ? 'Custom HTTPS' : 'Local Endpoint'}
                      </>
                    ) : (
                      <>{savedAi.provider === 'custom' ? 'Custom HTTPS' : 'Local Endpoint'}</>
                    )}
                  </div>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
                    <span>Registered Accounts</span>
                    <Users className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  </div>
                  <div className="text-xl font-semibold tabular-nums">{stats.totalUsers}</div>
                  <div className="text-[11px] text-ink-500 dark:text-ink-400">Managed centrally</div>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
                    <span>Total Notes</span>
                    <FileText className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  </div>
                  <div className="text-xl font-semibold tabular-nums">{stats.totalNotes}</div>
                  <div className="text-[11px] text-ink-500 dark:text-ink-400">
                    Across {stats.totalNotebooks} notebook(s)
                  </div>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
                    <span>Search Index</span>
                    <Activity className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  </div>
                  <div className="text-xl font-semibold tabular-nums">{stats.totalChunks}</div>
                  <div className="text-[11px] text-ink-500 dark:text-ink-400">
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
                  <p className="text-xs text-ink-600 dark:text-ink-300 leading-relaxed">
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
                      onClick={handleTestConnection}
                      disabled={testing}
                      aria-busy={testing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      <span>{testing ? 'Testing' : 'Test Connection'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReindexAll}
                      disabled={reindexing}
                      aria-busy={reindexing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {reindexing && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>{reindexing ? 'Indexing' : 'Re-index All Workspaces'}</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400">
                    Tests the current draft configuration (stored keys are used if left blank).
                  </p>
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
                        <span className="text-ink-600 dark:text-ink-300">{label}</span>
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
                    <Bookmark className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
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
                    <Plus className="w-3 h-3" aria-hidden="true" />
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
                      const totalKeys =
                        typeof prof.hasApiKey === 'boolean' ||
                        typeof prof.backupKeyCount === 'number'
                          ? (prof.hasApiKey ? 1 : 0) + (prof.backupKeyCount || 0)
                          : (prof.apiKey ? 1 : 0) + (prof.apiKeys?.length || 0);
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
                              {prof.modelDisplayName
                                ? `${prof.modelDisplayName}${prof.model ? ` (${prof.model})` : ''}`
                                : prof.model || 'No model'}{' '}
                              · {hostLabel || 'No URL'}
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
                                  aria-label={`Switch active provider to ${prof.name}`}
                                  aria-busy={switchingProfileId === prof.id}
                                  className="r-tag px-2 py-0.5 text-[10px] font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1"
                                >
                                  {switchingProfileId === prof.id && (
                                    <Loader2 className="w-2.5 h-2.5 animate-spin" aria-hidden="true" />
                                  )}
                                  <span>Switch</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleLoadProfileIntoEditor(prof)}
                                aria-label={`Load provider profile ${prof.name} into the editor`}
                                aria-pressed={isEditing}
                                className="r-tag px-2 py-0.5 text-[10px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200"
                              >
                                {isEditing ? 'Editing' : 'Load'}
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => setPendingDeleteProfile(prof)}
                              aria-label={`Delete saved provider ${prof.name}`}
                              className="p-1 r-tag text-ink-500 dark:text-ink-400 hover:text-red-600 transition-colors"
                            >
                              <Trash2 className="w-3 h-3" aria-hidden="true" />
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
                <div className="flex flex-col sm:flex-row sm:items-start gap-2 pb-3 border-b border-paper-200 dark:border-ink-800">
                  <div className="flex-1">
                    <label htmlFor="admin-profile-name" className="block font-semibold mb-1">
                      Provider Profile Name{' '}
                      <span className="font-normal text-ink-500 dark:text-ink-400">
                        ({editingProfileId ? 'updating saved profile' : 'save to switch later without losing settings'})
                      </span>
                    </label>
                    <input
                      id="admin-profile-name"
                      type="text"
                      value={profileName}
                      onChange={(e) => {
                        setProfileName(e.target.value);
                        if (profileNameError) setProfileNameError(null);
                      }}
                      placeholder="e.g. Local Ollama, OpenRouter Luna, OpenAI Primary"
                      aria-invalid={profileNameError ? true : undefined}
                      aria-describedby={
                        profileNameError ? 'admin-profile-name-error' : 'admin-profile-name-help'
                      }
                      className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
                    />
                    {profileNameError ? (
                      <p
                        id="admin-profile-name-error"
                        role="alert"
                        className="mt-1 text-[11px] text-red-700 dark:text-red-300"
                      >
                        {profileNameError}
                      </p>
                    ) : (
                      <p
                        id="admin-profile-name-help"
                        className="mt-1 text-[11px] text-ink-500 dark:text-ink-400"
                      >
                        {editingProfileId
                          ? 'Saving global settings updates this named profile while the name is filled in.'
                          : 'Required to save a reusable profile. Saving global settings works without a profile name.'}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={savingProfile}
                    aria-busy={savingProfile}
                    onClick={() => void handleSaveProfile(false)}
                    className="h-9 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-60"
                  >
                    {savingProfile ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{editingProfileId ? 'Update Profile' : 'Save Profile'}</span>
                  </button>
                </div>
                <div>
                  <span id="admin-provider-mode-label" className="block font-semibold mb-1.5">
                    AI Provider Mode
                  </span>
                  <div
                    role="radiogroup"
                    aria-labelledby="admin-provider-mode-label"
                    className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                  >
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
                          name="admin-ai-provider"
                          value={val}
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
                    <label htmlFor="admin-endpoint-url" className="font-semibold">
                      Chat Completions Endpoint URL
                    </label>
                    <div className="flex items-center gap-1" role="group" aria-label="Endpoint presets">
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
                    id="admin-endpoint-url"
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
                        <label
                          htmlFor={modelUsesSelect ? 'admin-model-select' : 'admin-model-input'}
                          className="font-semibold"
                        >
                          Model
                        </label>
                        <div className="flex items-center gap-2">
                          {fetchedModels.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setManualModelInput((v) => !v)}
                              className="text-[10px] text-ink-600 dark:text-ink-300 hover:text-ink-900 dark:hover:text-paper-100 underline"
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
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>Fetch Models</span>
                          </button>
                        </div>
                      </div>

                      {modelUsesSelect ? (
                        <CustomSelect
                          id="admin-model-select"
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
                          id="admin-model-input"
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
                          role={modelsNotice.ok ? 'status' : 'alert'}
                          className={`mt-1 text-[11px] ${
                            modelsNotice.ok
                              ? 'text-accent-700 dark:text-emerald-300'
                              : 'text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {modelsNotice.msg}
                        </p>
                      )}
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label htmlFor="admin-model-display-name" className="font-semibold">
                          Model Display Name{' '}
                          <span className="font-normal text-ink-500 dark:text-ink-400">(optional)</span>
                        </label>
                      </div>
                      <input
                        id="admin-model-display-name"
                        type="text"
                        value={draft.modelDisplayName || ''}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, modelDisplayName: e.target.value }))
                        }
                        placeholder="e.g. DeepSeek Flash"
                        maxLength={120}
                        aria-describedby="admin-model-display-name-help"
                        className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
                      />
                      <p
                        id="admin-model-display-name-help"
                        className="mt-1 text-[11px] text-ink-500 dark:text-ink-400"
                      >
                        Friendly label shown to users in the workspace and chat instead of the model id.
                        Leave blank to show the model id.
                      </p>
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label htmlFor="admin-primary-key" className="font-semibold">
                          Primary API Key (optional for local)
                        </label>
                        {draft.hasApiKey && (
                          <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                            Stored
                          </span>
                        )}
                      </div>
                      <input
                        id="admin-primary-key"
                        type="password"
                        autoComplete="new-password"
                        value={draft.apiKey}
                        onChange={(e) => {
                          const value = e.target.value;
                          setDraft((prev) => ({ ...prev, apiKey: value }));
                          if (value.trim()) setClearPrimaryKey(false);
                        }}
                        placeholder={primaryKeyPlaceholder}
                        aria-describedby="admin-primary-key-help"
                        className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                      />
                      <div id="admin-primary-key-help" className="mt-1.5 space-y-1">
                        {draft.hasApiKey && !draft.apiKey.trim() && (
                          <label
                            htmlFor="admin-clear-primary-key"
                            className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                          >
                            <input
                              id="admin-clear-primary-key"
                              type="checkbox"
                              checked={clearPrimaryKey}
                              onChange={(e) => setClearPrimaryKey(e.target.checked)}
                              className="accent-[#2F5D50]"
                            />
                            <span>Clear stored key</span>
                          </label>
                        )}
                        {draft.apiKey.trim().length > 0 && (
                          <p className="text-[11px] text-ink-500 dark:text-ink-400">
                            A new key will replace the stored key when you save.
                          </p>
                        )}
                        {clearPrimaryKey && !draft.apiKey.trim() && draft.hasApiKey && (
                          <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                            The stored primary key will be removed when you save.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-paper-200 dark:border-ink-800 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                        <span className="font-semibold">Backup API Keys (Auto-Failover)</span>
                        {storedBackupCount > 0 && (
                          <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/20">
                            {storedBackupCount} stored
                          </span>
                        )}
                        {newBackupKeys > 0 && (
                          <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                            {newBackupKeys} new
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {storedBackupCount > 0 && (
                          <button
                            type="button"
                            aria-pressed={clearBackupKeys}
                            onClick={() => setClearBackupKeys((v) => !v)}
                            className={`inline-flex items-center gap-1 r-tag px-2 py-1 text-[11px] font-medium border transition-colors ${
                              clearBackupKeys
                                ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                                : 'border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-ink-700 dark:text-paper-200'
                            }`}
                          >
                            <span>
                              {clearBackupKeys
                                ? 'Keep stored backup keys'
                                : 'Clear stored backup keys'}
                            </span>
                          </button>
                        )}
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
                          <Plus className="w-3 h-3" aria-hidden="true" />
                          <span>Add Backup Key</span>
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-ink-500 dark:text-ink-400">
                      If the primary key hits a quota, billing, or rate limit (HTTP 429 / 401 / 402 / 403), Folio automatically switches to the next saved key in order.
                    </p>
                    {storedBackupCount > 0 && !clearBackupKeys && (
                      <p className="text-[11px] text-ink-600 dark:text-paper-300">
                        {storedBackupCount} backup key{storedBackupCount === 1 ? '' : 's'} stored — leave blank to keep; enter new keys to replace {storedBackupCount === 1 ? 'it' : 'them'}.
                      </p>
                    )}
                    {storedBackupCount > 0 && clearBackupKeys && newBackupKeys === 0 && (
                      <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                        All {storedBackupCount} stored backup key{storedBackupCount === 1 ? '' : 's'} will be removed when you save.
                      </p>
                    )}
                    {newBackupKeys > 0 && (
                      <p className="text-[11px] text-ink-500 dark:text-ink-400">
                        New keys replace the stored backup keys when you save.
                      </p>
                    )}
                    {(draft.apiKeys || []).length > 0 && (
                      <div className="space-y-2">
                        {(draft.apiKeys || []).map((bKey, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <label
                              htmlFor={`admin-backup-key-${idx}`}
                              className="shrink-0 w-16 text-[10px] font-mono text-ink-500 dark:text-ink-400"
                            >
                              New #{idx + 2}
                            </label>
                            <input
                              id={`admin-backup-key-${idx}`}
                              type="password"
                              autoComplete="new-password"
                              value={bKey}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraft((prev) => {
                                  const next = [...(prev.apiKeys || [])];
                                  next[idx] = val;
                                  return { ...prev, apiKeys: next };
                                });
                                if (val.trim()) setClearBackupKeys(false);
                              }}
                              placeholder={
                                storedBackupCount > 0
                                  ? `New backup key #${idx + 2} (replaces ${storedBackupCount} stored)`
                                  : `Backup API key #${idx + 2} (sk-...)`
                              }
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
                              aria-label={`Remove new backup key #${idx + 2}`}
                              className="h-9 w-9 shrink-0 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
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
                      <label htmlFor="admin-temperature" className="font-semibold">
                        Temperature
                      </label>
                      <span className="font-mono tabular-nums text-ink-500 dark:text-ink-400">
                        {draft.temperature}
                      </span>
                    </div>
                    <input
                      id="admin-temperature"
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
                    <label htmlFor="admin-tone-select" className="block font-semibold mb-1">
                      Default Response Style
                    </label>
                    <CustomSelect
                      id="admin-tone-select"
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
                  <label htmlFor="admin-system-prompt" className="block font-semibold mb-1">
                    Global System Prompt
                  </label>
                  <textarea
                    id="admin-system-prompt"
                    rows={3}
                    value={draft.systemPrompt}
                    onChange={(e) => setDraft((prev) => ({ ...prev, systemPrompt: e.target.value }))}
                    className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 leading-relaxed focus:outline-none focus:border-accent-600"
                  />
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

                <p className="text-[11px] text-ink-500 dark:text-ink-400">
                  <strong className="font-semibold">Test Connection</strong> tests the current draft configuration; stored keys are used when the key fields are left blank.
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-paper-200 dark:border-ink-800">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={testing}
                      aria-busy={testing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      <span>{testing ? 'Testing' : 'Test Connection'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReindexAll}
                      disabled={reindexing}
                      aria-busy={reindexing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {reindexing && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>{reindexing ? 'Indexing' : 'Re-index All'}</span>
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={savingAi}
                    aria-busy={savingAi}
                    className="h-8 px-4 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {savingAi && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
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
                  <UserPlus className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>Add Account</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <div>
                    <label htmlFor="admin-new-name" className="sr-only">
                      Full name
                    </label>
                    <input
                      id="admin-new-name"
                      type="text"
                      required
                      value={newName}
                      onChange={(e) => {
                        setNewName(e.target.value);
                        if (createUserErr) setCreateUserErr(null);
                      }}
                      placeholder="Full name"
                      className="w-full h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-new-email" className="sr-only">
                      Email address
                    </label>
                    <input
                      id="admin-new-email"
                      type="email"
                      required
                      autoComplete="off"
                      value={newEmail}
                      onChange={(e) => {
                        setNewEmail(e.target.value);
                        if (createUserErr) setCreateUserErr(null);
                      }}
                      placeholder="email@example.com"
                      className="w-full h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-new-password" className="sr-only">
                      Temporary password (minimum 6 characters)
                    </label>
                    <input
                      id="admin-new-password"
                      type="password"
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (createUserErr) setCreateUserErr(null);
                      }}
                      placeholder="Password (min 6 chars)"
                      className="w-full h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                    />
                  </div>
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
                      aria-busy={creatingUser}
                      className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-60"
                    >
                      {creatingUser ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>Add</span>
                    </button>
                  </div>
                </div>
                {createUserErr && (
                  <div
                    role="alert"
                    className="p-2.5 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]"
                  >
                    {createUserErr}
                  </div>
                )}
              </form>

              {usersError && (
                <div
                  role="alert"
                  className="p-3 r-panel border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-start justify-between gap-3"
                >
                  <span>{usersError}</span>
                  <button
                    type="button"
                    onClick={() => setUsersError(null)}
                    aria-label="Dismiss error"
                    className="shrink-0 p-0.5 r-tag text-red-600 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/50"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              <div className="r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 overflow-x-auto shadow-sm">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/70 text-[10px] uppercase tracking-wider text-ink-500 dark:text-ink-400">
                      <th scope="col" className="py-2.5 px-3.5 font-semibold">Account</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-32">Role</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-32">Tier</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-20 text-right">Notes</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-32">Joined</th>
                      <th scope="col" className="py-2.5 px-3.5 font-semibold w-16 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800">
                    {users.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-ink-500 dark:text-ink-400">
                          No registered accounts yet. The first account you register becomes the Owner.
                        </td>
                      </tr>
                    ) : (
                      users.map((u) => {
                        const isOwner = u.role === 'owner';
                        const isSelf = u.id === adminUser?.id;
                        return (
                          <tr key={u.id} className="hover:bg-paper-50/70 dark:hover:bg-ink-800/40">
                            <td className="py-2.5 px-3.5">
                              <div className="font-medium text-ink-900 dark:text-paper-100">{u.name}</div>
                              <div className="text-[11px] text-ink-500 dark:text-ink-400">{u.email}</div>
                            </td>
                            <td className="py-2 px-3">
                              {isOwner ? (
                                <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-semibold bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                                  <Shield className="w-3 h-3" aria-hidden="true" />
                                  Owner
                                </span>
                              ) : (
                                <CustomSelect
                                  value={u.role}
                                  onChange={(val) => void handleRoleChange(u.id, val as 'admin' | 'member')}
                                  disabled={isSelf}
                                  size="sm"
                                  fullWidth
                                  ariaLabel={
                                    isSelf
                                      ? `Role for ${u.email} (you cannot change your own role)`
                                      : `Role for ${u.email}`
                                  }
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
                                onChange={(val) => void handleTierChange(u.id, val as WorkspaceTier)}
                                disabled={isOwner}
                                size="sm"
                                fullWidth
                                ariaLabel={
                                  isOwner
                                    ? `Tier for ${u.email} (locked for the owner account)`
                                    : `Tier for ${u.email}`
                                }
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
                            <td className="py-2.5 px-3 text-[11px] text-ink-500 dark:text-ink-400 tabular-nums">
                              {new Date(u.createdAt).toLocaleDateString()}
                            </td>
                            <td className="py-2.5 px-3.5 text-right">
                              {!isOwner && !isSelf ? (
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteUser(u)}
                                  className="p-1.5 r-control text-ink-500 dark:text-ink-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                                  aria-label={`Delete ${u.email}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-ink-500 dark:text-ink-400">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'transcription' && (
            <div className="max-w-3xl space-y-5 text-xs">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Transcription</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Configure the Gemini Live transcription engine (<code className="font-mono">gemini-transcribe-live-1</code>),
                  which powers both live note transcription and chat voice input for every account. It detects the spoken language
                  automatically. Add optional backup keys and Folio tries them in order automatically when a key is rate-limited, out of
                  quota, or rejected. The transcription model is configured here only and is not shown in the workspace UI. Keys are
                  encrypted at rest and never sent to browsers — the server mints short-lived tokens per session.
                </p>
              </div>

              <form
                onSubmit={handleSaveTranscription}
                className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-4 shadow-sm"
              >
                <div>
                  <label htmlFor="admin-gemini-key" className="block font-semibold mb-1">
                    Gemini API Key
                  </label>
                  <input
                    id="admin-gemini-key"
                    type="password"
                    autoComplete="new-password"
                    value={trDraft.geminiApiKey}
                    onChange={(e) => {
                      const value = e.target.value;
                      setTrDraft((prev) => ({ ...prev, geminiApiKey: value }));
                      if (value.trim()) setClearGeminiKey(false);
                    }}
                    placeholder={
                      trDraft.hasGeminiApiKey
                        ? `Stored key${trDraft.geminiApiKeyHint ? ` (${trDraft.geminiApiKeyHint})` : ''} — leave blank to keep`
                        : 'AIza... (from Google AI Studio)'
                    }
                    className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                  />
                  <div className="mt-1.5 space-y-1">
                    {trDraft.hasGeminiApiKey && !trDraft.geminiApiKey.trim() && (
                      <label
                        htmlFor="admin-clear-gemini-key"
                        className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                      >
                        <input
                          id="admin-clear-gemini-key"
                          type="checkbox"
                          checked={clearGeminiKey}
                          onChange={(e) => setClearGeminiKey(e.target.checked)}
                          className="accent-[#2F5D50]"
                        />
                        <span>Clear stored Gemini key</span>
                      </label>
                    )}
                    {clearGeminiKey && !trDraft.geminiApiKey.trim() && trDraft.hasGeminiApiKey && (
                      <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                        The stored Gemini key will be removed when you save.
                      </p>
                    )}
                    <p className="text-[11px] text-ink-500 dark:text-ink-400">
                      Create a key in Google AI Studio and make sure the Gemini API is enabled for its project.
                    </p>
                  </div>
                </div>

                <div className="pt-2 border-t border-paper-200 dark:border-ink-800">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label htmlFor="admin-gemini-backup-keys" className="font-semibold">
                      Backup API Keys <span className="font-normal text-ink-500">(optional)</span>
                    </label>
                    {trDraft.backupKeyCount > 0 && (
                      <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/20">
                        {trDraft.backupKeyCount} stored
                      </span>
                    )}
                  </div>
                  <textarea
                    id="admin-gemini-backup-keys"
                    rows={2}
                    value={trDraft.geminiApiKeys.join('\n')}
                    onChange={(e) => {
                      const value = e.target.value;
                      setTrDraft((prev) => ({ ...prev, geminiApiKeys: value.split('\n') }));
                      if (value.trim()) setClearGeminiBackupKeys(false);
                    }}
                    placeholder="One key per line (AIza...); blank keeps stored backups"
                    aria-describedby="admin-gemini-backup-keys-help"
                    className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                  />
                  <div id="admin-gemini-backup-keys-help" className="mt-1.5 space-y-1">
                    {trDraft.backupKeyCount > 0 && (
                      <p className="text-[11px] text-ink-500 dark:text-ink-400">
                        {trDraft.backupKeyCount} backup key{trDraft.backupKeyCount === 1 ? '' : 's'} stored — leave blank to keep.
                      </p>
                    )}
                    {trDraft.backupKeyCount > 0 && trTypedBackupCount === 0 && (
                      <label
                        htmlFor="admin-clear-gemini-backup-keys"
                        className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                      >
                        <input
                          id="admin-clear-gemini-backup-keys"
                          type="checkbox"
                          checked={clearGeminiBackupKeys}
                          onChange={(e) => setClearGeminiBackupKeys(e.target.checked)}
                          className="accent-[#2F5D50]"
                        />
                        <span>Clear stored backup keys</span>
                      </label>
                    )}
                    {clearGeminiBackupKeys && trTypedBackupCount === 0 && trDraft.backupKeyCount > 0 && (
                      <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                        All {trDraft.backupKeyCount} stored backup key
                        {trDraft.backupKeyCount === 1 ? '' : 's'} will be removed when you save.
                      </p>
                    )}
                    {trTypedBackupCount > 0 && (
                      <p className="text-[11px] text-ink-500 dark:text-ink-400">
                        {trTypedBackupCount} new backup key{trTypedBackupCount === 1 ? '' : 's'} will replace the stored backup
                        keys when you save.
                      </p>
                    )}
                    <p className="text-[11px] text-ink-500 dark:text-ink-400">
                      Tried in order after the primary key when it is rate-limited, rejected, or out of quota. Up to 20 keys.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="admin-gemini-model" className="block font-semibold mb-1">
                      Gemini Live Model
                    </label>
                    <input
                      id="admin-gemini-model"
                      type="text"
                      value={trDraft.geminiModel}
                      onChange={(e) => setTrDraft((prev) => ({ ...prev, geminiModel: e.target.value }))}
                      placeholder="gemini-transcribe-live-1"
                      className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                    />
                    <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400">
                      Default <code className="font-mono">gemini-transcribe-live-1</code>. Leave as-is unless you need another Live transcription model.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="admin-gemini-vocab" className="block font-semibold mb-1">
                      Custom Vocabulary <span className="font-normal text-ink-500">(optional)</span>
                    </label>
                    <textarea
                      id="admin-gemini-vocab"
                      rows={2}
                      value={trDraft.vocabulary}
                      onChange={(e) => setTrDraft((prev) => ({ ...prev, vocabulary: e.target.value }))}
                      placeholder="Folio, Kubernetes, BigQuery"
                      className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                    />
                    <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400">
                      Comma or newline separated names, products, and jargon (up to 1,000 terms) to bias recognition.
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-paper-200 dark:border-ink-800">
                  <span className="text-[11px] text-ink-500 dark:text-ink-400">
                    {trTranscriptionStatus}
                  </span>
                  <button
                    type="submit"
                    disabled={savingTranscription}
                    aria-busy={savingTranscription}
                    className="h-8 px-4 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60 shrink-0"
                  >
                    {savingTranscription && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                    <span>{savingTranscription ? 'Saving' : 'Save Transcription Settings'}</span>
                  </button>
                </div>
              </form>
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
                    <KeyRound className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                    <span>Centralized AI Credentials</span>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
                    API keys are encrypted at rest using AES-256-GCM and resolved exclusively on the server. Regular accounts never receive your endpoint URL or API key.
                  </p>
                </div>

                <div className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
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
                    onClick={() => void handleCopyMcpJson(mcpJson)}
                    aria-label="Copy MCP server configuration JSON"
                    className="text-[11px] font-medium text-accent-600 dark:text-emerald-400 hover:underline"
                  >
                    Copy JSON
                  </button>
                </div>
                <p className="text-[11px] text-ink-500 dark:text-ink-400">
                  Connect external AI tools like Claude Desktop or Cursor to your Folio database. Replace the placeholders in <code className="font-mono">--db</code> with your own PostgreSQL connection string (the same value as <code className="font-mono">DATABASE_URL</code>). Real credentials are never embedded here.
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
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 px-3.5 py-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium shadow-lg inline-flex items-center gap-2 animate-menu-in"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 dark:text-accent-600" aria-hidden="true" />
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
