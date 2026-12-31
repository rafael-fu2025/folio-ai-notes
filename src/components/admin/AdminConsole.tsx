'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Ban,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  FileText,
  Globe,
  History,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageSquarePlus,
  Mic,
  Moon,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldCheck,
  Sun,
  Trash2,
  UserCheck,
  UserCog,
  UserPlus,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { getAvailableModelOptions, sanitizeModelOptions } from '@/lib/modelOptions';
import { makeLogoId } from '@/lib/logoLibrary';
import {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_VOICE,
  GEMINI_TTS_VOICES,
} from '@/lib/geminiTtsOptions';
import {
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_FISH_TTS_MODEL,
  DEFAULT_TTS_PROVIDER_ORDER,
  ELEVENLABS_TTS_MODELS,
  FISH_TTS_MODEL_OPTIONS,
  normalizeTtsProviderOrder,
  type TtsProviderId,
} from '@/lib/backupTts';
import {
  AiConfig,
  AiModelLogo,
  AiModelOption,
  AiProviderProfile,
  AuthUser,
  EMPTY_AI_CONFIG,
  UserRole,
  WorkspaceTier,
} from '@/lib/types';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { DropdownMenu } from '@/components/ui/DropdownMenu';
import { ModelOptionsEditor } from '@/components/admin/ModelOptionsEditor';
import { AiMonitoringPanel } from '@/components/admin/AiMonitoringPanel';
import { VoiceCreditsCard } from '@/components/admin/VoiceCreditsCard';
import {
  AdminOverviewPanel,
  type OverviewInsights,
} from '@/components/admin/AdminOverviewPanel';
import { TrafficPanel } from '@/components/admin/TrafficPanel';
import { FeedbackPanel } from '@/components/admin/FeedbackPanel';
import { EmailDeliveryLogPanel } from '@/components/admin/EmailDeliveryLogPanel';
import { WebSearchCreditsSection } from '@/components/admin/WebSearchCreditsCard';
import { KeyStrategySelect } from '@/components/admin/KeyStrategySelect';
import {
  DEFAULT_KEY_ROTATION_STRATEGY,
  normalizeKeyRotationStrategy,
  type KeyRotationStrategy,
} from '@/lib/keyRotationOptions';
import { TurnstileWidget } from '@/components/auth/TurnstileWidget';
import { SERVICE_CATALOG, type ServiceKey } from '@/lib/services';
import {
  adminSectionFromPathname,
  pathnameForAdminSection,
  type AdminSection,
} from '@/lib/workspaceRoutes';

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
  status?: 'active' | 'disabled';
  disabledAt?: number | null;
  disabledReason?: string;
  disabledServices?: ServiceKey[];
  lastLoginAt?: number | null;
  activeSessions?: number;
  noteCount: number;
  createdAt: number;
}

interface AuditEntry {
  id: string;
  actorId: string | null;
  actorEmail: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
  createdAt: number;
}

const MODELS_CACHE_KEY = 'folio:fetched-models:v1';
const ADMIN_THEME_KEY = 'folio-admin-theme';
const SHARED_THEME_KEY = 'folio-theme';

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
/**
 * Make logos already attached to configured models (legacy inline uploads or
 * profile models) immediately reusable in the library before the next save.
 */
function seedLogoLibrary(
  library: AiModelLogo[],
  models: AiModelOption[] | undefined
): AiModelLogo[] {
  const entries = Array.isArray(library) ? [...library] : [];
  const seenLogos = new Set(entries.map((entry) => entry.logo));
  const seenIds = new Set(entries.map((entry) => entry.id));
  const takenNames = new Set(entries.map((entry) => entry.name.toLowerCase()));
  for (const model of models || []) {
    const logo = (model.logo || '').trim();
    if (!logo || seenLogos.has(logo)) continue;
    let id = model.logoId && !seenIds.has(model.logoId) ? model.logoId : makeLogoId();
    while (seenIds.has(id)) id = makeLogoId();
    const baseName = (model.displayName || model.id || 'Logo').trim().slice(0, 72) || 'Logo';
    let name = baseName;
    let suffix = 2;
    while (takenNames.has(name.toLowerCase())) {
      name = `${baseName} ${suffix}`.slice(0, 80);
      suffix += 1;
    }
    entries.push({ id, name, logo, createdAt: Date.now() });
    seenLogos.add(logo);
    seenIds.add(id);
    takenNames.add(name.toLowerCase());
  }
  return entries;
}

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
    modelLogo: config.modelLogo || '',
    models: getAvailableModelOptions(config),
    apiKey: '',
    apiKeys: [],
    apiKeyStrategy: normalizeKeyRotationStrategy(config.apiKeyStrategy),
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
    backupKeyHints: Array.isArray(config.backupKeyHints) ? config.backupKeyHints : [],
  };
}

function profileToDraft(profile: AiProviderProfile, activeProfileId: string | null): AiConfig {
  return {
    provider: profile.provider === 'custom' ? 'custom' : 'local',
    endpointUrl: profile.endpointUrl || '',
    model: profile.model || '',
    modelDisplayName: profile.modelDisplayName || '',
    modelLogo: profile.modelLogo || '',
    models: getAvailableModelOptions(profile),
    apiKey: '',
    apiKeys: [],
    apiKeyStrategy: normalizeKeyRotationStrategy(profile.apiKeyStrategy),
    temperature: profile.temperature,
    tone: profile.tone,
    systemPrompt: profile.systemPrompt,
    activeProfileId,
    endpointConfigured: profile.endpointConfigured ?? Boolean(profile.endpointUrl),
    hasApiKey: Boolean(profile.hasApiKey),
    apiKeyHint: profile.apiKeyHint ?? null,
    backupKeyCount:
      typeof profile.backupKeyCount === 'number' ? profile.backupKeyCount : 0,
    backupKeyHints: Array.isArray(profile.backupKeyHints) ? profile.backupKeyHints : [],
  };
}

function StoredBackupKeyChips({
  hints,
  removedIndices,
  clearingAll,
  onToggleRemove,
}: {
  hints: string[];
  removedIndices: number[];
  clearingAll: boolean;
  onToggleRemove: (index: number) => void;
}) {
  if (!hints || hints.length === 0) return null;
  const removedSet = new Set(removedIndices);
  return (
    <div className="flex flex-wrap gap-1.5 my-1.5">
      {hints.map((hint, idx) => {
        const marked = clearingAll || removedSet.has(idx);
        return (
          <span
            key={`${hint}-${idx}`}
            className={`inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-mono border transition-colors ${
              marked
                ? 'bg-red-50/80 dark:bg-red-950/30 border-red-300 dark:border-red-900 text-red-700 dark:text-red-300 line-through opacity-80'
                : 'bg-paper-100 dark:bg-ink-800 border-paper-200 dark:border-ink-700 text-ink-700 dark:text-paper-200'
            }`}
          >
            <span>
              #{idx + 1} {hint}
            </span>
            {!clearingAll && (
              <button
                type="button"
                onClick={() => onToggleRemove(idx)}
                aria-label={
                  marked
                    ? `Keep stored backup key #${idx + 1} (${hint})`
                    : `Remove stored backup key #${idx + 1} (${hint}) on save`
                }
                title={marked ? 'Undo remove' : 'Remove on save'}
                className="ml-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 p-0.5"
              >
                <X className="w-2.5 h-2.5" aria-hidden="true" />
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

function toggleIndex(list: number[], idx: number): number[] {
  return list.includes(idx) ? list.filter((i) => i !== idx) : [...list, idx];
}

/**
 * Build the outgoing AI config payload. Blank key fields are omitted so the
 * server keeps stored secrets. New backup keys are appended to stored backups
 * unless clearBackupKeys is set (which clears stored backups first).
 */
function buildAiConfigPayload(
  config: AiConfig,
  opts: {
    activeProfileId: string | null;
    clearPrimaryKey: boolean;
    clearBackupKeys: boolean;
    removeApiKeyIndices?: number[];
  }
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    provider: config.provider,
    endpointUrl: config.endpointUrl.trim(),
    model: config.model.trim(),
    modelDisplayName: (config.modelDisplayName || '').trim(),
    modelLogo: config.modelLogo || '',
    models: sanitizeModelOptions(config.models),
    apiKeyStrategy: normalizeKeyRotationStrategy(config.apiKeyStrategy),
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

  if (opts.clearBackupKeys) {
    payload.clearApiKeys = true;
  } else if (opts.removeApiKeyIndices && opts.removeApiKeyIndices.length > 0) {
    payload.removeApiKeyIndices = opts.removeApiKeyIndices;
  }

  const typedBackups = (config.apiKeys || [])
    .map((k) => (k || '').trim())
    .filter(Boolean);
  if (typedBackups.length > 0) {
    payload.apiKeys = typedBackups;
  }

  return payload;
}

export function AdminConsole({ initialSection }: { initialSection?: AdminSection } = {}) {
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [section, setSectionState] = useState<AdminSection>(
    () =>
      initialSection ??
      (typeof window !== 'undefined'
        ? adminSectionFromPathname(window.location.pathname)
        : 'overview')
  );
  const setSection = useCallback((next: AdminSection) => {
    setSectionState(next);
    if (typeof window !== 'undefined') {
      const nextPath = pathnameForAdminSection(next);
      if (window.location.pathname !== nextPath) {
        try {
          window.history.pushState({ adminSection: next }, '', nextPath);
        } catch {
          // ignore history errors
        }
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setSectionState(adminSectionFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  const [darkMode, setDarkMode] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const [adminUser, setAdminUser] = useState<AuthUser | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [insights, setInsights] = useState<OverviewInsights | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);

  // Global AI configuration state (draft never holds stored plaintext keys)
  const [draft, setDraft] = useState<AiConfig>({ ...EMPTY_AI_CONFIG });
  const [savedAi, setSavedAi] = useState<AiConfig>({ ...EMPTY_AI_CONFIG });
  const [logoLibrary, setLogoLibrary] = useState<AiModelLogo[]>([]);
  const [clearPrimaryKey, setClearPrimaryKey] = useState(false);
  const [clearBackupKeys, setClearBackupKeys] = useState(false);
  const [removeAiBackupIndices, setRemoveAiBackupIndices] = useState<number[]>([]);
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
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    user: AdminUserRow;
    role: 'admin' | 'member';
  } | null>(null);
  const [pendingDisableUser, setPendingDisableUser] = useState<AdminUserRow | null>(null);
  const [disableReason, setDisableReason] = useState('');
  const [manageUserId, setManageUserId] = useState<string | null>(null);
  const [manageServices, setManageServices] = useState<ServiceKey[]>([]);
  const [savingManage, setSavingManage] = useState(false);
  const [userQuery, setUserQuery] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [usersPage, setUsersPage] = useState(1);
  const [usersPageSize, setUsersPageSize] = useState(10);
  const [busyUserAction, setBusyUserAction] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(25);

  // Global transcription settings (Gemini Live) & TTS backup providers
  const [trDraft, setTrDraft] = useState<{
    geminiApiKey: string;
    geminiApiKeys: string[];
    geminiKeyStrategy: KeyRotationStrategy;
    geminiModel: string;
    geminiTtsModel: string;
    geminiVoice: string;
    fishApiKey: string;
    fishApiKeys: string[];
    fishKeyStrategy: KeyRotationStrategy;
    fishModel: string;
    fishReferenceId: string;
    hasFishApiKey: boolean;
    fishApiKeyHint: string | null;
    fishBackupKeyCount: number;
    fishBackupKeyHints: string[];
    fishKeyCount: number;
    elevenlabsApiKey: string;
    elevenlabsApiKeys: string[];
    elevenlabsKeyStrategy: KeyRotationStrategy;
    elevenlabsVoiceId: string;
    elevenlabsModelId: string;
    hasElevenlabsApiKey: boolean;
    elevenlabsApiKeyHint: string | null;
    elevenlabsBackupKeyCount: number;
    elevenlabsBackupKeyHints: string[];
    elevenlabsKeyCount: number;
    ttsProviderOrder: TtsProviderId[];
    vocabulary: string;
    hasGeminiApiKey: boolean;
    geminiApiKeyHint: string | null;
    backupKeyCount: number;
    backupKeyHints: string[];
    keyCount: number;
    configured: boolean;
  }>({
    geminiApiKey: '',
    geminiApiKeys: [],
    geminiKeyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
    geminiModel: 'gemini-transcribe-live-1',
    geminiTtsModel: DEFAULT_GEMINI_TTS_MODEL,
    geminiVoice: DEFAULT_GEMINI_VOICE,
    fishApiKey: '',
    fishApiKeys: [],
    fishKeyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
    fishModel: DEFAULT_FISH_TTS_MODEL,
    fishReferenceId: '',
    hasFishApiKey: false,
    fishApiKeyHint: null,
    fishBackupKeyCount: 0,
    fishBackupKeyHints: [],
    fishKeyCount: 0,
    elevenlabsApiKey: '',
    elevenlabsApiKeys: [],
    elevenlabsKeyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
    elevenlabsVoiceId: DEFAULT_ELEVENLABS_VOICE_ID,
    elevenlabsModelId: DEFAULT_ELEVENLABS_MODEL,
    hasElevenlabsApiKey: false,
    elevenlabsApiKeyHint: null,
    elevenlabsBackupKeyCount: 0,
    elevenlabsBackupKeyHints: [],
    elevenlabsKeyCount: 0,
    ttsProviderOrder: [...DEFAULT_TTS_PROVIDER_ORDER],
    vocabulary: '',
    hasGeminiApiKey: false,
    geminiApiKeyHint: null,
    backupKeyCount: 0,
    backupKeyHints: [],
    keyCount: 0,
    configured: false,
  });
  const [clearGeminiKey, setClearGeminiKey] = useState(false);
  const [clearGeminiBackupKeys, setClearGeminiBackupKeys] = useState(false);
  const [removeGeminiBackupIndices, setRemoveGeminiBackupIndices] = useState<number[]>([]);
  const [clearFishKey, setClearFishKey] = useState(false);
  const [clearFishBackupKeys, setClearFishBackupKeys] = useState(false);
  const [removeFishBackupIndices, setRemoveFishBackupIndices] = useState<number[]>([]);
  const [clearElevenlabsKey, setClearElevenlabsKey] = useState(false);
  const [clearElevenlabsBackupKeys, setClearElevenlabsBackupKeys] = useState(false);
  const [removeElevenlabsBackupIndices, setRemoveElevenlabsBackupIndices] = useState<number[]>([]);
  const [savingTranscription, setSavingTranscription] = useState(false);
  const [voiceCreditsRefresh, setVoiceCreditsRefresh] = useState(0);

  type ProviderOption = { value: string; label: string; description?: string };
  const [fetchingGeminiModels, setFetchingGeminiModels] = useState(false);
  const [geminiLiveOptions, setGeminiLiveOptions] = useState<ProviderOption[]>([]);
  const [geminiTtsOptions, setGeminiTtsOptions] = useState<ProviderOption[]>([]);
  const [geminiFetchNotice, setGeminiFetchNotice] = useState<{ ok: boolean; msg: string } | null>(null);

  const [fetchingFishModels, setFetchingFishModels] = useState(false);
  const [fishModelOptions, setFishModelOptions] = useState<ProviderOption[]>([]);
  const [fishVoiceOptions, setFishVoiceOptions] = useState<ProviderOption[]>([]);
  const [fishFetchNotice, setFishFetchNotice] = useState<{ ok: boolean; msg: string } | null>(null);

  const [fetchingElevenModels, setFetchingElevenModels] = useState(false);
  const [elevenModelOptions, setElevenModelOptions] = useState<ProviderOption[]>([]);
  const [elevenVoiceOptions, setElevenVoiceOptions] = useState<ProviderOption[]>([]);
  const [elevenFetchNotice, setElevenFetchNotice] = useState<{ ok: boolean; msg: string } | null>(null);

  type TtsTestResult = { ok: boolean; msg: string; audioUrl?: string };
  const [testingTtsProvider, setTestingTtsProvider] = useState<'gemini' | 'fish' | 'elevenlabs' | null>(null);
  const [ttsTestResults, setTtsTestResults] = useState<
    Partial<Record<'gemini' | 'fish' | 'elevenlabs', TtsTestResult>>
  >({});

  // Web search settings (Serper) for the assistant's web tools
  const [wsDraft, setWsDraft] = useState<{
    serperApiKey: string;
    /** New backup keys being typed (one input per key); blank keeps stored backups. */
    serperApiKeys: string[];
    hasSerperApiKey: boolean;
    serperApiKeyHint: string | null;
    backupKeyCount: number;
    backupKeyHints: string[];
    keyCount: number;
    keyStrategy: KeyRotationStrategy;
    configured: boolean;
    source: 'admin' | 'env' | 'none';
    keyWarning: string | null;
  }>({
    serperApiKey: '',
    serperApiKeys: [],
    hasSerperApiKey: false,
    serperApiKeyHint: null,
    backupKeyCount: 0,
    backupKeyHints: [],
    keyCount: 0,
    keyStrategy: DEFAULT_KEY_ROTATION_STRATEGY,
    configured: false,
    source: 'none',
    keyWarning: null,
  });
  const [clearSerperKey, setClearSerperKey] = useState(false);
  const [clearSerperBackupKeys, setClearSerperBackupKeys] = useState(false);
  const [removeSerperBackupIndices, setRemoveSerperBackupIndices] = useState<number[]>([]);
  const [savingWebSearch, setSavingWebSearch] = useState(false);
  const [testingWebSearch, setTestingWebSearch] = useState(false);
  const [webSearchTest, setWebSearchTest] = useState<{ ok: boolean; msg: string } | null>(null);

  // Email (Google SMTP) status — credentials come from .env.local
  const [emailDraft, setEmailDraft] = useState<{
    configured: boolean;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    from: string;
    appUrl: string;
    logoUrl: string;
    logoDarkUrl: string;
    hasPassword: boolean;
    missing: string[];
  }>({
    configured: false,
    host: '',
    port: 465,
    secure: true,
    user: '',
    from: '',
    appUrl: '',
    logoUrl: '',
    logoDarkUrl: '',
    hasPassword: false,
    missing: [],
  });
  const [emailTestTo, setEmailTestTo] = useState('');
  const [testingEmail, setTestingEmail] = useState(false);
  const [emailTest, setEmailTest] = useState<{ ok: boolean; msg: string } | null>(null);
  const [emailLogRefresh, setEmailLogRefresh] = useState(0);
  const [wsCreditsRefresh, setWsCreditsRefresh] = useState(0);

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
  const [loginMfaRequired, setLoginMfaRequired] = useState(false);
  const [loginTotpCode, setLoginTotpCode] = useState('');
  const [loginTurnstileSiteKey, setLoginTurnstileSiteKey] = useState<string | null>(null);
  const [loginTurnstileToken, setLoginTurnstileToken] = useState('');
  const [loginTurnstileReset, setLoginTurnstileReset] = useState(0);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);

  useEffect(() => {
    if (!forbidden) return;
    let cancelled = false;
    fetch('/api/auth/providers', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { turnstileSiteKey?: string | null } | null) => {
        if (!cancelled && data?.turnstileSiteKey) {
          setLoginTurnstileSiteKey(data.turnstileSiteKey);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [forbidden]);

  const showToast = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok });
    setTimeout(() => {
      setToast((curr) => (curr && curr.msg === msg && curr.ok === ok ? null : curr));
    }, 3200);
  }, []);

  const checkAuthFailure = useCallback((res: Response): boolean => {
    if (res.status === 401 || res.status === 403) {
      setForbidden(true);
      return true;
    }
    return false;
  }, []);

  const handleModelsChange = useCallback((models: AiModelOption[], activeModel: string) => {
    // Keep display names untrimmed while the user is typing; payload
    // sanitization trims and validates everything on save.
    const next = models.map((m) => {
      const option: AiModelOption = {
        id: m.id.trim().slice(0, 200),
        displayName: (m.displayName || '').slice(0, 120),
        logo: m.logo || '',
      };
      if (m.logoId) option.logoId = m.logoId;
      if (m.disabled) option.disabled = true;
      return option;
    });
    const active = next.find((m) => m.id === activeModel) ?? next[0];
    setDraft((prev) => ({
      ...prev,
      models: next,
      model: active?.id || '',
      modelDisplayName: active?.displayName || '',
      modelLogo: active?.logo || '',
    }));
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
        logoLibrary?: AiModelLogo[];
        transcription?: {
          configured?: boolean;
          hasGeminiApiKey?: boolean;
          geminiApiKeyHint?: string | null;
          backupKeyCount?: number;
          backupKeyHints?: string[];
          keyCount?: number;
          geminiModel?: string;
          geminiTtsModel?: string;
          geminiVoice?: string;
          hasFishApiKey?: boolean;
          fishApiKeyHint?: string | null;
          fishBackupKeyCount?: number;
          fishBackupKeyHints?: string[];
          fishKeyCount?: number;
          fishKeyStrategy?: KeyRotationStrategy;
          fishModel?: string;
          fishReferenceId?: string;
          hasElevenlabsApiKey?: boolean;
          elevenlabsApiKeyHint?: string | null;
          elevenlabsBackupKeyCount?: number;
          elevenlabsBackupKeyHints?: string[];
          elevenlabsKeyCount?: number;
          elevenlabsKeyStrategy?: KeyRotationStrategy;
          elevenlabsVoiceId?: string;
          elevenlabsModelId?: string;
          geminiKeyStrategy?: KeyRotationStrategy;
          ttsProviderOrder?: TtsProviderId[];
          vocabulary?: string;
        };
        webSearch?: {
          configured?: boolean;
          hasSerperApiKey?: boolean;
          serperApiKeyHint?: string | null;
          backupKeyCount?: number;
          backupKeyHints?: string[];
          keyCount?: number;
          keyStrategy?: KeyRotationStrategy;
          source?: 'admin' | 'env' | 'none';
          keyWarning?: string | null;
        };
        email?: {
          configured?: boolean;
          host?: string;
          port?: number;
          secure?: boolean;
          user?: string;
          from?: string;
          appUrl?: string;
          logoUrl?: string;
          logoDarkUrl?: string;
          hasPassword?: boolean;
          missing?: string[];
        };
        stats: AdminStats;
        insights?: OverviewInsights;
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
      setInsights(data.insights ?? null);
      setUsers(Array.isArray(data.users) ? data.users : []);
      const profiles = Array.isArray(data.aiProfiles) ? data.aiProfiles : [];
      setAiProfiles(profiles);
      setLogoLibrary(
        seedLogoLibrary(
          Array.isArray(data.logoLibrary)
            ? data.logoLibrary
            : Array.isArray(data.aiConfig?.logoLibrary)
            ? data.aiConfig.logoLibrary
            : [],
          data.aiConfig?.models
        )
      );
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
      setRemoveAiBackupIndices([]);
      const cached = loadCachedModels(maskedConfig.endpointUrl);
      setFetchedModels(cached);
      setManualModelInput(false);
      const tr = data.transcription;
      setTrDraft({
        geminiApiKey: '',
        geminiApiKeys: [],
        geminiKeyStrategy: normalizeKeyRotationStrategy(tr?.geminiKeyStrategy),
        geminiModel: tr?.geminiModel || 'gemini-transcribe-live-1',
        geminiTtsModel: tr?.geminiTtsModel || DEFAULT_GEMINI_TTS_MODEL,
        geminiVoice: tr?.geminiVoice || DEFAULT_GEMINI_VOICE,
        fishApiKey: '',
        fishApiKeys: [],
        fishKeyStrategy: normalizeKeyRotationStrategy(tr?.fishKeyStrategy),
        fishModel: tr?.fishModel || DEFAULT_FISH_TTS_MODEL,
        fishReferenceId: tr?.fishReferenceId || '',
        hasFishApiKey: Boolean(tr?.hasFishApiKey),
        fishApiKeyHint: tr?.fishApiKeyHint ?? null,
        fishBackupKeyCount: typeof tr?.fishBackupKeyCount === 'number' ? tr.fishBackupKeyCount : 0,
        fishBackupKeyHints: Array.isArray(tr?.fishBackupKeyHints) ? tr.fishBackupKeyHints : [],
        fishKeyCount: typeof tr?.fishKeyCount === 'number' ? tr.fishKeyCount : 0,
        elevenlabsApiKey: '',
        elevenlabsApiKeys: [],
        elevenlabsKeyStrategy: normalizeKeyRotationStrategy(tr?.elevenlabsKeyStrategy),
        elevenlabsVoiceId: tr?.elevenlabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
        elevenlabsModelId: tr?.elevenlabsModelId || DEFAULT_ELEVENLABS_MODEL,
        hasElevenlabsApiKey: Boolean(tr?.hasElevenlabsApiKey),
        elevenlabsApiKeyHint: tr?.elevenlabsApiKeyHint ?? null,
        elevenlabsBackupKeyCount:
          typeof tr?.elevenlabsBackupKeyCount === 'number' ? tr.elevenlabsBackupKeyCount : 0,
        elevenlabsBackupKeyHints: Array.isArray(tr?.elevenlabsBackupKeyHints)
          ? tr.elevenlabsBackupKeyHints
          : [],
        elevenlabsKeyCount: typeof tr?.elevenlabsKeyCount === 'number' ? tr.elevenlabsKeyCount : 0,
        ttsProviderOrder: normalizeTtsProviderOrder(tr?.ttsProviderOrder),
        vocabulary: tr?.vocabulary || '',
        hasGeminiApiKey: Boolean(tr?.hasGeminiApiKey),
        geminiApiKeyHint: tr?.geminiApiKeyHint ?? null,
        backupKeyCount: typeof tr?.backupKeyCount === 'number' ? tr.backupKeyCount : 0,
        backupKeyHints: Array.isArray(tr?.backupKeyHints) ? tr.backupKeyHints : [],
        keyCount: typeof tr?.keyCount === 'number' ? tr.keyCount : 0,
        configured: Boolean(tr?.configured),
      });
      setClearGeminiKey(false);
      setClearGeminiBackupKeys(false);
      setRemoveGeminiBackupIndices([]);
      setClearFishKey(false);
      setClearFishBackupKeys(false);
      setRemoveFishBackupIndices([]);
      setClearElevenlabsKey(false);
      setClearElevenlabsBackupKeys(false);
      setRemoveElevenlabsBackupIndices([]);
      const ws = data.webSearch;
      setWsDraft({
        serperApiKey: '',
        serperApiKeys: [],
        hasSerperApiKey: Boolean(ws?.hasSerperApiKey),
        serperApiKeyHint: ws?.serperApiKeyHint ?? null,
        backupKeyCount: typeof ws?.backupKeyCount === 'number' ? ws.backupKeyCount : 0,
        backupKeyHints: Array.isArray(ws?.backupKeyHints) ? ws.backupKeyHints : [],
        keyCount: typeof ws?.keyCount === 'number' ? ws.keyCount : 0,
        keyStrategy: normalizeKeyRotationStrategy(ws?.keyStrategy),
        configured: Boolean(ws?.configured),
        source: ws?.source === 'admin' || ws?.source === 'env' ? ws.source : 'none',
        keyWarning: typeof ws?.keyWarning === 'string' ? ws.keyWarning : null,
      });
      setClearSerperKey(false);
      setClearSerperBackupKeys(false);
      setRemoveSerperBackupIndices([]);
      const em = data.email;
      setEmailDraft({
        configured: Boolean(em?.configured),
        host: typeof em?.host === 'string' ? em.host : '',
        port: typeof em?.port === 'number' ? em.port : 465,
        secure: em?.secure !== false,
        user: typeof em?.user === 'string' ? em.user : '',
        from: typeof em?.from === 'string' ? em.from : '',
        appUrl: typeof em?.appUrl === 'string' ? em.appUrl : '',
        logoUrl: typeof em?.logoUrl === 'string' ? em.logoUrl : '',
        logoDarkUrl: typeof em?.logoDarkUrl === 'string' ? em.logoDarkUrl : '',
        hasPassword: Boolean(em?.hasPassword),
        missing: Array.isArray(em?.missing) ? em.missing : [],
      });
      setEmailTest(null);
      setEmailTestTo((prev) => prev || data.admin?.email || '');
    } catch {
      setLoadError('Network error while loading admin dashboard.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const handleSaveWebSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWebSearch(true);
    setWebSearchTest(null);
    try {
      const payload: Record<string, unknown> = {
        keyStrategy: wsDraft.keyStrategy,
      };
      const typedKey = wsDraft.serperApiKey.trim();
      if (typedKey) {
        payload.serperApiKey = typedKey;
      } else if (clearSerperKey) {
        payload.clearSerperApiKey = true;
      }
      if (clearSerperBackupKeys) {
        payload.clearSerperApiKeys = true;
      } else if (removeSerperBackupIndices.length > 0) {
        payload.removeSerperBackupIndices = removeSerperBackupIndices;
      }
      const typedBackups = wsDraft.serperApiKeys.map((k) => k.trim()).filter(Boolean);
      if (typedBackups.length > 0) {
        payload.serperApiKeys = typedBackups;
      }
      const res = await fetch('/api/admin/web-search', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        webSearch?: {
          configured?: boolean;
          hasSerperApiKey?: boolean;
          serperApiKeyHint?: string | null;
          backupKeyCount?: number;
          backupKeyHints?: string[];
          keyCount?: number;
          keyStrategy?: KeyRotationStrategy;
          source?: 'admin' | 'env' | 'none';
          keyWarning?: string | null;
        };
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.webSearch) {
        const ws = data.webSearch;
        setWsDraft({
          serperApiKey: '',
          serperApiKeys: [],
          hasSerperApiKey: Boolean(ws.hasSerperApiKey),
          serperApiKeyHint: ws.serperApiKeyHint ?? null,
          backupKeyCount: typeof ws.backupKeyCount === 'number' ? ws.backupKeyCount : 0,
          backupKeyHints: Array.isArray(ws.backupKeyHints) ? ws.backupKeyHints : [],
          keyCount: typeof ws.keyCount === 'number' ? ws.keyCount : 0,
          keyStrategy: normalizeKeyRotationStrategy(ws.keyStrategy),
          configured: Boolean(ws.configured),
          source: ws.source === 'admin' || ws.source === 'env' ? ws.source : 'none',
          keyWarning: typeof ws.keyWarning === 'string' ? ws.keyWarning : null,
        });
        setClearSerperKey(false);
        setClearSerperBackupKeys(false);
        setRemoveSerperBackupIndices([]);
        setWsCreditsRefresh((n) => n + 1);
        showToast('Web search settings saved.');
      } else {
        showToast(extractError(data, 'Failed to save web search settings.'), false);
      }
    } catch {
      showToast('Network error while saving web search settings.', false);
    } finally {
      setSavingWebSearch(false);
    }
  };

  /** Try the typed key(s) (or the stored ones when the fields are blank) with a live search. */
  const handleTestWebSearch = async () => {
    setTestingWebSearch(true);
    setWebSearchTest(null);
    try {
      const typedKey = wsDraft.serperApiKey.trim();
      const typedBackups = wsDraft.serperApiKeys.map((k) => k.trim()).filter(Boolean);
      const body: Record<string, unknown> = {};
      if (typedKey) body.serperApiKey = typedKey;
      if (typedBackups.length > 0) body.serperApiKeys = typedBackups;
      const res = await fetch('/api/admin/web-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      const ok = Boolean(data?.ok);
      const msg = ok
        ? data?.message || 'Serper key works.'
        : extractError(data, 'The Serper key was rejected.');
      setWebSearchTest({ ok, msg });
    } catch {
      setWebSearchTest({ ok: false, msg: 'Could not reach the server to test the key.' });
    } finally {
      setTestingWebSearch(false);
      setWsCreditsRefresh((n) => n + 1);
    }
  };

  /** Send a test email using the SMTP settings from .env.local. */
  const handleTestEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setTestingEmail(true);
    setEmailTest(null);
    try {
      const target = emailTestTo.trim();
      const res = await fetch('/api/admin/email/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(target ? { to: target } : {}),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      const ok = Boolean(data?.ok);
      const msg = ok
        ? data?.message || 'Test email sent.'
        : extractError(data, 'Could not send the test email.');
      setEmailTest({ ok, msg });
    } catch {
      setEmailTest({ ok: false, msg: 'Could not reach the server to send the test email.' });
    } finally {
      setTestingEmail(false);
      setEmailLogRefresh((n) => n + 1);
    }
  };

  const handleSaveTranscription = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTranscription(true);
    try {
      const payload: Record<string, unknown> = {
        geminiKeyStrategy: trDraft.geminiKeyStrategy,
        geminiModel: trDraft.geminiModel.trim() || 'gemini-transcribe-live-1',
        geminiTtsModel: trDraft.geminiTtsModel.trim() || DEFAULT_GEMINI_TTS_MODEL,
        geminiVoice: trDraft.geminiVoice || DEFAULT_GEMINI_VOICE,
        fishKeyStrategy: trDraft.fishKeyStrategy,
        fishModel: trDraft.fishModel.trim() || DEFAULT_FISH_TTS_MODEL,
        fishReferenceId: trDraft.fishReferenceId.trim(),
        elevenlabsKeyStrategy: trDraft.elevenlabsKeyStrategy,
        elevenlabsVoiceId: trDraft.elevenlabsVoiceId.trim() || DEFAULT_ELEVENLABS_VOICE_ID,
        elevenlabsModelId: trDraft.elevenlabsModelId.trim() || DEFAULT_ELEVENLABS_MODEL,
        ttsProviderOrder: normalizeTtsProviderOrder(trDraft.ttsProviderOrder),
        vocabulary: trDraft.vocabulary,
      };
      const typedKey = trDraft.geminiApiKey.trim();
      if (typedKey) {
        payload.geminiApiKey = typedKey;
      } else if (clearGeminiKey) {
        payload.clearGeminiApiKey = true;
      }
      if (clearGeminiBackupKeys) {
        payload.clearGeminiApiKeys = true;
      } else if (removeGeminiBackupIndices.length > 0) {
        payload.removeGeminiBackupIndices = removeGeminiBackupIndices;
      }
      const typedBackups = trDraft.geminiApiKeys.map((k) => k.trim()).filter(Boolean);
      if (typedBackups.length > 0) {
        payload.geminiApiKeys = typedBackups;
      }
      const typedFishKey = trDraft.fishApiKey.trim();
      if (typedFishKey) {
        payload.fishApiKey = typedFishKey;
      } else if (clearFishKey) {
        payload.clearFishApiKey = true;
      }
      if (clearFishBackupKeys) {
        payload.clearFishApiKeys = true;
      } else if (removeFishBackupIndices.length > 0) {
        payload.removeFishBackupIndices = removeFishBackupIndices;
      }
      const typedFishBackups = trDraft.fishApiKeys.map((k) => k.trim()).filter(Boolean);
      if (typedFishBackups.length > 0) {
        payload.fishApiKeys = typedFishBackups;
      }
      const typedElevenKey = trDraft.elevenlabsApiKey.trim();
      if (typedElevenKey) {
        payload.elevenlabsApiKey = typedElevenKey;
      } else if (clearElevenlabsKey) {
        payload.clearElevenlabsApiKey = true;
      }
      if (clearElevenlabsBackupKeys) {
        payload.clearElevenlabsApiKeys = true;
      } else if (removeElevenlabsBackupIndices.length > 0) {
        payload.removeElevenlabsBackupIndices = removeElevenlabsBackupIndices;
      }
      const typedElevenBackups = trDraft.elevenlabsApiKeys.map((k) => k.trim()).filter(Boolean);
      if (typedElevenBackups.length > 0) {
        payload.elevenlabsApiKeys = typedElevenBackups;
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
          backupKeyHints?: string[];
          keyCount?: number;
          geminiKeyStrategy?: KeyRotationStrategy;
          geminiModel?: string;
          geminiTtsModel?: string;
          geminiVoice?: string;
          hasFishApiKey?: boolean;
          fishApiKeyHint?: string | null;
          fishBackupKeyCount?: number;
          fishBackupKeyHints?: string[];
          fishKeyCount?: number;
          fishKeyStrategy?: KeyRotationStrategy;
          fishModel?: string;
          fishReferenceId?: string;
          hasElevenlabsApiKey?: boolean;
          elevenlabsApiKeyHint?: string | null;
          elevenlabsBackupKeyCount?: number;
          elevenlabsBackupKeyHints?: string[];
          elevenlabsKeyCount?: number;
          elevenlabsKeyStrategy?: KeyRotationStrategy;
          elevenlabsVoiceId?: string;
          elevenlabsModelId?: string;
          ttsProviderOrder?: TtsProviderId[];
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
          geminiKeyStrategy: normalizeKeyRotationStrategy(tr.geminiKeyStrategy),
          geminiModel: tr.geminiModel || 'gemini-transcribe-live-1',
          geminiTtsModel: tr.geminiTtsModel || DEFAULT_GEMINI_TTS_MODEL,
          geminiVoice: tr.geminiVoice || DEFAULT_GEMINI_VOICE,
          fishApiKey: '',
          fishApiKeys: [],
          fishKeyStrategy: normalizeKeyRotationStrategy(tr.fishKeyStrategy),
          fishModel: tr.fishModel || DEFAULT_FISH_TTS_MODEL,
          fishReferenceId: tr.fishReferenceId || '',
          hasFishApiKey: Boolean(tr.hasFishApiKey),
          fishApiKeyHint: tr.fishApiKeyHint ?? null,
          fishBackupKeyCount: typeof tr.fishBackupKeyCount === 'number' ? tr.fishBackupKeyCount : 0,
          fishBackupKeyHints: Array.isArray(tr.fishBackupKeyHints) ? tr.fishBackupKeyHints : [],
          fishKeyCount: typeof tr.fishKeyCount === 'number' ? tr.fishKeyCount : 0,
          elevenlabsApiKey: '',
          elevenlabsApiKeys: [],
          elevenlabsKeyStrategy: normalizeKeyRotationStrategy(tr.elevenlabsKeyStrategy),
          elevenlabsVoiceId: tr.elevenlabsVoiceId || DEFAULT_ELEVENLABS_VOICE_ID,
          elevenlabsModelId: tr.elevenlabsModelId || DEFAULT_ELEVENLABS_MODEL,
          hasElevenlabsApiKey: Boolean(tr.hasElevenlabsApiKey),
          elevenlabsApiKeyHint: tr.elevenlabsApiKeyHint ?? null,
          elevenlabsBackupKeyCount:
            typeof tr.elevenlabsBackupKeyCount === 'number' ? tr.elevenlabsBackupKeyCount : 0,
          elevenlabsBackupKeyHints: Array.isArray(tr.elevenlabsBackupKeyHints)
            ? tr.elevenlabsBackupKeyHints
            : [],
          elevenlabsKeyCount: typeof tr.elevenlabsKeyCount === 'number' ? tr.elevenlabsKeyCount : 0,
          ttsProviderOrder: normalizeTtsProviderOrder(tr.ttsProviderOrder),
          vocabulary: tr.vocabulary || '',
          hasGeminiApiKey: Boolean(tr.hasGeminiApiKey),
          geminiApiKeyHint: tr.geminiApiKeyHint ?? null,
          backupKeyCount: typeof tr.backupKeyCount === 'number' ? tr.backupKeyCount : 0,
          backupKeyHints: Array.isArray(tr.backupKeyHints) ? tr.backupKeyHints : [],
          keyCount: typeof tr.keyCount === 'number' ? tr.keyCount : 0,
          configured: Boolean(tr.configured),
        });
        setClearGeminiKey(false);
        setClearGeminiBackupKeys(false);
        setRemoveGeminiBackupIndices([]);
        setClearFishKey(false);
        setClearFishBackupKeys(false);
        setRemoveFishBackupIndices([]);
        setClearElevenlabsKey(false);
        setClearElevenlabsBackupKeys(false);
        setRemoveElevenlabsBackupIndices([]);
        setVoiceCreditsRefresh((n) => n + 1);
        showToast('Transcription & voice settings saved.');
      } else {
        showToast(extractError(data, 'Failed to save transcription settings.'), false);
      }
    } catch {
      showToast('Network error while saving transcription settings.', false);
    } finally {
      setSavingTranscription(false);
    }
  };

  const handleFetchVoiceProviderModels = async (provider: 'gemini' | 'fish' | 'elevenlabs') => {
    const setBusy =
      provider === 'gemini'
        ? setFetchingGeminiModels
        : provider === 'fish'
        ? setFetchingFishModels
        : setFetchingElevenModels;
    const setNotice =
      provider === 'gemini'
        ? setGeminiFetchNotice
        : provider === 'fish'
        ? setFishFetchNotice
        : setElevenFetchNotice;

    setBusy(true);
    setNotice(null);
    try {
      const apiKey =
        provider === 'gemini'
          ? trDraft.geminiApiKey.trim()
          : provider === 'fish'
          ? trDraft.fishApiKey.trim()
          : trDraft.elevenlabsApiKey.trim();
      const apiKeys = (
        provider === 'gemini'
          ? trDraft.geminiApiKeys
          : provider === 'fish'
          ? trDraft.fishApiKeys
          : trDraft.elevenlabsApiKeys
      )
        .map((k) => k.trim())
        .filter(Boolean);

      const res = await fetch('/api/admin/transcription/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          provider,
          ...(apiKey ? { apiKey } : {}),
          ...(apiKeys.length > 0 ? { apiKeys } : {}),
        }),
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{
        ok?: boolean;
        liveModels?: ProviderOption[];
        ttsModels?: ProviderOption[];
        models?: ProviderOption[];
        voices?: ProviderOption[];
        message?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data?.ok) {
        const msg = extractError(data, `Could not fetch ${provider} models.`);
        setNotice({ ok: false, msg });
        showToast(msg, false);
        return;
      }
      if (provider === 'gemini') {
        if (Array.isArray(data.liveModels)) setGeminiLiveOptions(data.liveModels);
        if (Array.isArray(data.ttsModels)) setGeminiTtsOptions(data.ttsModels);
      } else if (provider === 'fish') {
        if (Array.isArray(data.models)) setFishModelOptions(data.models);
        if (Array.isArray(data.voices)) setFishVoiceOptions(data.voices);
      } else {
        if (Array.isArray(data.models)) setElevenModelOptions(data.models);
        if (Array.isArray(data.voices)) setElevenVoiceOptions(data.voices);
      }
      const msg = data.message || 'Fetched models successfully.';
      setNotice({ ok: true, msg });
      showToast(msg);
    } catch {
      const msg = `Network error while fetching ${provider} models.`;
      setNotice({ ok: false, msg });
      showToast(msg, false);
    } finally {
      setBusy(false);
    }
  };

  const moveTtsProvider = (provider: TtsProviderId, delta: -1 | 1) => {
    setTrDraft((prev) => {
      const order = normalizeTtsProviderOrder(prev.ttsProviderOrder);
      const idx = order.indexOf(provider);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= order.length) return prev;
      const next = [...order];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, ttsProviderOrder: next };
    });
  };

  const setPrimaryTtsProvider = (provider: TtsProviderId) => {
    setTrDraft((prev) => {
      const order = normalizeTtsProviderOrder(prev.ttsProviderOrder);
      if (order[0] === provider) return prev;
      return {
        ...prev,
        ttsProviderOrder: [provider, ...order.filter((p) => p !== provider)],
      };
    });
  };

  const handleTestVoiceProvider = async (provider: 'gemini' | 'fish' | 'elevenlabs') => {
    if (testingTtsProvider) return;
    setTestingTtsProvider(provider);
    setTtsTestResults((prev) => {
      const oldUrl = prev[provider]?.audioUrl;
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      const next = { ...prev };
      delete next[provider];
      return next;
    });
    try {
      const apiKey =
        provider === 'gemini'
          ? trDraft.geminiApiKey.trim()
          : provider === 'fish'
          ? trDraft.fishApiKey.trim()
          : trDraft.elevenlabsApiKey.trim();
      const apiKeys = (
        provider === 'gemini'
          ? trDraft.geminiApiKeys
          : provider === 'fish'
          ? trDraft.fishApiKeys
          : trDraft.elevenlabsApiKeys
      )
        .map((k) => k.trim())
        .filter(Boolean);

      const payload: Record<string, unknown> = {
        provider,
        ...(apiKey ? { apiKey } : {}),
        ...(apiKeys.length > 0 ? { apiKeys } : {}),
      };
      if (provider === 'gemini') {
        payload.model = trDraft.geminiTtsModel.trim() || DEFAULT_GEMINI_TTS_MODEL;
        payload.voice = trDraft.geminiVoice || DEFAULT_GEMINI_VOICE;
      } else if (provider === 'fish') {
        payload.model = trDraft.fishModel.trim() || DEFAULT_FISH_TTS_MODEL;
        payload.referenceId = trDraft.fishReferenceId.trim();
      } else {
        payload.model = trDraft.elevenlabsModelId.trim() || DEFAULT_ELEVENLABS_MODEL;
        payload.voice = trDraft.elevenlabsVoiceId.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
      }

      const res = await fetch('/api/admin/transcription/test-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      if (checkAuthFailure(res)) return;
      if (res.ok) {
        const blob = await res.blob();
        const audioUrl = blob.size > 0 ? URL.createObjectURL(blob) : undefined;
        const usedModel = res.headers.get('x-folio-tts-model') || String(payload.model || '');
        const latencyMs = Number(res.headers.get('x-folio-tts-latency-ms') || 0);
        const keyIndex = res.headers.get('x-folio-tts-key-index') || '';
        const latencyLabel =
          latencyMs >= 1000 ? `${(latencyMs / 1000).toFixed(1)}s` : `${latencyMs}ms`;
        const providerLabel =
          provider === 'gemini' ? 'Gemini TTS' : provider === 'fish' ? 'Fish Audio' : 'ElevenLabs';
        const msg = `${providerLabel} (${usedModel}) succeeded in ${latencyLabel}${
          keyIndex ? ` · key ${keyIndex}` : ''
        }.`;
        setTtsTestResults((prev) => ({ ...prev, [provider]: { ok: true, msg, audioUrl } }));
        showToast(msg);
      } else {
        const errData = await readJsonSafe<{ error?: string }>(res);
        const msg = extractError(errData, `Test failed for ${provider}.`);
        setTtsTestResults((prev) => ({ ...prev, [provider]: { ok: false, msg } }));
        showToast(msg, false);
      }
    } catch {
      const msg = `Network error while testing ${provider} voice.`;
      setTtsTestResults((prev) => ({ ...prev, [provider]: { ok: false, msg } }));
      showToast(msg, false);
    } finally {
      setTestingTtsProvider(null);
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

  const buildDraftTestConfig = () => {
    const { activeProfileId: _activeProfileId, ...rest } = buildAiConfigPayload(draft, {
      activeProfileId: null,
      clearPrimaryKey,
      clearBackupKeys,
      removeApiKeyIndices: removeAiBackupIndices,
    });
    return rest;
  };

  const applyPreset = (preset: 'openai' | 'openrouter' | 'ollama' | 'lmstudio') => {
    const withPresetModel = (
      prev: AiConfig,
      patch: Partial<AiConfig>,
      modelId: string
    ): AiConfig => ({
      ...prev,
      ...patch,
      model: modelId,
      modelDisplayName: '',
      modelLogo: '',
      models: [{ id: modelId, displayName: '', logo: '' }],
    });
    if (preset === 'openai') {
      // Custom presets keep any stored key unless the user replaces it explicitly.
      setClearPrimaryKey(false);
      setDraft((prev) =>
        withPresetModel(
          prev,
          {
            provider: 'custom',
            endpointUrl: 'https://api.openai.com/v1/chat/completions',
          },
          'gpt-4o-mini'
        )
      );
    } else if (preset === 'openrouter') {
      setClearPrimaryKey(false);
      setDraft((prev) =>
        withPresetModel(
          prev,
          {
            provider: 'custom',
            endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
          },
          'anthropic/claude-3.5-sonnet'
        )
      );
    } else {
      const hadStoredOrTypedKey = Boolean(draft.hasApiKey || draft.apiKey?.trim());
      setDraft((prev) =>
        withPresetModel(
          prev,
          {
            provider: 'local',
            endpointUrl:
              preset === 'ollama'
                ? 'http://localhost:11434/v1/chat/completions'
                : 'http://localhost:1234/v1/chat/completions',
            apiKey: '',
          },
          preset === 'ollama' ? 'llama3.2' : 'local-model'
        )
      );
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
        setDraft((prev) => {
          const existing = getAvailableModelOptions(prev);
          if (prev.model && existing.some((m) => m.id === prev.model)) {
            return { ...prev, models: existing };
          }
          const first = models[0];
          return {
            ...prev,
            model: first,
            modelDisplayName: '',
            modelLogo: '',
            models: existing.length > 0 ? existing : [{ id: first, displayName: '', logo: '' }],
          };
        });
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
      showToast('Enter a chat completions endpoint URL.', false);
      return;
    }
    if (!draft.model.trim()) {
      showToast('Enter a model name.', false);
      return;
    }
    setSavingAi(true);
    try {
      const payload = buildAiConfigPayload(draft, {
        activeProfileId: editingProfileId ?? draft.activeProfileId ?? null,
        clearPrimaryKey,
        clearBackupKeys,
        removeApiKeyIndices: removeAiBackupIndices,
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
        if (Array.isArray(data.aiConfig.logoLibrary)) {
          setLogoLibrary(data.aiConfig.logoLibrary);
        }
        // Build the profile sync payload before resetting flags/draft so newly
        // typed keys and explicit clears also reach the named profile.
        const profilePayload =
          editingProfileId && profileName.trim()
            ? buildAiConfigPayload(draft, {
                activeProfileId: editingProfileId,
                clearPrimaryKey,
                clearBackupKeys,
                removeApiKeyIndices: removeAiBackupIndices,
              })
            : null;

        setSavedAi(masked);
        setDraft(masked);
        setClearPrimaryKey(false);
        setClearBackupKeys(false);
        setRemoveAiBackupIndices([]);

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
              logoLibrary?: AiModelLogo[];
              error?: string;
              message?: string;
            }>(profRes);
            if (profRes.status === 404) {
              await loadOverview({ silent: true });
              profileSyncError = 'The saved profile no longer exists and was removed from the list.';
            } else if (profRes.ok && Array.isArray(profData?.profiles)) {
              setAiProfiles(profData!.profiles);
              if (Array.isArray(profData!.logoLibrary)) setLogoLibrary(profData!.logoLibrary);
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
          showToast(`Global AI saved, but profile sync failed: ${profileSyncError}`, false);
        } else if (profileSynced) {
          showToast('Global AI configuration and saved profile updated.');
        } else {
          showToast('Global AI configuration saved for all accounts.');
        }
      } else {
        showToast(extractError(data, 'Failed to save global AI settings.'), false);
      }
    } catch {
      showToast('Network error while saving AI settings.', false);
    } finally {
      setSavingAi(false);
    }
  };

  const handleSaveProfile = async (activate = false) => {
    const cleanName = profileName.trim();
    if (!cleanName) {
      const msg = 'Enter a profile name to save profile.';
      setProfileNameError(msg);
      showToast(msg, false);
      return;
    }
    if (!draft.endpointUrl.trim()) {
      showToast('Enter a chat completions endpoint URL first.', false);
      return;
    }
    if (!draft.model.trim()) {
      showToast('Enter a model name first.', false);
      return;
    }
    setProfileNameError(null);
    setSavingProfile(true);
    try {
      const payload = buildAiConfigPayload(draft, {
        activeProfileId: applyProfileActiveId(activate),
        clearPrimaryKey,
        clearBackupKeys,
        removeApiKeyIndices: removeAiBackupIndices,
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
        logoLibrary?: AiModelLogo[];
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.profile) {
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        if (Array.isArray(data.logoLibrary)) setLogoLibrary(data.logoLibrary);
        setEditingProfileId(data.profile.id);
        setProfileName(data.profile.name);
        setProfileNameError(null);
        setClearPrimaryKey(false);
        setClearBackupKeys(false);
        setRemoveAiBackupIndices([]);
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
        showToast(extractError(data, 'Failed to save provider profile.'), false);
      }
    } catch {
      showToast('Network error while saving provider profile.', false);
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
        logoLibrary?: AiModelLogo[];
        error?: string;
        message?: string;
      }>(res);
      if (res.status === 404) {
        await loadOverview({ silent: true });
        showToast(extractError(data, 'That saved provider no longer exists.'), false);
        return;
      }
      if (res.ok && data?.aiConfig) {
        const masked = toMaskedDraft(data.aiConfig);
        if (Array.isArray(data.aiConfig.logoLibrary)) {
          setLogoLibrary(data.aiConfig.logoLibrary);
        } else if (Array.isArray(data.logoLibrary)) {
          setLogoLibrary(data.logoLibrary);
        }
        setSavedAi(masked);
        setDraft(masked);
        setEditingProfileId(profile.id);
        setProfileName(profile.name);
        setProfileNameError(null);
        setClearPrimaryKey(false);
        setClearBackupKeys(false);
        setRemoveAiBackupIndices([]);
        if (Array.isArray(data.profiles)) setAiProfiles(data.profiles);
        showToast(`Switched active provider to "${profile.name}".`);
      } else {
        showToast(extractError(data, 'Failed to switch provider.'), false);
      }
    } catch {
      showToast('Network error while switching provider.', false);
    } finally {
      setSwitchingProfileId(null);
    }
  };

  const handleLoadProfileIntoEditor = (profile: AiProviderProfile) => {
    setLogoLibrary((prev) => seedLogoLibrary(prev, profile.models));
    setDraft(profileToDraft(profile, profile.id));
    setEditingProfileId(profile.id);
    setProfileName(profile.name);
    setProfileNameError(null);
    setClearPrimaryKey(false);
    setClearBackupKeys(false);
    setRemoveAiBackupIndices([]);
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
      backupKeyHints: [],
    });
    setClearPrimaryKey(false);
    setClearBackupKeys(false);
    setRemoveAiBackupIndices([]);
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
        showToast(extractError(data, 'That saved provider no longer exists.'), false);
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
        showToast(extractError(data, 'Failed to delete provider profile.'), false);
      }
    } catch {
      showToast('Network error while deleting provider profile.', false);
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
        showToast(msg, false);
      }
    } catch {
      const msg = 'Network error while creating user.';
      setCreateUserErr(msg);
      showToast(msg, false);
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
        showToast(msg, false);
      }
    } catch {
      const msg = 'Network error while updating role.';
      setUsersError(msg);
      showToast(msg, false);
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
        showToast(msg, false);
      }
    } catch {
      const msg = 'Network error while updating tier.';
      setUsersError(msg);
      showToast(msg, false);
    }
  };

  const patchUser = async (
    userId: string,
    patch: Record<string, unknown>,
    successMsg: string,
    fallbackErr: string
  ): Promise<boolean> => {
    setUsersError(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(patch),
      });
      if (checkAuthFailure(res)) return false;
      const data = await readJsonSafe<{
        user?: Partial<AdminUserRow> & { role?: UserRole; tier?: WorkspaceTier };
        sessionsRevoked?: number;
        error?: string;
        message?: string;
      }>(res);
      if (res.ok && data?.user) {
        setUsers((prev) =>
          prev.map((u) => (u.id === userId ? { ...u, ...data.user } : u))
        );
        showToast(
          data.sessionsRevoked && data.sessionsRevoked > 0
            ? `${successMsg} (${data.sessionsRevoked} session${data.sessionsRevoked === 1 ? '' : 's'} ended)`
            : successMsg
        );
        return true;
      }
      const msg = extractError(data, fallbackErr);
      setUsersError(msg);
      showToast(msg, false);
      return false;
    } catch {
      const msg = `Network error while updating user.`;
      setUsersError(msg);
      showToast(msg, false);
      return false;
    }
  };

  const handleSetDisabled = async (target: AdminUserRow, disabled: boolean) => {
    setPendingDisableUser(null);
    if (disabled && target.role === 'admin' && target.id === adminUser?.id) {
      showToast('You cannot disable your own account.', false);
      return;
    }
    setBusyUserAction(target.id);
    try {
      const ok = await patchUser(
        target.id,
        disabled ? { disabled: true, disabledReason: disableReason.trim() } : { disabled: false },
        disabled ? `Disabled ${target.email}.` : `Enabled ${target.email}.`,
        disabled ? 'Could not disable account.' : 'Could not enable account.'
      );
      if (ok) setDisableReason('');
    } finally {
      setBusyUserAction(null);
    }
  };

  const handleRevokeSessions = async (target: AdminUserRow) => {
    setBusyUserAction(target.id);
    try {
      const res = await fetch(`/api/admin/users/${target.id}/revoke-sessions`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ ok?: boolean; revoked?: number; error?: string }>(res);
      if (res.ok) {
        setUsers((prev) =>
          prev.map((u) => (u.id === target.id ? { ...u, activeSessions: 0 } : u))
        );
        showToast(
          `Signed out ${data?.revoked ?? 0} session${data?.revoked === 1 ? '' : 's'} for ${target.email}.`
        );
      } else {
        showToast(extractError(data, 'Could not sign out sessions.'), false);
      }
    } catch {
      showToast('Network error while signing out sessions.', false);
    } finally {
      setBusyUserAction(null);
    }
  };

  const handleSendReset = async (target: AdminUserRow) => {
    setBusyUserAction(target.id);
    try {
      const res = await fetch(`/api/admin/users/${target.id}/reset-password`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (checkAuthFailure(res)) return;
      const data = await readJsonSafe<{ ok?: boolean; sentTo?: string; error?: string }>(res);
      if (res.ok && data?.ok) {
        showToast(`Password reset email sent to ${data.sentTo || target.email}.`);
      } else {
        showToast(extractError(data, 'Could not send password reset email.'), false);
      }
    } catch {
      showToast('Network error while sending password reset email.', false);
    } finally {
      setBusyUserAction(null);
    }
  };

  const openManageUser = (target: AdminUserRow) => {
    setManageUserId(target.id);
    setManageServices(Array.isArray(target.disabledServices) ? target.disabledServices : []);
    setUsersError(null);
  };

  const handleSaveManageServices = async () => {
    const target = users.find((u) => u.id === manageUserId);
    if (!target) return;
    setSavingManage(true);
    try {
      await patchUser(
        target.id,
        { disabledServices: manageServices },
        `Updated service access for ${target.email}.`,
        'Could not update service access.'
      );
    } finally {
      setSavingManage(false);
    }
  };

  const loadAudit = useCallback(
    async (opts?: { page?: number; pageSize?: number; action?: string }) => {
      const page = Math.max(1, opts?.page ?? auditPage);
      const pageSize = opts?.pageSize ?? auditPageSize;
      const action = opts?.action !== undefined ? opts.action : auditActionFilter;
      setAuditLoading(true);
      setAuditError(null);
      try {
        const offset = (page - 1) * pageSize;
        const params = new URLSearchParams({
          limit: String(pageSize),
          offset: String(offset),
        });
        if (action) params.set('action', action);
        const res = await fetch(`/api/admin/audit?${params.toString()}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) {
          setForbidden(true);
          return;
        }
        const data = await readJsonSafe<{
          entries?: AuditEntry[];
          total?: number;
          error?: string;
        }>(res);
        if (!res.ok) {
          setAuditError(extractError(data, 'Could not load audit log.'));
          return;
        }
        const entries = Array.isArray(data?.entries) ? data.entries : [];
        const total = typeof data?.total === 'number' ? data.total : entries.length;
        // If the page is now past the end (e.g. after entries were pruned), step
        // back to the last valid page.
        const lastPage = Math.max(1, Math.ceil(total / pageSize));
        if (page > lastPage) {
          setAuditPage(lastPage);
          return;
        }
        setAuditEntries(entries);
        setAuditTotal(total);
        setAuditPage(page);
      } catch {
        setAuditError('Network error while loading audit log.');
      } finally {
        setAuditLoading(false);
      }
    },
    [auditPage, auditPageSize, auditActionFilter]
  );

  const auditTotalPages = Math.max(1, Math.ceil(auditTotal / auditPageSize));
  const auditRangeStart = auditTotal === 0 ? 0 : (auditPage - 1) * auditPageSize + 1;
  const auditRangeEnd = Math.min(auditTotal, auditPage * auditPageSize);
  const auditPageNumbers = useMemo(() => {
    const pages: number[] = [];
    const start = Math.max(1, Math.min(auditPage - 2, auditTotalPages - 4));
    const end = Math.min(auditTotalPages, start + 4);
    for (let p = start; p <= end; p += 1) pages.push(p);
    return pages;
  }, [auditPage, auditTotalPages]);

  useEffect(() => {
    if (section === 'audit') {
      void loadAudit({ page: 1, pageSize: auditPageSize, action: auditActionFilter });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, auditActionFilter, auditPageSize]);

  const handleDeleteUser = async (target: AdminUserRow) => {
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
        showToast(msg, false);
      }
    } catch {
      const msg = 'Network error while deleting account.';
      setUsersError(msg);
      showToast(msg, false);
    }
  };

  const handleAdminSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginTurnstileSiteKey && !loginTurnstileToken) {
      setLoginErr('Please complete the bot verification check.');
      return;
    }
    setLoginBusy(true);
    setLoginErr(null);
    const resetTurnstile = () => {
      if (loginTurnstileSiteKey) {
        setLoginTurnstileToken('');
        setLoginTurnstileReset((k) => k + 1);
      }
    };
    try {
      const payload: Record<string, string> = { email: loginEmail, password: loginPassword };
      if (loginMfaRequired && loginTotpCode.trim()) payload.totpCode = loginTotpCode.trim();
      if (loginTurnstileToken) payload.turnstileToken = loginTurnstileToken;
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      const data = await readJsonSafe<{
        user?: AuthUser;
        mfaRequired?: boolean;
        error?: string;
        message?: string;
      }>(res);
      if (!res.ok) {
        setLoginErr(extractError(data, 'Invalid credentials.'));
        resetTurnstile();
      } else if (data?.mfaRequired) {
        setLoginMfaRequired(true);
        setLoginErr(null);
        resetTurnstile();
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
        resetTurnstile();
      } else {
        setLoginPassword('');
        setLoginTotpCode('');
        setLoginMfaRequired(false);
        resetTurnstile();
        await loadOverview();
      }
    } catch {
      setLoginErr('Network error while signing in.');
      resetTurnstile();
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
      showToast('Could not copy MCP JSON. Copy it manually.', false);
    }
  };

  const mcpEndpointUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/mcp`
      : 'https://<your-folio-host>/api/mcp';

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'folio-notes': {
          url: mcpEndpointUrl,
          headers: {
            Authorization: 'Bearer <YOUR_PERSONAL_MCP_TOKEN>',
          },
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
  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (userStatusFilter !== 'all') {
        const status = u.status || 'active';
        if (status !== userStatusFilter) return false;
      }
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q)
      );
    });
  }, [users, userQuery, userStatusFilter]);
  const usersTotalPages = Math.max(1, Math.ceil(filteredUsers.length / usersPageSize));
  const safeUsersPage = Math.min(usersPage, usersTotalPages);
  const pagedUsers = useMemo(() => {
    const start = (safeUsersPage - 1) * usersPageSize;
    return filteredUsers.slice(start, start + usersPageSize);
  }, [filteredUsers, safeUsersPage, usersPageSize]);
  const manageUser = manageUserId ? users.find((u) => u.id === manageUserId) || null : null;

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
            {loginMfaRequired && (
              <div>
                <label htmlFor="admin-login-totp" className="block font-semibold mb-1">
                  Two-Factor Code
                </label>
                <input
                  id="admin-login-totp"
                  type="text"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={loginTotpCode}
                  onChange={(e) => setLoginTotpCode(e.target.value)}
                  placeholder="6-digit code or recovery code"
                  className="w-full h-9 px-3 r-control font-mono tracking-wider placeholder:font-sans placeholder:tracking-normal bg-paper-50 dark:bg-ink-950 border border-accent-600/60 focus:outline-none focus:border-accent-600"
                />
              </div>
            )}
            {loginTurnstileSiteKey && (
              <div className="pt-1 flex justify-center">
                <TurnstileWidget
                  siteKey={loginTurnstileSiteKey}
                  darkMode={darkMode}
                  resetKey={loginTurnstileReset}
                  onToken={setLoginTurnstileToken}
                  onExpire={() => setLoginTurnstileToken('')}
                />
              </div>
            )}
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
              disabled={loginBusy || (Boolean(loginTurnstileSiteKey) && !loginTurnstileToken)}
              aria-busy={loginBusy}
              className="w-full h-9 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {loginBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>{loginMfaRequired ? 'Verify & Sign In' : 'Sign In to Admin Console'}</span>
            </button>
          </form>

          <div className="pt-3 border-t border-paper-200 dark:border-ink-800 flex justify-between items-center text-xs">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-ink-600 dark:text-paper-200 hover:text-ink-950 dark:hover:text-paper-50"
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
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-light.png"
            alt=""
            aria-hidden="true"
            className="w-9 h-9 object-contain dark:hidden"
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-dark.png"
            alt=""
            aria-hidden="true"
            className="hidden dark:block w-9 h-9 object-contain"
          />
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
            ['monitoring', 'AI Monitoring', Activity],
            ['traffic', 'Visitor Traffic', MapPin],
            ['feedback', 'Feedback', MessageSquarePlus],
            ['transcription', 'Transcription', Mic],
            ['websearch', 'Web Search', Globe],
            ['email', 'Email', Mail],
            ['users', 'Users & Roles', Users],
            ['audit', 'Audit Log', History],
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
                  : 'text-ink-600 dark:text-paper-200 hover:bg-paper-200/70 dark:hover:bg-ink-800/70'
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

          {section === 'monitoring' && (
            <AiMonitoringPanel
              onAiConfigUpdated={(aiConfig) => {
                setSavedAi(aiConfig);
                setDraft(aiConfig);
              }}
              onUserUpdated={() => void loadOverview()}
              onNavigateSection={(sec) => setSection(sec)}
              onToast={showToast}
            />
          )}

          {section === 'traffic' && <TrafficPanel onToast={showToast} />}

          {section === 'feedback' && <FeedbackPanel onToast={showToast} />}

          {section === 'overview' && stats && (
            <AdminOverviewPanel
              stats={stats}
              insights={insights}
              savedAi={savedAi}
              transcription={{
                configured: trDraft.configured,
                keyCount: trDraft.keyCount,
                geminiModel: trDraft.geminiModel,
                geminiTtsModel: trDraft.geminiTtsModel,
                geminiVoice: trDraft.geminiVoice,
                hasFishApiKey: trDraft.hasFishApiKey,
                hasElevenlabsApiKey: trDraft.hasElevenlabsApiKey,
              }}
              webSearch={{
                configured: wsDraft.configured,
                keyCount: wsDraft.keyCount,
                source: wsDraft.source,
                keyWarning: wsDraft.keyWarning,
              }}
              email={{
                configured: emailDraft.configured,
                host: emailDraft.host,
              }}
              testing={testing}
              testState={testState}
              reindexing={reindexing}
              reindexMsg={reindexMsg}
              onTestConnection={() => void handleTestConnection()}
              onReindexAll={() => void handleReindexAll()}
              onRefresh={() => loadOverview({ silent: true })}
              onNavigateSection={(sec) => setSection(sec)}
            />
          )}

          {section === 'ai' && (
            <div className="max-w-6xl space-y-5">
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
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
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

                  <div className="pt-2 border-t border-paper-200 dark:border-ink-800">
                    <ModelOptionsEditor
                      models={draft.models || []}
                      activeModel={draft.model || ''}
                      logoLibrary={logoLibrary}
                      onLogoLibraryChange={setLogoLibrary}
                      fetchedModels={fetchedModels}
                      manualInput={manualModelInput}
                      fetchingModels={fetchingModels}
                      notice={modelsNotice}
                      onChange={handleModelsChange}
                      onFetchModels={handleFetchModels}
                      onManualInputChange={setManualModelInput}
                      onToast={showToast}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                    <StoredBackupKeyChips
                      hints={draft.backupKeyHints || []}
                      removedIndices={removeAiBackupIndices}
                      clearingAll={clearBackupKeys}
                      onToggleRemove={(idx) =>
                        setRemoveAiBackupIndices((prev) => toggleIndex(prev, idx))
                      }
                    />
                    {storedBackupCount > 0 && !clearBackupKeys && (
                      <p className="text-[11px] text-ink-600 dark:text-paper-300">
                        {storedBackupCount} backup key{storedBackupCount === 1 ? '' : 's'} stored — newly added keys are appended when you save.
                      </p>
                    )}
                    {storedBackupCount > 0 && clearBackupKeys && (
                      <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                        {newBackupKeys > 0
                          ? `All ${storedBackupCount} stored backup key${storedBackupCount === 1 ? '' : 's'} will be replaced by the ${newBackupKeys} new key${newBackupKeys === 1 ? '' : 's'} when you save.`
                          : `All ${storedBackupCount} stored backup key${storedBackupCount === 1 ? '' : 's'} will be removed when you save.`}
                      </p>
                    )}
                    {newBackupKeys > 0 && !clearBackupKeys && (
                      <p className="text-[11px] text-ink-500 dark:text-ink-400">
                        {newBackupKeys} new backup key{newBackupKeys === 1 ? '' : 's'} will be appended when you save.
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
                              Add #{idx + 1}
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
                              }}
                              placeholder={
                                storedBackupCount > 0 && !clearBackupKeys
                                  ? `Additional backup key #${idx + 1} (appended on save)`
                                  : `Backup API key #${idx + 1} (sk-...)`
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
                    <KeyStrategySelect
                      id="admin-ai-key-strategy"
                      value={normalizeKeyRotationStrategy(draft.apiKeyStrategy)}
                      onChange={(next) =>
                        setDraft((prev) => ({ ...prev, apiKeyStrategy: next }))
                      }
                      compact
                    />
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

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="relative w-full sm:w-64">
                  <Search
                    className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={userQuery}
                    onChange={(e) => {
                      setUserQuery(e.target.value);
                      setUsersPage(1);
                    }}
                    placeholder="Search name or email..."
                    aria-label="Search users"
                    className="w-full h-8 pl-8 pr-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                  />
                </div>
                <div className="w-40">
                  <CustomSelect
                    value={userStatusFilter}
                    onChange={(v) => {
                      setUserStatusFilter(v as 'all' | 'active' | 'disabled');
                      setUsersPage(1);
                    }}
                    size="sm"
                    fullWidth
                    ariaLabel="Filter accounts by status"
                    options={[
                      { value: 'all', label: 'All statuses' },
                      { value: 'active', label: 'Active' },
                      { value: 'disabled', label: 'Disabled' },
                    ]}
                  />
                </div>
              </div>

              <div className="r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 overflow-x-auto shadow-sm">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/70 text-[10px] uppercase tracking-wider text-ink-500 dark:text-ink-400">
                      <th scope="col" className="py-2.5 px-3.5 font-semibold">Account</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-24">Status</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-32">Role</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-32">Tier</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-28">Services</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-16 text-right">Notes</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-32">Joined</th>
                      <th scope="col" className="py-2.5 px-3.5 font-semibold w-24 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800">
                    {filteredUsers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-ink-500 dark:text-ink-400">
                          {users.length === 0
                            ? 'No registered accounts yet. The first account you register becomes the Owner.'
                            : 'No accounts match this filter.'}
                        </td>
                      </tr>
                    ) : (
                      pagedUsers.map((u) => {
                        const isOwner = u.role === 'owner';
                        const isSelf = u.id === adminUser?.id;
                        const disabled = u.status === 'disabled';
                        const revoked = u.disabledServices || [];
                        const rowBusy = busyUserAction === u.id;
                        return (
                          <tr
                            key={u.id}
                            className={`hover:bg-paper-50/70 dark:hover:bg-ink-800/40 ${
                              disabled ? 'bg-amber-50/40 dark:bg-amber-950/10' : ''
                            }`}
                          >
                            <td className="py-2.5 px-3.5">
                              <div className="font-medium text-ink-900 dark:text-paper-100 flex items-center gap-1.5">
                                <span>{u.name}</span>
                                {isSelf && (
                                  <span className="r-tag px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                                    You
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-ink-500 dark:text-ink-400">{u.email}</div>
                              {u.lastLoginAt ? (
                                <div className="text-[10px] text-ink-400 dark:text-ink-500 mt-0.5">
                                  Last login {new Date(u.lastLoginAt).toLocaleDateString()}
                                  {typeof u.activeSessions === 'number' && u.activeSessions > 0
                                    ? ` · ${u.activeSessions} session${u.activeSessions === 1 ? '' : 's'}`
                                    : ''}
                                </div>
                              ) : null}
                            </td>
                            <td className="py-2 px-3">
                              {disabled ? (
                                <span
                                  className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-semibold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-300/60 dark:border-amber-800"
                                  title={u.disabledReason ? `Reason: ${u.disabledReason}` : 'Account disabled'}
                                >
                                  <Ban className="w-3 h-3" aria-hidden="true" />
                                  Disabled
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-semibold bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                                  <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                  Active
                                </span>
                              )}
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
                                  onChange={(val) => {
                                    const nextRole = val as 'admin' | 'member';
                                    if (nextRole === 'admin' && u.role !== 'admin') {
                                      setPendingRoleChange({ user: u, role: 'admin' });
                                      return;
                                    }
                                    void handleRoleChange(u.id, nextRole);
                                  }}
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
                            <td className="py-2 px-3">
                              <button
                                type="button"
                                onClick={() => openManageUser(u)}
                                aria-label={`Service access for ${u.email}`}
                                className={`inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-medium border transition-colors ${
                                  revoked.length > 0
                                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300/60 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60'
                                    : 'bg-paper-50 dark:bg-ink-950 border-paper-200 dark:border-ink-800 text-ink-600 dark:text-paper-300 hover:bg-paper-100 dark:hover:bg-ink-800'
                                }`}
                              >
                                {revoked.length > 0 ? `${revoked.length} revoked` : 'All allowed'}
                              </button>
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-ink-600 dark:text-paper-300">
                              {u.noteCount}
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-ink-500 dark:text-ink-400 tabular-nums">
                              {new Date(u.createdAt).toLocaleDateString()}
                            </td>
                            <td className="py-2.5 px-3.5 text-right">
                              {!isOwner && !isSelf ? (
                                <DropdownMenu
                                  ariaLabel={`Actions for ${u.email}`}
                                  align="right"
                                  widthClass="w-60"
                                  trigger={
                                    <span className="inline-flex h-7 w-7 items-center justify-center r-control text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800">
                                      {rowBusy ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                      ) : (
                                        <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                                      )}
                                    </span>
                                  }
                                  items={[
                                    {
                                      id: 'manage',
                                      label: 'Manage user',
                                      description: 'Services, status and sessions',
                                      icon: <UserCog className="w-3.5 h-3.5" />,
                                      onClick: () => openManageUser(u),
                                    },
                                    {
                                      id: 'reset-password',
                                      label: 'Send password reset',
                                      description: 'Email a single-use reset link',
                                      icon: <KeyRound className="w-3.5 h-3.5" />,
                                      disabled: disabled || !emailDraft.configured,
                                      onClick: () => void handleSendReset(u),
                                    },
                                    {
                                      id: 'revoke-sessions',
                                      label: 'Sign out all sessions',
                                      description: 'End every active device session',
                                      icon: <Send className="w-3.5 h-3.5" />,
                                      disabled: (u.activeSessions ?? 0) === 0,
                                      onClick: () => void handleRevokeSessions(u),
                                    },
                                    ...(disabled
                                      ? [
                                          {
                                            id: 'enable',
                                            label: 'Enable account',
                                            description: 'Restore sign-in access',
                                            icon: <UserCheck className="w-3.5 h-3.5" />,
                                            dividerBefore: true,
                                            onClick: () => void handleSetDisabled(u, false),
                                          },
                                        ]
                                      : [
                                          {
                                            id: 'disable',
                                            label: 'Disable account',
                                            description: 'Block sign-in, keep all data',
                                            icon: <Ban className="w-3.5 h-3.5" />,
                                            dividerBefore: true,
                                            onClick: () => {
                                              setDisableReason('');
                                              setPendingDisableUser(u);
                                            },
                                          },
                                        ]),
                                    {
                                      id: 'delete',
                                      label: 'Delete account',
                                      description: 'Permanently remove user and data',
                                      icon: <Trash2 className="w-3.5 h-3.5" />,
                                      danger: true,
                                      dividerBefore: true,
                                      onClick: () => setPendingDeleteUser(u),
                                    },
                                  ]}
                                />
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
                {filteredUsers.length > 0 && (
                  <div className="px-4 py-2.5 border-t border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-600 dark:text-ink-400">
                    <div>
                      Showing{' '}
                      <span className="font-medium text-ink-900 dark:text-paper-100 tabular-nums">
                        {(safeUsersPage - 1) * usersPageSize + 1}–
                        {Math.min(filteredUsers.length, safeUsersPage * usersPageSize)}
                      </span>{' '}
                      of{' '}
                      <span className="font-medium text-ink-900 dark:text-paper-100 tabular-nums">
                        {filteredUsers.length.toLocaleString()}
                      </span>{' '}
                      account{filteredUsers.length === 1 ? '' : 's'}
                    </div>
                    <div className="flex items-center gap-2">
                      <CustomSelect
                        ariaLabel="Accounts per page"
                        size="sm"
                        align="right"
                        value={String(usersPageSize)}
                        onChange={(v) => {
                          setUsersPageSize(Number(v));
                          setUsersPage(1);
                        }}
                        options={[
                          { value: '10', label: '10 / page' },
                          { value: '25', label: '25 / page' },
                          { value: '50', label: '50 / page' },
                        ]}
                      />
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={safeUsersPage <= 1}
                          onClick={() => setUsersPage((p) => Math.max(1, p - 1))}
                          aria-label="Previous accounts page"
                          className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Prev</span>
                        </button>
                        <span className="px-2 tabular-nums text-[11px]">
                          {safeUsersPage} / {usersTotalPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeUsersPage >= usersTotalPages}
                          onClick={() => setUsersPage((p) => Math.min(usersTotalPages, p + 1))}
                          aria-label="Next accounts page"
                          className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {section === 'audit' && (
            <div className="space-y-5 text-xs">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Audit Log</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Recent account and workspace actions recorded by Folio (admin changes and assistant tool writes).
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-48">
                    <CustomSelect
                      value={auditActionFilter}
                      onChange={(v) => {
                        setAuditActionFilter(v);
                        setAuditPage(1);
                      }}
                      size="sm"
                      fullWidth
                      ariaLabel="Filter audit log by action"
                      options={[
                        { value: '', label: 'All actions' },
                        { value: 'user.', label: 'Account actions' },
                        { value: 'agent.', label: 'Assistant tool actions' },
                      ]}
                    />
                  </div>
                  <div className="w-32">
                    <CustomSelect
                      value={String(auditPageSize)}
                      onChange={(v) => {
                        setAuditPageSize(Number(v) || 25);
                        setAuditPage(1);
                      }}
                      size="sm"
                      fullWidth
                      ariaLabel="Audit entries per page"
                      options={[
                        { value: '10', label: '10 / page' },
                        { value: '25', label: '25 / page' },
                        { value: '50', label: '50 / page' },
                        { value: '100', label: '100 / page' },
                      ]}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadAudit({ page: auditPage })}
                    disabled={auditLoading}
                    className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {auditLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Refresh</span>
                  </button>
                </div>
                <span className="text-[11px] text-ink-500 dark:text-ink-400 tabular-nums">
                  {auditTotal === 0
                    ? '0 entries'
                    : `Showing ${auditRangeStart}–${auditRangeEnd} of ${auditTotal}`}
                </span>
              </div>
              {auditError && (
                <div role="alert" className="p-3 r-panel border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300">
                  {auditError}
                </div>
              )}
              <div className="r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 overflow-x-auto shadow-sm">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/70 text-[10px] uppercase tracking-wider text-ink-500 dark:text-ink-400">
                      <th scope="col" className="py-2.5 px-3.5 font-semibold w-40">When</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-36">Actor</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold w-48">Action</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800">
                    {auditEntries.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-10 text-center text-ink-500 dark:text-ink-400">
                          {auditLoading ? 'Loading audit log...' : 'No audit entries yet.'}
                        </td>
                      </tr>
                    ) : (
                      auditEntries.map((entry) => {
                        const actor = entry.actorEmail || entry.actorName || 'System';
                        const metaText = JSON.stringify(entry.metadata || {});
                        return (
                          <tr key={entry.id} className="hover:bg-paper-50/70 dark:hover:bg-ink-800/40 align-top">
                            <td className="py-2.5 px-3.5 text-[11px] text-ink-500 dark:text-ink-400 tabular-nums whitespace-nowrap">
                              {new Date(entry.createdAt).toLocaleString()}
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-ink-700 dark:text-paper-200 truncate max-w-[160px]" title={actor}>
                              {actor}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className="inline-flex r-tag px-2 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-700 dark:text-paper-200">
                                {entry.action}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-ink-500 dark:text-ink-400">
                              <span className="font-mono break-all line-clamp-2" title={metaText}>
                                {metaText.length > 180 ? `${metaText.slice(0, 180)}…` : metaText}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              {auditTotal > 0 && (
                <nav
                  aria-label="Audit log pagination"
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void loadAudit({ page: 1 })}
                      disabled={auditPage <= 1 || auditLoading}
                      aria-label="First page"
                      className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 font-medium tabular-nums disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      «
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadAudit({ page: auditPage - 1 })}
                      disabled={auditPage <= 1 || auditLoading}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 font-medium inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Prev</span>
                    </button>
                    {auditPageNumbers.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void loadAudit({ page: p })}
                        disabled={auditLoading}
                        aria-current={p === auditPage ? 'page' : undefined}
                        aria-label={`Page ${p}`}
                        className={`h-8 min-w-8 px-2 r-control border text-xs font-medium tabular-nums ${
                          p === auditPage
                            ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 border-transparent'
                            : 'border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800'
                        } disabled:opacity-60`}
                      >
                        {p}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void loadAudit({ page: auditPage + 1 })}
                      disabled={auditPage >= auditTotalPages || auditLoading}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 font-medium inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadAudit({ page: auditTotalPages })}
                      disabled={auditPage >= auditTotalPages || auditLoading}
                      aria-label="Last page"
                      className="h-8 px-2.5 r-control border border-paper-300 dark:border-ink-700 font-medium tabular-nums disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      »
                    </button>
                  </div>
                  <span className="text-[11px] text-ink-500 dark:text-ink-400 tabular-nums">
                    Page {auditPage} of {auditTotalPages}
                  </span>
                </nav>
              )}
            </div>
          )}

          {section === 'transcription' && (
            <div className="max-w-6xl space-y-5 text-xs">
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

              <VoiceCreditsCard refreshSignal={voiceCreditsRefresh} />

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
                    <label className="font-semibold">
                      Backup API Keys <span className="font-normal text-ink-500">(optional)</span>
                    </label>
                    <div className="flex items-center gap-1.5">
                      {trDraft.backupKeyCount > 0 && (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/20">
                          {trDraft.backupKeyCount} stored
                        </span>
                      )}
                      {trTypedBackupCount > 0 && (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                          {trTypedBackupCount} new
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={trDraft.geminiApiKeys.length >= 20}
                        onClick={() =>
                          setTrDraft((prev) => ({
                            ...prev,
                            geminiApiKeys: [...prev.geminiApiKeys, ''],
                          }))
                        }
                        className="inline-flex items-center gap-1 r-tag px-2 py-1 text-[11px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200 disabled:opacity-50"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                        <span>Add Backup Key</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 mb-2">
                    Tried in order after the primary key when it is rate-limited, rejected, or out of quota (HTTP 401 / 403 / 429).
                  </p>
                  <StoredBackupKeyChips
                    hints={trDraft.backupKeyHints}
                    removedIndices={removeGeminiBackupIndices}
                    clearingAll={clearGeminiBackupKeys}
                    onToggleRemove={(idx) =>
                      setRemoveGeminiBackupIndices((prev) => toggleIndex(prev, idx))
                    }
                  />
                  {trDraft.backupKeyCount > 0 && (
                    <p className="text-[11px] text-ink-600 dark:text-paper-300 mb-1">
                      {trDraft.backupKeyCount} backup key{trDraft.backupKeyCount === 1 ? '' : 's'} stored — newly added keys are appended when you save.
                    </p>
                  )}
                  {trDraft.backupKeyCount > 0 && (
                    <label
                      htmlFor="admin-clear-gemini-backup-keys"
                      className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer mb-1"
                    >
                      <input
                        id="admin-clear-gemini-backup-keys"
                        type="checkbox"
                        checked={clearGeminiBackupKeys}
                        onChange={(e) => setClearGeminiBackupKeys(e.target.checked)}
                        className="accent-[#2F5D50]"
                      />
                      <span>Clear all stored backup keys</span>
                    </label>
                  )}
                  {clearGeminiBackupKeys && trDraft.backupKeyCount > 0 && (
                    <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                      {trTypedBackupCount > 0
                        ? `All ${trDraft.backupKeyCount} stored backup key${trDraft.backupKeyCount === 1 ? '' : 's'} will be replaced by the ${trTypedBackupCount} new key${trTypedBackupCount === 1 ? '' : 's'} when you save.`
                        : `All ${trDraft.backupKeyCount} stored backup key${trDraft.backupKeyCount === 1 ? '' : 's'} will be removed when you save.`}
                    </p>
                  )}
                  {trTypedBackupCount > 0 && !clearGeminiBackupKeys && (
                    <p className="text-[11px] text-ink-500 dark:text-ink-400 mb-1">
                      {trTypedBackupCount} new backup key{trTypedBackupCount === 1 ? '' : 's'} will be appended to stored backup keys when you save.
                    </p>
                  )}
                  {trDraft.geminiApiKeys.length > 0 && (
                    <div className="space-y-2 mt-1">
                      {trDraft.geminiApiKeys.map((key, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <label
                            htmlFor={`admin-gemini-backup-key-${idx}`}
                            className="shrink-0 w-16 text-[10px] font-mono text-ink-500 dark:text-ink-400"
                          >
                            Add #{idx + 1}
                          </label>
                          <input
                            id={`admin-gemini-backup-key-${idx}`}
                            type="password"
                            autoComplete="new-password"
                            value={key}
                            onChange={(e) => {
                              const val = e.target.value;
                              setTrDraft((prev) => {
                                const next = [...prev.geminiApiKeys];
                                next[idx] = val;
                                return { ...prev, geminiApiKeys: next };
                              });
                            }}
                            placeholder="Paste a Gemini backup key (AIza...)"
                            className="flex-1 h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setTrDraft((prev) => ({
                                ...prev,
                                geminiApiKeys: prev.geminiApiKeys.filter((_, i) => i !== idx),
                              }))
                            }
                            aria-label={`Remove backup key #${idx + 1}`}
                            className="h-9 w-9 shrink-0 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <KeyStrategySelect
                    id="admin-gemini-key-strategy"
                    label="Gemini Key Routing Strategy"
                    value={trDraft.geminiKeyStrategy}
                    onChange={(next) =>
                      setTrDraft((prev) => ({ ...prev, geminiKeyStrategy: next }))
                    }
                    compact
                  />
                </div>

                <div className="pt-2 border-t border-paper-200 dark:border-ink-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold">Gemini Live &amp; Study Mode TTS Models</div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={
                          testingTtsProvider !== null ||
                          (!trDraft.geminiApiKey.trim() &&
                            trDraft.geminiApiKeys.every((k) => !k.trim()) &&
                            !trDraft.hasGeminiApiKey)
                        }
                        onClick={() => void handleTestVoiceProvider('gemini')}
                        className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {testingTtsProvider === 'gemini' ? (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Volume2 className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{testingTtsProvider === 'gemini' ? 'Testing…' : 'Test Voice'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={
                          fetchingGeminiModels ||
                          (!trDraft.geminiApiKey.trim() &&
                            trDraft.geminiApiKeys.every((k) => !k.trim()) &&
                            !trDraft.hasGeminiApiKey)
                        }
                        onClick={() => void handleFetchVoiceProviderModels('gemini')}
                        className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {fetchingGeminiModels ? (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{fetchingGeminiModels ? 'Fetching…' : 'Fetch Gemini Models'}</span>
                      </button>
                    </div>
                  </div>
                  {ttsTestResults.gemini && (
                    <div
                      role={ttsTestResults.gemini.ok ? 'status' : 'alert'}
                      className={`p-2.5 r-control border text-[11px] space-y-2 ${
                        ttsTestResults.gemini.ok
                          ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                          : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                      }`}
                    >
                      <div>{ttsTestResults.gemini.msg}</div>
                      {ttsTestResults.gemini.audioUrl && (
                        <audio
                          controls
                          src={ttsTestResults.gemini.audioUrl}
                          className="h-8 w-full max-w-sm"
                        />
                      )}
                    </div>
                  )}
                  {geminiFetchNotice && (
                    <div
                      role={geminiFetchNotice.ok ? 'status' : 'alert'}
                      className={`p-2 r-control border text-[11px] ${
                        geminiFetchNotice.ok
                          ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                          : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                      }`}
                    >
                      {geminiFetchNotice.msg}
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="admin-gemini-model" className="block font-semibold mb-1">
                        Gemini Live Model
                      </label>
                      {geminiLiveOptions.length > 0 ? (
                        <CustomSelect
                          value={trDraft.geminiModel}
                          onChange={(v) => setTrDraft((prev) => ({ ...prev, geminiModel: v }))}
                          size="sm"
                          fullWidth
                          searchable
                          allowCustomValue
                          searchPlaceholder="Search or type Gemini Live model..."
                          ariaLabel="Gemini Live model"
                          options={
                            geminiLiveOptions.some((o) => o.value === trDraft.geminiModel)
                              ? geminiLiveOptions
                              : [
                                  {
                                    value: trDraft.geminiModel,
                                    label: trDraft.geminiModel,
                                    description: 'Current model',
                                  },
                                  ...geminiLiveOptions,
                                ]
                          }
                        />
                      ) : (
                        <input
                          id="admin-gemini-model"
                          type="text"
                          value={trDraft.geminiModel}
                          onChange={(e) => setTrDraft((prev) => ({ ...prev, geminiModel: e.target.value }))}
                          placeholder="gemini-transcribe-live-1"
                          className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                        />
                      )}
                      <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400">
                        Default <code className="font-mono">gemini-transcribe-live-1</code>. Click <strong>Fetch Gemini Models</strong> to pick from available models.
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
                </div>

                <div className="pt-2 border-t border-paper-200 dark:border-ink-800">
                  <div className="font-semibold mb-1">Study Mode Audio Voice (Gemini TTS)</div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 mb-3">
                    Configure Gemini TTS model and voice here. Use the <strong>TTS Provider Priority &amp; Failover Order</strong> control below to choose which provider runs first and the fallback sequence.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="admin-gemini-tts-model" className="block font-semibold mb-1">
                        Gemini TTS Model
                      </label>
                      {geminiTtsOptions.length > 0 ? (
                        <CustomSelect
                          value={trDraft.geminiTtsModel}
                          onChange={(v) => setTrDraft((prev) => ({ ...prev, geminiTtsModel: v }))}
                          size="sm"
                          fullWidth
                          searchable
                          allowCustomValue
                          searchPlaceholder="Search or type Gemini TTS model..."
                          ariaLabel="Gemini TTS model"
                          options={
                            geminiTtsOptions.some((o) => o.value === trDraft.geminiTtsModel)
                              ? geminiTtsOptions
                              : [
                                  {
                                    value: trDraft.geminiTtsModel,
                                    label: trDraft.geminiTtsModel,
                                    description: 'Current model',
                                  },
                                  ...geminiTtsOptions,
                                ]
                          }
                        />
                      ) : (
                        <input
                          id="admin-gemini-tts-model"
                          type="text"
                          value={trDraft.geminiTtsModel}
                          onChange={(e) => setTrDraft((prev) => ({ ...prev, geminiTtsModel: e.target.value }))}
                          placeholder={DEFAULT_GEMINI_TTS_MODEL}
                          className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                        />
                      )}
                      <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400">
                        Default <code className="font-mono">{DEFAULT_GEMINI_TTS_MODEL}</code>. Click <strong>Fetch Gemini Models</strong> above to browse available models.
                      </p>
                    </div>
                    <div>
                      <label htmlFor="admin-gemini-voice" className="block font-semibold mb-1">
                        Gemini Voice
                      </label>
                      <CustomSelect
                        value={trDraft.geminiVoice}
                        onChange={(v) => setTrDraft((prev) => ({ ...prev, geminiVoice: v }))}
                        size="sm"
                        fullWidth
                        searchable
                        searchPlaceholder="Search Gemini voices..."
                        ariaLabel="Gemini TTS voice"
                        options={GEMINI_TTS_VOICES.map((v) => ({ value: v, label: v }))}
                      />
                      <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400">
                        Prebuilt Gemini voice used to narrate Study Mode audio overviews.
                      </p>
                    </div>
                  </div>
                </div>

                {/* TTS Provider Priority & Failover Order */}
                <div className="pt-3 border-t border-paper-200 dark:border-ink-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold">
                        TTS Provider Priority &amp; Failover Order
                      </div>
                      <p className="text-[11px] text-ink-500 dark:text-ink-400">
                        Choose which provider Study Mode uses by default (#1) and reposition who takes over if it fails or hits quota. Click <strong>Save Transcription Settings</strong> below to apply changes.
                      </p>
                    </div>
                    <span className="r-tag px-2 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                      {normalizeTtsProviderOrder(trDraft.ttsProviderOrder)
                        .map((p, idx) =>
                          `${idx + 1}. ${p === 'gemini' ? 'Gemini' : p === 'fish' ? 'Fish Audio' : 'ElevenLabs'}`
                        )
                        .join(' → ')}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {normalizeTtsProviderOrder(trDraft.ttsProviderOrder).map((provider, idx, list) => {
                      const isPrimary = idx === 0;
                      const label =
                        provider === 'gemini'
                          ? 'Google Gemini'
                          : provider === 'fish'
                          ? 'Fish Audio'
                          : 'ElevenLabs';
                      const keyCount =
                        provider === 'gemini'
                          ? trDraft.keyCount
                          : provider === 'fish'
                          ? trDraft.fishKeyCount
                          : trDraft.elevenlabsKeyCount;
                      const hasTypedKey =
                        provider === 'gemini'
                          ? Boolean(trDraft.geminiApiKey.trim() || trDraft.geminiApiKeys.some((k) => k.trim()))
                          : provider === 'fish'
                          ? Boolean(trDraft.fishApiKey.trim() || trDraft.fishApiKeys.some((k) => k.trim()))
                          : Boolean(trDraft.elevenlabsApiKey.trim() || trDraft.elevenlabsApiKeys.some((k) => k.trim()));
                      const ready = keyCount > 0 || hasTypedKey;

                      return (
                        <div
                          key={provider}
                          className={`p-3 r-control border flex flex-col justify-between gap-2.5 transition-colors ${
                            isPrimary
                              ? 'bg-accent-50/50 dark:bg-accent-900/20 border-accent-600/40 dark:border-emerald-500/40'
                              : 'bg-paper-50/70 dark:bg-ink-950/60 border-paper-200 dark:border-ink-800'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-semibold tabular-nums ${
                                    isPrimary
                                      ? 'bg-accent-600 text-white dark:bg-emerald-500 dark:text-ink-950'
                                      : 'bg-paper-200 dark:bg-ink-800 text-ink-700 dark:text-paper-200'
                                  }`}
                                >
                                  {idx + 1}
                                </span>
                                <span className="font-semibold text-ink-900 dark:text-paper-100 truncate">
                                  {label}
                                </span>
                              </div>
                              <div className="mt-1 flex items-center gap-1.5 text-[10px]">
                                <span
                                  className={`r-tag px-1.5 py-0.5 font-medium ${
                                    isPrimary
                                      ? 'bg-accent-600/15 text-accent-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                                      : 'bg-paper-200/70 dark:bg-ink-800 text-ink-600 dark:text-paper-300'
                                  }`}
                                >
                                  {isPrimary ? 'Default / Primary' : `Fallback #${idx}`}
                                </span>
                                <span
                                  className={
                                    ready
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-ink-400 dark:text-ink-500'
                                  }
                                >
                                  {ready
                                    ? keyCount > 0
                                      ? `${keyCount} key${keyCount === 1 ? '' : 's'}`
                                      : 'Key entered'
                                    : 'No key'}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-paper-200/70 dark:border-ink-800/70">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveTtsProvider(provider, -1)}
                                aria-label={`Move ${label} earlier in priority`}
                                title="Move earlier"
                                className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-0.5 text-[10px] font-medium disabled:opacity-35 disabled:cursor-not-allowed"
                              >
                                <ChevronLeft className="w-3 h-3" aria-hidden="true" />
                                <span>Earlier</span>
                              </button>
                              <button
                                type="button"
                                disabled={idx === list.length - 1}
                                onClick={() => moveTtsProvider(provider, 1)}
                                aria-label={`Move ${label} later in priority`}
                                title="Move later"
                                className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-0.5 text-[10px] font-medium disabled:opacity-35 disabled:cursor-not-allowed"
                              >
                                <span>Later</span>
                                <ChevronRight className="w-3 h-3" aria-hidden="true" />
                              </button>
                            </div>
                            {!isPrimary ? (
                              <button
                                type="button"
                                onClick={() => setPrimaryTtsProvider(provider)}
                                className="h-7 px-2 r-control border border-accent-600/40 dark:border-emerald-500/40 text-accent-700 dark:text-emerald-300 hover:bg-accent-50 dark:hover:bg-emerald-950/40 text-[10px] font-medium"
                              >
                                Set Default
                              </button>
                            ) : (
                              <span className="text-[10px] font-medium text-accent-700 dark:text-emerald-400">
                                Active Default
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Backup TTS Providers (Fish Audio & ElevenLabs) */}
                <div className="pt-3 border-t border-paper-200 dark:border-ink-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold">
                        Fish Audio &amp; ElevenLabs Credentials
                      </div>
                      <p className="text-[11px] text-ink-500 dark:text-ink-400">
                        Configure keys, models, and voices for Fish Audio and ElevenLabs. Keys stay encrypted at rest.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Fish Audio */}
                    <div className="p-4 r-control bg-paper-50/70 dark:bg-ink-950/60 border border-paper-200 dark:border-ink-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-ink-900 dark:text-paper-100">
                          Fish Audio <span className="font-normal text-ink-500">(fish.audio)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`r-tag px-1.5 py-0.5 text-[10px] font-medium ${
                              trDraft.hasFishApiKey
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                : 'bg-paper-200/70 dark:bg-ink-800 text-ink-500'
                            }`}
                          >
                            {trDraft.hasFishApiKey
                              ? `${trDraft.fishKeyCount} key${trDraft.fishKeyCount === 1 ? '' : 's'} ready`
                              : 'Not configured'}
                          </span>
                          <button
                            type="button"
                            disabled={
                              testingTtsProvider !== null ||
                              (!trDraft.fishApiKey.trim() &&
                                trDraft.fishApiKeys.every((k) => !k.trim()) &&
                                !trDraft.hasFishApiKey)
                            }
                            onClick={() => void handleTestVoiceProvider('fish')}
                            className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            {testingTtsProvider === 'fish' ? (
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Volume2 className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>{testingTtsProvider === 'fish' ? 'Testing…' : 'Test Voice'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={
                              fetchingFishModels ||
                              (!trDraft.fishApiKey.trim() &&
                                trDraft.fishApiKeys.every((k) => !k.trim()) &&
                                !trDraft.hasFishApiKey)
                            }
                            onClick={() => void handleFetchVoiceProviderModels('fish')}
                            className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            {fetchingFishModels ? (
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>{fetchingFishModels ? 'Fetching…' : 'Fetch Voices'}</span>
                          </button>
                        </div>
                      </div>

                      {ttsTestResults.fish && (
                        <div
                          role={ttsTestResults.fish.ok ? 'status' : 'alert'}
                          className={`p-2.5 r-control border text-[11px] space-y-2 ${
                            ttsTestResults.fish.ok
                              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                              : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                          }`}
                        >
                          <div>{ttsTestResults.fish.msg}</div>
                          {ttsTestResults.fish.audioUrl && (
                            <audio
                              controls
                              src={ttsTestResults.fish.audioUrl}
                              className="h-8 w-full"
                            />
                          )}
                        </div>
                      )}

                      {fishFetchNotice && (
                        <div
                          role={fishFetchNotice.ok ? 'status' : 'alert'}
                          className={`p-2 r-control border text-[11px] ${
                            fishFetchNotice.ok
                              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                              : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                          }`}
                        >
                          {fishFetchNotice.msg}
                        </div>
                      )}

                      <div>
                        <label htmlFor="admin-fish-key" className="block font-semibold mb-1">
                          Primary Fish Audio API Key
                        </label>
                        <input
                          id="admin-fish-key"
                          type="password"
                          autoComplete="new-password"
                          value={trDraft.fishApiKey}
                          onChange={(e) => {
                            const value = e.target.value;
                            setTrDraft((prev) => ({ ...prev, fishApiKey: value }));
                            if (value.trim()) setClearFishKey(false);
                          }}
                          placeholder={
                            trDraft.hasFishApiKey
                              ? `Stored key${trDraft.fishApiKeyHint ? ` (${trDraft.fishApiKeyHint})` : ''} — leave blank to keep`
                              : 'Paste your Fish Audio API key'
                          }
                          className="w-full h-9 px-3 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                        />
                        {trDraft.hasFishApiKey && !trDraft.fishApiKey.trim() && (
                          <label
                            htmlFor="admin-clear-fish-key"
                            className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                          >
                            <input
                              id="admin-clear-fish-key"
                              type="checkbox"
                              checked={clearFishKey}
                              onChange={(e) => setClearFishKey(e.target.checked)}
                              className="accent-[#2F5D50]"
                            />
                            <span>Clear stored Fish Audio primary key</span>
                          </label>
                        )}
                      </div>

                      {/* Fish Audio Backup Keys */}
                      <div className="pt-2 border-t border-paper-200/80 dark:border-ink-800 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[11px]">
                            Backup Keys <span className="font-normal text-ink-500">(optional)</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            {trDraft.fishBackupKeyCount > 0 && (
                              <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                                {trDraft.fishBackupKeyCount} stored
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={trDraft.fishApiKeys.length >= 20}
                              onClick={() =>
                                setTrDraft((prev) => ({
                                  ...prev,
                                  fishApiKeys: [...prev.fishApiKeys, ''],
                                }))
                              }
                              className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-medium bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-50"
                            >
                              <Plus className="w-3 h-3" aria-hidden="true" />
                              <span>Add Key</span>
                            </button>
                          </div>
                        </div>
                        <StoredBackupKeyChips
                          hints={trDraft.fishBackupKeyHints}
                          removedIndices={removeFishBackupIndices}
                          clearingAll={clearFishBackupKeys}
                          onToggleRemove={(idx) =>
                            setRemoveFishBackupIndices((prev) => toggleIndex(prev, idx))
                          }
                        />
                        {trDraft.fishBackupKeyCount > 0 && (
                          <label
                            htmlFor="admin-clear-fish-backups"
                            className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                          >
                            <input
                              id="admin-clear-fish-backups"
                              type="checkbox"
                              checked={clearFishBackupKeys}
                              onChange={(e) => setClearFishBackupKeys(e.target.checked)}
                              className="accent-[#2F5D50]"
                            />
                            <span>Clear all {trDraft.fishBackupKeyCount} stored backup key{trDraft.fishBackupKeyCount === 1 ? '' : 's'}</span>
                          </label>
                        )}
                        {trDraft.fishApiKeys.length > 0 && (
                          <div className="space-y-1.5">
                            {trDraft.fishApiKeys.map((key, idx) => (
                              <div key={idx} className="flex items-center gap-1.5">
                                <input
                                  type="password"
                                  autoComplete="new-password"
                                  value={key}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setTrDraft((prev) => {
                                      const next = [...prev.fishApiKeys];
                                      next[idx] = val;
                                      return { ...prev, fishApiKeys: next };
                                    });
                                  }}
                                  placeholder={
                                    trDraft.fishBackupKeyCount > 0 && !clearFishBackupKeys
                                      ? `Additional Fish backup key #${idx + 1} (appended)`
                                      : `Fish backup key #${idx + 1}`
                                  }
                                  className="flex-1 h-8 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTrDraft((prev) => ({
                                      ...prev,
                                      fishApiKeys: prev.fishApiKeys.filter((_, i) => i !== idx),
                                    }))
                                  }
                                  aria-label={`Remove Fish backup key #${idx + 1}`}
                                  className="h-8 w-8 shrink-0 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <KeyStrategySelect
                          id="admin-fish-key-strategy"
                          label="Fish Key Routing Strategy"
                          value={trDraft.fishKeyStrategy}
                          onChange={(next) =>
                            setTrDraft((prev) => ({ ...prev, fishKeyStrategy: next }))
                          }
                          compact
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold mb-1">Fish Engine Model</label>
                          <CustomSelect
                            value={trDraft.fishModel}
                            onChange={(v) => setTrDraft((prev) => ({ ...prev, fishModel: v }))}
                            size="sm"
                            fullWidth
                            searchable
                            allowCustomValue
                            searchPlaceholder="Search or type Fish model (e.g. s3-pro-free)..."
                            ariaLabel="Fish Audio TTS model"
                            options={(() => {
                              const base =
                                fishModelOptions.length > 0
                                  ? fishModelOptions
                                  : FISH_TTS_MODEL_OPTIONS;
                              return base.some((o) => o.value === trDraft.fishModel)
                                ? base
                                : [
                                    {
                                      value: trDraft.fishModel,
                                      label: trDraft.fishModel,
                                      description: 'Custom model',
                                    },
                                    ...base,
                                  ];
                            })()}
                          />
                          <p className="mt-1 text-[10px] text-ink-500 dark:text-ink-400">
                            Search or type any custom model ID (e.g. <code className="font-mono">s3-pro-free</code>).
                          </p>
                        </div>
                        <div>
                          <label htmlFor="admin-fish-ref" className="block font-semibold mb-1">
                            Voice Reference ID <span className="font-normal text-ink-500">(optional)</span>
                          </label>
                          {fishVoiceOptions.length > 0 ? (
                            <CustomSelect
                              value={trDraft.fishReferenceId}
                              onChange={(v) =>
                                setTrDraft((prev) => ({ ...prev, fishReferenceId: v }))
                              }
                              size="sm"
                              fullWidth
                              searchable
                              allowCustomValue
                              searchPlaceholder="Search voices or paste reference ID..."
                              ariaLabel="Fish Audio voice reference"
                              options={
                                fishVoiceOptions.some((o) => o.value === trDraft.fishReferenceId)
                                  ? fishVoiceOptions
                                  : [
                                      {
                                        value: trDraft.fishReferenceId,
                                        label: trDraft.fishReferenceId || 'Default Fish Voice',
                                        description: 'Current reference ID',
                                      },
                                      ...fishVoiceOptions,
                                    ]
                              }
                            />
                          ) : (
                            <input
                              id="admin-fish-ref"
                              type="text"
                              value={trDraft.fishReferenceId}
                              onChange={(e) =>
                                setTrDraft((prev) => ({ ...prev, fishReferenceId: e.target.value }))
                              }
                              placeholder="Default Fish voice (or Fetch Voices)"
                              className="w-full h-9 px-3 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                            />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* ElevenLabs */}
                    <div className="p-4 r-control bg-paper-50/70 dark:bg-ink-950/60 border border-paper-200 dark:border-ink-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-ink-900 dark:text-paper-100">
                          ElevenLabs <span className="font-normal text-ink-500">(elevenlabs.io)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`r-tag px-1.5 py-0.5 text-[10px] font-medium ${
                              trDraft.hasElevenlabsApiKey
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                : 'bg-paper-200/70 dark:bg-ink-800 text-ink-500'
                            }`}
                          >
                            {trDraft.hasElevenlabsApiKey
                              ? `${trDraft.elevenlabsKeyCount} key${trDraft.elevenlabsKeyCount === 1 ? '' : 's'} ready`
                              : 'Not configured'}
                          </span>
                          <button
                            type="button"
                            disabled={
                              testingTtsProvider !== null ||
                              (!trDraft.elevenlabsApiKey.trim() &&
                                trDraft.elevenlabsApiKeys.every((k) => !k.trim()) &&
                                !trDraft.hasElevenlabsApiKey)
                            }
                            onClick={() => void handleTestVoiceProvider('elevenlabs')}
                            className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            {testingTtsProvider === 'elevenlabs' ? (
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Volume2 className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>
                              {testingTtsProvider === 'elevenlabs' ? 'Testing…' : 'Test Voice'}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={
                              fetchingElevenModels ||
                              (!trDraft.elevenlabsApiKey.trim() &&
                                trDraft.elevenlabsApiKeys.every((k) => !k.trim()) &&
                                !trDraft.hasElevenlabsApiKey)
                            }
                            onClick={() => void handleFetchVoiceProviderModels('elevenlabs')}
                            className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            {fetchingElevenModels ? (
                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            )}
                            <span>{fetchingElevenModels ? 'Fetching…' : 'Fetch Models'}</span>
                          </button>
                        </div>
                      </div>

                      {ttsTestResults.elevenlabs && (
                        <div
                          role={ttsTestResults.elevenlabs.ok ? 'status' : 'alert'}
                          className={`p-2.5 r-control border text-[11px] space-y-2 ${
                            ttsTestResults.elevenlabs.ok
                              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                              : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                          }`}
                        >
                          <div>{ttsTestResults.elevenlabs.msg}</div>
                          {ttsTestResults.elevenlabs.audioUrl && (
                            <audio
                              controls
                              src={ttsTestResults.elevenlabs.audioUrl}
                              className="h-8 w-full"
                            />
                          )}
                        </div>
                      )}

                      {elevenFetchNotice && (
                        <div
                          role={elevenFetchNotice.ok ? 'status' : 'alert'}
                          className={`p-2 r-control border text-[11px] ${
                            elevenFetchNotice.ok
                              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                              : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                          }`}
                        >
                          {elevenFetchNotice.msg}
                        </div>
                      )}

                      <div>
                        <label htmlFor="admin-elevenlabs-key" className="block font-semibold mb-1">
                          Primary ElevenLabs API Key
                        </label>
                        <input
                          id="admin-elevenlabs-key"
                          type="password"
                          autoComplete="new-password"
                          value={trDraft.elevenlabsApiKey}
                          onChange={(e) => {
                            const value = e.target.value;
                            setTrDraft((prev) => ({ ...prev, elevenlabsApiKey: value }));
                            if (value.trim()) setClearElevenlabsKey(false);
                          }}
                          placeholder={
                            trDraft.hasElevenlabsApiKey
                              ? `Stored key${trDraft.elevenlabsApiKeyHint ? ` (${trDraft.elevenlabsApiKeyHint})` : ''} — leave blank to keep`
                              : 'Paste your ElevenLabs API key'
                          }
                          className="w-full h-9 px-3 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                        />
                        {trDraft.hasElevenlabsApiKey && !trDraft.elevenlabsApiKey.trim() && (
                          <label
                            htmlFor="admin-clear-elevenlabs-key"
                            className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                          >
                            <input
                              id="admin-clear-elevenlabs-key"
                              type="checkbox"
                              checked={clearElevenlabsKey}
                              onChange={(e) => setClearElevenlabsKey(e.target.checked)}
                              className="accent-[#2F5D50]"
                            />
                            <span>Clear stored ElevenLabs primary key</span>
                          </label>
                        )}
                      </div>

                      {/* ElevenLabs Backup Keys */}
                      <div className="pt-2 border-t border-paper-200/80 dark:border-ink-800 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[11px]">
                            Backup Keys <span className="font-normal text-ink-500">(optional)</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            {trDraft.elevenlabsBackupKeyCount > 0 && (
                              <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                                {trDraft.elevenlabsBackupKeyCount} stored
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={trDraft.elevenlabsApiKeys.length >= 20}
                              onClick={() =>
                                setTrDraft((prev) => ({
                                  ...prev,
                                  elevenlabsApiKeys: [...prev.elevenlabsApiKeys, ''],
                                }))
                              }
                              className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-medium bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-50"
                            >
                              <Plus className="w-3 h-3" aria-hidden="true" />
                              <span>Add Key</span>
                            </button>
                          </div>
                        </div>
                        <StoredBackupKeyChips
                          hints={trDraft.elevenlabsBackupKeyHints}
                          removedIndices={removeElevenlabsBackupIndices}
                          clearingAll={clearElevenlabsBackupKeys}
                          onToggleRemove={(idx) =>
                            setRemoveElevenlabsBackupIndices((prev) => toggleIndex(prev, idx))
                          }
                        />
                        {trDraft.elevenlabsBackupKeyCount > 0 && (
                            <label
                              htmlFor="admin-clear-elevenlabs-backups"
                              className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                            >
                              <input
                                id="admin-clear-elevenlabs-backups"
                                type="checkbox"
                                checked={clearElevenlabsBackupKeys}
                                onChange={(e) => setClearElevenlabsBackupKeys(e.target.checked)}
                                className="accent-[#2F5D50]"
                              />
                              <span>
                                Clear all {trDraft.elevenlabsBackupKeyCount} stored backup key
                                {trDraft.elevenlabsBackupKeyCount === 1 ? '' : 's'}
                              </span>
                            </label>
                          )}
                        {trDraft.elevenlabsApiKeys.length > 0 && (
                          <div className="space-y-1.5">
                            {trDraft.elevenlabsApiKeys.map((key, idx) => (
                              <div key={idx} className="flex items-center gap-1.5">
                                <input
                                  type="password"
                                  autoComplete="new-password"
                                  value={key}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setTrDraft((prev) => {
                                      const next = [...prev.elevenlabsApiKeys];
                                      next[idx] = val;
                                      return { ...prev, elevenlabsApiKeys: next };
                                    });
                                  }}
                                  placeholder={
                                    trDraft.elevenlabsBackupKeyCount > 0 && !clearElevenlabsBackupKeys
                                      ? `Additional ElevenLabs backup key #${idx + 1} (appended)`
                                      : `ElevenLabs backup key #${idx + 1}`
                                  }
                                  className="flex-1 h-8 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTrDraft((prev) => ({
                                      ...prev,
                                      elevenlabsApiKeys: prev.elevenlabsApiKeys.filter(
                                        (_, i) => i !== idx
                                      ),
                                    }))
                                  }
                                  aria-label={`Remove ElevenLabs backup key #${idx + 1}`}
                                  className="h-8 w-8 shrink-0 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <KeyStrategySelect
                          id="admin-elevenlabs-key-strategy"
                          label="ElevenLabs Key Routing Strategy"
                          value={trDraft.elevenlabsKeyStrategy}
                          onChange={(next) =>
                            setTrDraft((prev) => ({ ...prev, elevenlabsKeyStrategy: next }))
                          }
                          compact
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold mb-1">ElevenLabs Model</label>
                          <CustomSelect
                            value={trDraft.elevenlabsModelId}
                            onChange={(v) =>
                              setTrDraft((prev) => ({ ...prev, elevenlabsModelId: v }))
                            }
                            size="sm"
                            fullWidth
                            searchable
                            allowCustomValue
                            searchPlaceholder="Search or type ElevenLabs model..."
                            ariaLabel="ElevenLabs TTS model"
                            options={
                              elevenModelOptions.length > 0
                                ? elevenModelOptions.some(
                                    (o) => o.value === trDraft.elevenlabsModelId
                                  )
                                  ? elevenModelOptions
                                  : [
                                      {
                                        value: trDraft.elevenlabsModelId,
                                        label: trDraft.elevenlabsModelId,
                                        description: 'Current model',
                                      },
                                      ...elevenModelOptions,
                                    ]
                                : (() => {
                                    const base = ELEVENLABS_TTS_MODELS.map((m) => ({
                                      value: m,
                                      label: m,
                                    }));
                                    return base.some((o) => o.value === trDraft.elevenlabsModelId)
                                      ? base
                                      : [
                                          {
                                            value: trDraft.elevenlabsModelId,
                                            label: trDraft.elevenlabsModelId,
                                            description: 'Custom model',
                                          },
                                          ...base,
                                        ];
                                  })()
                            }
                          />
                        </div>
                        <div>
                          <label htmlFor="admin-elevenlabs-voice" className="block font-semibold mb-1">
                            Voice
                          </label>
                          {elevenVoiceOptions.length > 0 ? (
                            <CustomSelect
                              value={trDraft.elevenlabsVoiceId}
                              onChange={(v) =>
                                setTrDraft((prev) => ({ ...prev, elevenlabsVoiceId: v }))
                              }
                              size="sm"
                              fullWidth
                              searchable
                              allowCustomValue
                              searchPlaceholder="Search voices or paste voice ID..."
                              ariaLabel="ElevenLabs voice"
                              options={
                                elevenVoiceOptions.some(
                                  (o) => o.value === trDraft.elevenlabsVoiceId
                                )
                                  ? elevenVoiceOptions
                                  : [
                                      {
                                        value: trDraft.elevenlabsVoiceId,
                                        label: trDraft.elevenlabsVoiceId,
                                        description: 'Current voice ID',
                                      },
                                      ...elevenVoiceOptions,
                                    ]
                              }
                            />
                          ) : (
                            <input
                              id="admin-elevenlabs-voice"
                              type="text"
                              value={trDraft.elevenlabsVoiceId}
                              onChange={(e) =>
                                setTrDraft((prev) => ({ ...prev, elevenlabsVoiceId: e.target.value }))
                              }
                              placeholder={DEFAULT_ELEVENLABS_VOICE_ID}
                              className="w-full h-9 px-3 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                            />
                          )}
                        </div>
                      </div>
                    </div>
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

          {section === 'email' && (
            <div className="max-w-6xl space-y-5 text-xs">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Email</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Outgoing email for password resets, welcome messages, and share links. Uses Google SMTP
                  (<code className="font-mono">smtp.gmail.com</code>) with a Gmail App Password — no third-party email
                  service. Credentials live only in <code className="font-mono">.env.local</code> and are never stored in
                  the database or sent to browsers.
                </p>
              </div>

              <div
                className={`p-4 r-panel border shadow-sm flex items-start gap-3 ${
                  emailDraft.configured
                    ? 'bg-accent-50/70 dark:bg-accent-900/25 border-accent-600/30'
                    : 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800'
                }`}
              >
                {emailDraft.configured ? (
                  <CheckCircle2 className="w-4 h-4 text-accent-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div className="min-w-0 space-y-1">
                  <div className="font-semibold text-ink-950 dark:text-paper-50">
                    {emailDraft.configured ? 'SMTP email is configured' : 'SMTP email is not configured'}
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    {emailDraft.configured
                      ? 'Password resets, welcome emails, and “Email Share Link” are available. Send a test email below to confirm delivery.'
                      : `Set the missing variables in .env.local and restart the server: ${emailDraft.missing.join(', ') || 'SMTP_USER, SMTP_PASS'}.`}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7 p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3 shadow-sm">
                  <div className="font-semibold">SMTP connection (.env.local)</div>
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
                    {[
                      ['SMTP_HOST', emailDraft.host || '—'],
                      ['SMTP_PORT', String(emailDraft.port)],
                      ['SMTP_SECURE', emailDraft.secure ? 'true (TLS on connect)' : 'false (STARTTLS)'],
                      ['SMTP_USER', emailDraft.user || '—'],
                      ['SMTP_PASS', emailDraft.hasPassword ? '•••••••• (set)' : 'Not set'],
                      ['SMTP_FROM', emailDraft.from || '—'],
                      ['FOLIO_APP_URL', emailDraft.appUrl || '(uses request origin)'],
                      ['EMAIL_LOGO_URL', emailDraft.logoUrl || '(embedded attachment)'],
                      ['EMAIL_LOGO_DARK_URL', emailDraft.logoDarkUrl || '(same as light)'],
                    ].map(([label, value]) => (
                      <div key={label} className="flex items-baseline justify-between gap-3 border-b border-paper-200/70 dark:border-ink-800 pb-1.5">
                        <dt className="font-mono text-[11px] text-ink-500 dark:text-ink-400">{label}</dt>
                        <dd className="font-mono text-[11px] text-ink-900 dark:text-paper-100 truncate text-right">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
                    Google requires 2-Step Verification for App Passwords: Google Account → Security → App Passwords → create
                    one for “Folio”. Put your full Gmail address in <code className="font-mono">SMTP_USER</code> and the
                    16-character App Password in <code className="font-mono">SMTP_PASS</code>. Restart the server after
                    changing <code className="font-mono">.env.local</code>.
                  </p>
                </div>

                <form
                  onSubmit={handleTestEmail}
                  className="lg:col-span-5 p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-3 shadow-sm"
                >
                  <div className="font-semibold flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                    <span>Send test email</span>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex-1 min-w-[200px]">
                      <label htmlFor="admin-email-test-to" className="block font-semibold mb-1">
                        Recipient
                      </label>
                      <input
                        id="admin-email-test-to"
                        type="email"
                        value={emailTestTo}
                        onChange={(e) => {
                          setEmailTestTo(e.target.value);
                          if (emailTest) setEmailTest(null);
                        }}
                        placeholder="you@example.com"
                        className="w-full h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={testingEmail || !emailDraft.configured}
                      aria-busy={testingEmail}
                      className="h-8 px-3.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      {testingEmail ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{testingEmail ? 'Sending…' : 'Send test email'}</span>
                    </button>
                  </div>
                  {emailTest && (
                    <div
                      role={emailTest.ok ? 'status' : 'alert'}
                      className={`p-2.5 r-control border text-[11px] ${
                        emailTest.ok
                          ? 'border-accent-600/30 bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                          : 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                      }`}
                    >
                      {emailTest.msg}
                    </div>
                  )}
                  <p className="text-[11px] text-ink-500 dark:text-ink-400">
                    Sends a test message with the current SMTP settings so you can verify delivery and the Folio template
                    styling in your inbox.
                  </p>
                </form>
              </div>

              <EmailDeliveryLogPanel refreshSignal={emailLogRefresh} />
            </div>
          )}

          {section === 'websearch' && (
            <div className="max-w-6xl space-y-5 text-xs">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Web Search</h1>
                <p className="text-xs text-ink-500 dark:text-ink-400">
                  Lets the AI assistant search the public web (<code className="font-mono">web_search</code>) and read
                  pages (<code className="font-mono">fetch_web_page</code>) when a question needs current or outside
                  information. Powered by <span className="font-medium">Serper</span> (Google search API). When no key is
                  saved here, the tools are hidden from the assistant unless the <code className="font-mono">SERPER_API_KEY</code>{' '}
                  environment variable is set. Keys are encrypted at rest and never sent to browsers.
                </p>
              </div>

              <WebSearchCreditsSection refreshSignal={wsCreditsRefresh}>
              <form
                onSubmit={handleSaveWebSearch}
                className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-4 shadow-sm"
              >
                <div>
                  <label htmlFor="admin-serper-key" className="block font-semibold mb-1">
                    Serper API Key
                  </label>
                  <input
                    id="admin-serper-key"
                    type="password"
                    autoComplete="new-password"
                    value={wsDraft.serperApiKey}
                    onChange={(e) => {
                      const value = e.target.value;
                      setWsDraft((prev) => ({ ...prev, serperApiKey: value }));
                      if (value.trim()) setClearSerperKey(false);
                    }}
                    placeholder={
                      wsDraft.hasSerperApiKey
                        ? `Stored key${wsDraft.serperApiKeyHint ? ` (${wsDraft.serperApiKeyHint})` : ''} — leave blank to keep`
                        : 'Paste a key from serper.dev'
                    }
                    className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                  />
                  <div className="mt-1.5 space-y-1">
                    {wsDraft.hasSerperApiKey && !wsDraft.serperApiKey.trim() && (
                      <label
                        htmlFor="admin-clear-serper-key"
                        className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer"
                      >
                        <input
                          id="admin-clear-serper-key"
                          type="checkbox"
                          checked={clearSerperKey}
                          onChange={(e) => setClearSerperKey(e.target.checked)}
                          className="accent-[#2F5D50]"
                        />
                        <span>Clear stored Serper key</span>
                      </label>
                    )}
                    {clearSerperKey && !wsDraft.serperApiKey.trim() && wsDraft.hasSerperApiKey && (
                      <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                        The stored Serper key will be removed when you save.
                      </p>
                    )}
                    {wsDraft.source === 'env' && !wsDraft.serperApiKey.trim() && (
                      <p role="status" className="text-[11px] text-ink-500 dark:text-ink-400">
                        Currently using the <code className="font-mono">SERPER_API_KEY</code> environment variable. Saving a key
                        here takes precedence.
                      </p>
                    )}
                    <p className="text-[11px] text-ink-500 dark:text-ink-400">
                      Create a key at <span className="font-mono">serper.dev</span>. Free tier includes 2,500 searches.
                      Serper keys are 40-character strings — do not paste a key from another provider (OpenAI, Groq, Gemini, …).
                    </p>
                  </div>
                </div>

                <div className="pt-2 border-t border-paper-200 dark:border-ink-800">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="font-semibold">
                      Backup API Keys <span className="font-normal text-ink-500">(optional)</span>
                    </label>
                    <div className="flex items-center gap-1.5">
                      {wsDraft.backupKeyCount > 0 && (
                        <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/20">
                          {wsDraft.backupKeyCount} stored
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setWsDraft((prev) => ({
                            ...prev,
                            serperApiKeys: [...prev.serperApiKeys, ''],
                          }))
                        }
                        className="inline-flex items-center gap-1 r-tag px-2 py-1 text-[11px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                        <span>Add Backup Key</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 mb-2">
                    Tried in order after the primary key when it is rejected, rate-limited, or out of credits (HTTP 401 / 402 / 403 / 429).
                  </p>
                  <StoredBackupKeyChips
                    hints={wsDraft.backupKeyHints}
                    removedIndices={removeSerperBackupIndices}
                    clearingAll={clearSerperBackupKeys}
                    onToggleRemove={(idx) =>
                      setRemoveSerperBackupIndices((prev) => toggleIndex(prev, idx))
                    }
                  />
                  {wsDraft.backupKeyCount > 0 && (
                    <p className="text-[11px] text-ink-600 dark:text-paper-300 mb-1">
                      {wsDraft.backupKeyCount} backup key{wsDraft.backupKeyCount === 1 ? '' : 's'} stored — newly added keys are appended when you save.
                    </p>
                  )}
                  {wsDraft.backupKeyCount > 0 && (
                    <label
                      htmlFor="admin-clear-serper-backup-keys"
                      className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-paper-300 cursor-pointer mb-1"
                    >
                      <input
                        id="admin-clear-serper-backup-keys"
                        type="checkbox"
                        checked={clearSerperBackupKeys}
                        onChange={(e) => setClearSerperBackupKeys(e.target.checked)}
                        className="accent-[#2F5D50]"
                      />
                      <span>Clear all stored backup keys</span>
                    </label>
                  )}
                  {clearSerperBackupKeys && wsDraft.backupKeyCount > 0 && (
                    <p role="status" className="text-[11px] text-amber-800 dark:text-amber-300">
                      {wsDraft.serperApiKeys.some((k) => k.trim())
                        ? `All ${wsDraft.backupKeyCount} stored backup key${wsDraft.backupKeyCount === 1 ? '' : 's'} will be replaced by the new key(s) when you save.`
                        : `All ${wsDraft.backupKeyCount} stored backup key${wsDraft.backupKeyCount === 1 ? '' : 's'} will be removed when you save.`}
                    </p>
                  )}
                  {wsDraft.serperApiKeys.length > 0 && (
                    <div className="space-y-2 mt-1">
                      {wsDraft.serperApiKeys.map((key, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <label
                            htmlFor={`admin-serper-backup-key-${idx}`}
                            className="shrink-0 w-16 text-[10px] font-mono text-ink-500 dark:text-ink-400"
                          >
                            Add #{idx + 1}
                          </label>
                          <input
                            id={`admin-serper-backup-key-${idx}`}
                            type="password"
                            autoComplete="new-password"
                            value={key}
                            onChange={(e) => {
                              const val = e.target.value;
                              setWsDraft((prev) => {
                                const next = [...prev.serperApiKeys];
                                next[idx] = val;
                                return { ...prev, serperApiKeys: next };
                              });
                            }}
                            placeholder="Paste a Serper backup key"
                            className="flex-1 h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setWsDraft((prev) => ({
                                ...prev,
                                serperApiKeys: prev.serperApiKeys.filter((_, i) => i !== idx),
                              }))
                            }
                            aria-label={`Remove backup key #${idx + 1}`}
                            className="h-9 w-9 shrink-0 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 text-ink-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <KeyStrategySelect
                    id="admin-serper-key-strategy"
                    label="Serper Key Routing Strategy"
                    value={wsDraft.keyStrategy}
                    onChange={(next) =>
                      setWsDraft((prev) => ({ ...prev, keyStrategy: next }))
                    }
                  />
                </div>

                {wsDraft.keyWarning && !wsDraft.serperApiKey.trim() && (
                  <p
                    role="alert"
                    className="text-[11px] px-2.5 py-1.5 r-control border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200"
                  >
                    The stored key will not work: {wsDraft.keyWarning}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-paper-200 dark:border-ink-800">
                  <span className="text-[11px] text-ink-500 dark:text-ink-400">
                    {wsDraft.configured
                      ? wsDraft.source === 'env' && !wsDraft.hasSerperApiKey
                        ? 'Web search is active via the SERPER_API_KEY environment variable.'
                        : wsDraft.keyWarning && !wsDraft.serperApiKey.trim()
                        ? `Web search is configured${wsDraft.serperApiKeyHint ? ` (key ${wsDraft.serperApiKeyHint})` : ''} — but the stored key looks invalid.`
                        : `Web search is active${wsDraft.serperApiKeyHint ? ` (key ${wsDraft.serperApiKeyHint})` : ''}${
                            wsDraft.keyCount > 1
                              ? ` + ${wsDraft.keyCount - 1} backup${wsDraft.keyCount - 1 === 1 ? '' : 's'}`
                              : ''
                          }.`
                      : 'Web search is off — the assistant cannot search the web yet.'}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleTestWebSearch()}
                      disabled={
                        testingWebSearch ||
                        savingWebSearch ||
                        (!wsDraft.serperApiKey.trim() &&
                          wsDraft.serperApiKeys.every((k) => !k.trim()) &&
                          !wsDraft.hasSerperApiKey &&
                          wsDraft.source !== 'env')
                      }
                      aria-busy={testingWebSearch}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-ink-700 dark:text-paper-200 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {testingWebSearch && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      <span>{testingWebSearch ? 'Testing' : 'Test Key'}</span>
                    </button>
                    <button
                      type="submit"
                      disabled={savingWebSearch}
                      aria-busy={savingWebSearch}
                      className="h-8 px-4 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60 shrink-0"
                    >
                      {savingWebSearch && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      <span>{savingWebSearch ? 'Saving' : 'Save Web Search Settings'}</span>
                    </button>
                  </div>
                </div>
                {webSearchTest && (
                  <p
                    role={webSearchTest.ok ? 'status' : 'alert'}
                    className={`text-[11px] px-2.5 py-1.5 r-control border ${
                      webSearchTest.ok
                        ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                        : 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                    }`}
                  >
                    {webSearchTest.msg}
                  </p>
                )}
              </form>
              </WebSearchCreditsSection>
            </div>
          )}

          {section === 'system' && (
            <div className="max-w-6xl space-y-5 text-xs">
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
                  <span className="font-semibold">Remote HTTP MCP Server (Per-User Isolated)</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyMcpJson(mcpJson)}
                    aria-label="Copy MCP server configuration JSON"
                    className="text-[11px] font-medium text-accent-600 dark:text-emerald-400 hover:underline"
                  >
                    Copy JSON
                  </button>
                </div>
                <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
                  External AI tools (Claude Desktop, Cursor, VS Code, Antigravity) connect over HTTPS using per-user Personal Access Tokens created in{' '}
                  <span className="font-medium text-ink-700 dark:text-paper-200">Workspace Settings → MCP &amp; Integrations</span>. Database credentials are never shared, every query is isolated to the token owner, and Private-locked notes are automatically excluded.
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
          role={toast.ok ? 'status' : 'alert'}
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 px-3.5 py-2 r-control text-xs font-medium shadow-lg inline-flex items-center gap-2 animate-menu-in ${
            toast.ok
              ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
              : 'bg-amber-50 dark:bg-amber-950 border border-amber-400 dark:border-amber-700 text-amber-950 dark:text-amber-100'
          }`}
        >
          {toast.ok ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 dark:text-accent-600" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-300" aria-hidden="true" />
          )}
          <span>{toast.msg}</span>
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
        open={Boolean(pendingRoleChange)}
        title="Grant Admin Access?"
        description={
          pendingRoleChange
            ? `Give "${pendingRoleChange.user.email}" full administrator access to all global AI, email, transcription and user settings?`
            : ''
        }
        confirmLabel="Make Admin"
        onCancel={() => setPendingRoleChange(null)}
        onConfirm={() => {
          const pending = pendingRoleChange;
          if (!pending) return;
          setPendingRoleChange(null);
          void handleRoleChange(pending.user.id, pending.role);
        }}
      />

      <Modal
        open={Boolean(pendingDisableUser)}
        onClose={() => setPendingDisableUser(null)}
        title="Disable Account?"
        className="max-w-md"
        busy={busyUserAction !== null}
        footer={
          <div className="px-4 py-3 border-t border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/40 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingDisableUser(null)}
              disabled={busyUserAction !== null}
              className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-xs font-medium disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (pendingDisableUser) void handleSetDisabled(pendingDisableUser, true);
              }}
              disabled={busyUserAction !== null}
              className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {busyUserAction !== null && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>Disable Account</span>
            </button>
          </div>
        }
      >
        <div className="p-5 space-y-3 text-xs">
          <p className="text-ink-600 dark:text-paper-300 leading-relaxed">
            Disable <span className="font-semibold">{pendingDisableUser?.email}</span>? They will be signed out
            immediately, cannot sign in again, and their notes and data are kept until you re-enable the account.
          </p>
          <div>
            <label htmlFor="admin-disable-reason" className="block font-semibold mb-1">
              Reason <span className="font-normal text-ink-500">(optional, internal only)</span>
            </label>
            <textarea
              id="admin-disable-reason"
              rows={2}
              value={disableReason}
              onChange={(e) => setDisableReason(e.target.value)}
              placeholder="e.g. Terms of service abuse"
              maxLength={300}
              className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(manageUser)}
        onClose={() => setManageUserId(null)}
        title={
          <span className="inline-flex items-center gap-2">
            <UserCog className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
            <span>Manage User</span>
          </span>
        }
        className="max-w-lg"
        busy={savingManage}
        footer={
          <div className="px-4 py-3 border-t border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/40 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setManageUserId(null)}
              disabled={savingManage}
              className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-xs font-medium disabled:opacity-60"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => void handleSaveManageServices()}
              disabled={savingManage || !manageUser}
              className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {savingManage && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>{savingManage ? 'Saving' : 'Save Service Access'}</span>
            </button>
          </div>
        }
      >
        {manageUser && (
          <div className="p-5 space-y-4 text-xs">
            <div className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink-900 dark:text-paper-100">{manageUser.name}</span>
                {manageUser.status === 'disabled' ? (
                  <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-semibold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300">
                    <Ban className="w-3 h-3" aria-hidden="true" />
                    Disabled
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[10px] font-semibold bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                    Active
                  </span>
                )}
              </div>
              <div className="text-[11px] text-ink-500 dark:text-ink-400">{manageUser.email}</div>
              <div className="text-[11px] text-ink-500 dark:text-ink-400 pt-1">
                Joined {new Date(manageUser.createdAt).toLocaleDateString()} · {manageUser.noteCount} note
                {manageUser.noteCount === 1 ? '' : 's'} ·{' '}
                {manageUser.lastLoginAt
                  ? `last login ${new Date(manageUser.lastLoginAt).toLocaleDateString()}`
                  : 'never signed in'}{' '}
                · {manageUser.activeSessions ?? 0} active session
                {(manageUser.activeSessions ?? 0) === 1 ? '' : 's'}
              </div>
              {manageUser.status === 'disabled' && manageUser.disabledReason && (
                <div className="text-[11px] text-amber-800 dark:text-amber-300 pt-1">
                  Reason: {manageUser.disabledReason}
                </div>
              )}
            </div>

            <div>
              <div className="font-semibold mb-1">Service access</div>
              <p className="text-[11px] text-ink-500 dark:text-ink-400 mb-2">
                All accounts have every service enabled by default. Uncheck a service to revoke it for this
                user only; their notes and data remain untouched.
              </p>
              <div className="space-y-1.5">
                {SERVICE_CATALOG.map((svc) => {
                  const allowed = !manageServices.includes(svc.key);
                  return (
                    <label
                      key={svc.key}
                      className="flex items-start gap-2.5 p-2.5 r-control border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 cursor-pointer hover:bg-paper-50 dark:hover:bg-ink-900"
                    >
                      <input
                        type="checkbox"
                        checked={allowed}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? manageServices.filter((k) => k !== svc.key)
                            : Array.from(new Set([...manageServices, svc.key]));
                          setManageServices(next);
                        }}
                        aria-label={`Allow ${svc.label} for ${manageUser.email}`}
                        className="mt-0.5 accent-[#2F5D50]"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium text-ink-900 dark:text-paper-100">
                          {svc.label}
                          {!allowed && (
                            <span className="ml-1.5 r-tag px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300">
                              Revoked
                            </span>
                          )}
                        </span>
                        <span className="block text-[11px] leading-snug text-ink-500 dark:text-ink-400 mt-0.5">
                          {svc.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleRevokeSessions(manageUser)}
                disabled={(manageUser.activeSessions ?? 0) === 0 || busyUserAction !== null}
                className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign out all sessions</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSendReset(manageUser)}
                disabled={manageUser.status === 'disabled' || !emailDraft.configured || busyUserAction !== null}
                title={!emailDraft.configured ? 'SMTP email is not configured' : undefined}
                className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Send password reset</span>
              </button>
              {manageUser.status === 'disabled' ? (
                <button
                  type="button"
                  onClick={() => void handleSetDisabled(manageUser, false)}
                  disabled={busyUserAction !== null}
                  className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Enable account</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setManageUserId(null);
                    setDisableReason('');
                    setPendingDisableUser(manageUser);
                  }}
                  disabled={busyUserAction !== null}
                  className="h-8 px-3 r-control border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Disable account</span>
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>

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
