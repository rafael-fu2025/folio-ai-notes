'use client';

import Link from 'next/link';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertCircle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  AudioLines,
  Bold,
  BookMarked,
  Briefcase,
  Clock,
  BookOpen,
  Calendar,
  CalendarDays,
  CloudOff,
  Monitor,
  Printer,
  Table2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileDown,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  GitFork,
  GraduationCap,
  Heading2,
  ImageUp,
  LayoutGrid,
  Italic,
  Link2,
  ListTodo,
  Globe,
  History,
  Loader2,
  Lock,
  Mail,
  Maximize2,
  Menu,
  Mic,
  Minimize2,
  Moon,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Send,
  Settings,
  Share2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  SpellCheck,
  Square,
  Sun,
  Tag,
  Trash2,
  Undo2,
  Unlink2,
  Unlock,
  Upload,
  User,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { FOLIO_CLIENT_ID, flushPendingSaves, flushPendingSavesSync, useWorkspaceStore } from '@/store/useWorkspaceStore';
import {
  extractHeadings,
  extractTasks,
  extractWikiLinks,
  formatRelativeTime,
  getWordCount,
} from '@/lib/parsers/noteParser';
import { ActionProposal, AgentToolCall, AiChatMessage, AiCitation, EnhanceBlock, Note, NoteType, TranscriptSegment, type ApprovalPreview, type Notebook, type WorkspaceView } from '@/lib/types';
import {
  classifyFile,
  guessMimeType,
  type ChatAttachmentKind,
  type ChatAttachmentMeta,
} from '@/lib/chatAttachments';
import { KnowledgeGraph } from '@/components/workspace/KnowledgeGraph';
import { SettingsModal } from '@/components/workspace/SettingsModal';
import { EditorToolbar, FormatAction, QuickAiAction } from '@/components/workspace/EditorToolbar';
import {
  NoteEditor,
  type NoteEditorContextMenuPayload,
  type NoteEditorHandle,
} from '@/components/workspace/NoteEditor';
import { useLiveTranscription } from '@/lib/useLiveTranscription';
import { useChatDictation } from '@/lib/useChatDictation';
import { useLiveNoteBuilder } from '@/lib/useLiveNoteBuilder';
import { appendRawTranscriptContent } from '@/lib/ai/liveNote';
import {
  buildNoteMetaPatch,
  sanitizeSuggestedTags,
  sanitizeSuggestedTitle,
} from '@/lib/noteMeta';
import { getAvailableModelOptions, modelDisplayLabel, resolveModelSelection } from '@/lib/modelOptions';
import { planSyncReaction } from '@/lib/workspaceSync';
import {
  countNotesInNotebook,
  filterAndSortNotes,
  getMoveTargets,
  getViewDisplayTitle,
  isNoteInStructuralView,
  isNoteUnfiled,
  resolveViewAfterMove,
} from '@/lib/noteViews';
import { viewFromPathname } from '@/lib/workspaceRoutes';
import { serviceLabel, type ServiceKey } from '@/lib/services';
import { imageWidthLabel } from '@/lib/editor/imageAttrs';
import { hasNoteDrag, readNoteDragId, setNoteDragData } from '@/lib/noteDrag';
import { noteCardPreview } from '@/lib/noteContent';
import {
  aiThreadLabel,
  isThreadStreaming,
  scopeOptionsForThread,
} from '@/lib/aiThreads';
import { ChatThread } from '@/components/workspace/chat/ChatThread';
import { ChatComposer } from '@/components/workspace/chat/ChatComposer';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/DropdownMenu';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { TurnstileWidget } from '@/components/auth/TurnstileWidget';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ContextMenu, ContextMenuState, type ContextMenuItem } from '@/components/ui/ContextMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { CardSkeleton, WorkspaceSkeleton } from '@/components/workspace/WorkspaceSkeleton';
import { CalendarView } from '@/components/workspace/CalendarView';
import { DatabaseViews } from '@/components/workspace/DatabaseViews';
import { WhiteboardView } from '@/components/workspace/WhiteboardView';
import { StudyView } from '@/components/workspace/StudyView';
import { AccountModal, EmailShareModal, ImportExportModal, NewNotebookPrompt, WebClipModal } from '@/components/workspace/WorkspaceModals';
import { TranscriptCorrectionModal } from '@/components/workspace/TranscriptCorrectionModal';
import type { ImageSettingsFocus } from '@/components/workspace/ImageSettingsModal';
import type { SelectedImage } from '@/lib/editor/imageEditing';
import { OnboardingDemoStage } from '@/components/workspace/OnboardingDemoStage';
import { VersionHistoryModal } from '@/components/workspace/VersionHistoryModal';

function appendDictation(prev: string, text: string): string {
  const addition = text.trim();
  if (!addition) return prev;
  if (!prev.trim()) return addition;
  if (/\s$/.test(prev)) return prev + addition;
  return `${prev} ${addition}`;
}

/**
 * Replace the live-dictation tail in the input with the newest partial text.
 * Words already finalized stay put; only what the engine is still revising changes.
 */
function withDictationTail(base: string, tail: string): string {
  if (!tail) return base;
  if (!base) return tail;
  if (/\s$/.test(base)) return base + tail;
  return `${base} ${tail}`;
}

/** Stable empty list for threads that have not loaded yet (keeps selectors cheap). */
const EMPTY_AI_MESSAGES: AiChatMessage[] = [];

const ASSISTANT_WIDTH_KEY = 'folio:assistant-width';
const SELECTED_CHAT_MODEL_KEY = 'folio:selected-chat-model';
const ASSISTANT_MIN_WIDTH = 280;
const ASSISTANT_MAX_WIDTH = 720;
const ASSISTANT_DEFAULT_WIDTH = 304;

function clampAssistantWidth(width: number): number {
  if (!Number.isFinite(width)) return ASSISTANT_DEFAULT_WIDTH;
  return Math.min(ASSISTANT_MAX_WIDTH, Math.max(ASSISTANT_MIN_WIDTH, Math.round(width)));
}

function readStoredChatModel(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(SELECTED_CHAT_MODEL_KEY) || '';
  } catch {
    return '';
  }
}

function readStoredAssistantWidth(): number {
  if (typeof window === 'undefined') return ASSISTANT_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(ASSISTANT_WIDTH_KEY);
    if (!raw) return ASSISTANT_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return clampAssistantWidth(parsed);
  } catch {
    return ASSISTANT_DEFAULT_WIDTH;
  }
}

function settleToolCalls(toolCalls?: AgentToolCall[]): AgentToolCall[] | undefined {
  if (!toolCalls || toolCalls.length === 0) return toolCalls;
  return toolCalls.map((call) =>
    call.status === 'running'
      ? { ...call, status: call.error ? ('error' as const) : ('complete' as const) }
      : call
  );
}

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  oauth_cancelled: 'Sign-in was cancelled.',
  oauth_state_mismatch: 'Your sign-in session expired. Please try again.',
  oauth_invalid_callback: 'Incomplete sign-in response. Please try again.',
  email_not_verified:
    'Your provider account must have a verified email address to sign in to Folio.',
  registration_disabled: 'New account registration is currently disabled by an administrator.',
  account_disabled: 'This account has been disabled. Contact your workspace administrator.',
  provider_not_configured: 'This sign-in provider is not configured.',
  oauth_failed: 'Could not complete sign-in with that provider. Please try again.',
};

function GoogleIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg className="w-4 h-4 shrink-0 fill-current" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 1.27a11 11 0 0 0-3.48 21.46c.55.09.73-.28.73-.55v-1.84c-3.03.64-3.67-1.46-3.67-1.46-.55-1.29-1.28-1.65-1.28-1.65-.92-.65.1-.65.1-.65 1.1 0 1.73 1.1 1.73 1.1.92 1.65 2.57 1.2 3.21.92a2 2 0 0 1 .64-1.47c-2.47-.27-5.04-1.19-5.04-5.5 0-1.1.46-2.1 1.2-2.84a3.76 3.76 0 0 1 0-2.93s.91-.28 3.11 1.1c1.8-.49 3.7-.49 5.5 0 2.1-1.38 3.02-1.1 3.02-1.1a3.76 3.76 0 0 1 0 2.93c.83.74 1.2 1.74 1.2 2.94 0 4.21-2.57 5.13-5.04 5.4.45.37.82.92.82 2.02v3.03c0 .27.1.64.73.55A11 11 0 0 0 12 1.27" />
    </svg>
  );
}

interface AuthScreenProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onLogin: (
    email: string,
    password: string,
    totpCode?: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; mfaRequired?: boolean; error?: string }>;
  onRegister: (
    name: string,
    email: string,
    password: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onCompleteOAuthMfa: (totpCode: string) => Promise<{ ok: boolean; error?: string }>;
  onForgotPassword: (
    email: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onToast: (msg: string) => void;
}

function AuthScreen({
  darkMode,
  onToggleDarkMode,
  onLogin,
  onRegister,
  onCompleteOAuthMfa,
  onForgotPassword,
  onToast,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [oauthMfaPending, setOauthMfaPending] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [forgotSent, setForgotSent] = useState<string | null>(null);
  const [providers, setProviders] = useState<{
    google: boolean;
    github: boolean;
    turnstileSiteKey: string | null;
  }>({ google: false, github: false, turnstileSiteKey: null });
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/providers', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: { google?: boolean; github?: boolean; turnstileSiteKey?: string | null } | null
        ) => {
          if (cancelled || !data) return;
          setProviders({
            google: Boolean(data.google),
            github: Boolean(data.github),
            turnstileSiteKey:
              typeof data.turnstileSiteKey === 'string' && data.turnstileSiteKey
                ? data.turnstileSiteKey
                : null,
          });
        }
      )
      .catch(() => {});

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const authError = params.get('auth_error');
      const oauthMfa = params.get('oauth_mfa');
      if (authError) {
        setErr(OAUTH_ERROR_MESSAGES[authError] || OAUTH_ERROR_MESSAGES.oauth_failed);
      }
      if (oauthMfa === '1') {
        setOauthMfaPending(true);
        setErr(null);
      }
      if (authError || oauthMfa) {
        params.delete('auth_error');
        params.delete('oauth_mfa');
        const nextSearch = params.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
        try {
          window.history.replaceState(null, '', nextUrl);
        } catch {
          // ignore
        }
      }
    }

    return () => {
      cancelled = true;
    };
  }, []);

  const resetTurnstile = () => {
    setTurnstileToken('');
    setTurnstileResetKey((k) => k + 1);
  };

  const switchMode = (next: 'login' | 'register' | 'forgot') => {
    setMode(next);
    setErr(null);
    setForgotSent(null);
    setMfaRequired(false);
    setOauthMfaPending(false);
    setTotpCode('');
    resetTurnstile();
    if (next === 'forgot') setPassword('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      if (oauthMfaPending) {
        const res = await onCompleteOAuthMfa(totpCode.trim());
        if (res.ok) {
          onToast('Signed in.');
          setTotpCode('');
          setOauthMfaPending(false);
        } else {
          setErr(res.error || 'Verification failed.');
        }
        return;
      }
      const tokenArg = providers.turnstileSiteKey ? turnstileToken : undefined;
      if (mode === 'forgot') {
        const res = await onForgotPassword(email.trim(), tokenArg);
        if (res.ok) {
          setForgotSent(
            res.message ||
              'If an account exists for that email, a password reset link is on its way.'
          );
        } else {
          setErr(res.error || 'Could not send the reset email.');
          resetTurnstile();
        }
        return;
      }
      if (mode === 'register') {
        const res = await onRegister(name.trim(), email.trim(), password, tokenArg);
        if (res.ok) {
          onToast('Account created and signed in.');
          setPassword('');
        } else {
          setErr(res.error || 'Authentication failed.');
          resetTurnstile();
        }
        return;
      }
      const res = await onLogin(
        email.trim(),
        password,
        mfaRequired ? totpCode.trim() : undefined,
        tokenArg
      );
      if (res.ok) {
        onToast('Signed in.');
        setPassword('');
        setTotpCode('');
        setMfaRequired(false);
      } else if (res.mfaRequired) {
        setMfaRequired(true);
        setErr(null);
        resetTurnstile();
      } else {
        setErr(res.error || 'Authentication failed.');
        resetTurnstile();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative h-full w-full overflow-y-auto bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-100 grid grid-cols-1 lg:grid-cols-[3fr_2fr]">
      {/* Theme toggle */}
      <button
        type="button"
        onClick={onToggleDarkMode}
        aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
        title={darkMode ? 'Light mode' : 'Dark mode'}
        className="fixed top-5 right-5 z-20 h-9 w-9 r-control border border-paper-300 dark:border-ink-700 bg-white/85 dark:bg-ink-900/85 backdrop-blur-sm text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-center transition-colors shadow-sm"
      >
        {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
      </button>

      {/* Left 60%: Scripted cursor onboarding demo with zoom & pan */}
      <OnboardingDemoStage />

      {/* Right 40%: Full-height auth form */}
      <div className="min-h-full bg-white dark:bg-ink-900 p-6 sm:p-10 lg:p-12 xl:p-16 flex flex-col justify-center">
        <div className="w-full max-w-sm mx-auto space-y-6 animate-dialog-in">
            {/* Mobile brand header */}
            <div className="flex flex-col items-center text-center space-y-2 lg:hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo-light.png"
                alt="Folio logo"
                className="w-11 h-11 object-contain dark:hidden"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo-dark.png"
                alt=""
                aria-hidden="true"
                className="hidden dark:block w-11 h-11 object-contain"
              />
              <span className="text-base font-semibold tracking-tight">Folio</span>
            </div>

            <div className="space-y-1 text-center lg:text-left">
              <h1 className="text-xl font-semibold tracking-tight text-ink-950 dark:text-paper-50">
                {mode === 'login'
                  ? 'Welcome back'
                  : mode === 'register'
                  ? 'Create your account'
                  : 'Reset your password'}
              </h1>
              <p className="text-xs text-ink-600 dark:text-ink-400">
                {mode === 'login'
                  ? 'Sign in to continue to your workspace.'
                  : mode === 'register'
                  ? 'Set up your personal note workspace in seconds.'
                  : 'Enter your account email and we will send you a reset link.'}
              </p>
            </div>

            {mode !== 'forgot' ? (
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="grid grid-cols-2 bg-paper-100 dark:bg-ink-800/80 p-1 r-control text-xs border border-paper-200/70 dark:border-ink-800"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => switchMode('login')}
                  className={`py-1.5 r-tag transition-all ${
                    mode === 'login'
                      ? 'bg-white dark:bg-ink-900 font-medium text-ink-950 dark:text-paper-50 shadow-sm'
                      : 'text-ink-600 dark:text-ink-400 hover:text-ink-800 dark:hover:text-paper-200'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'register'}
                  onClick={() => switchMode('register')}
                  className={`py-1.5 r-tag transition-all ${
                    mode === 'register'
                      ? 'bg-white dark:bg-ink-900 font-medium text-ink-950 dark:text-paper-50 shadow-sm'
                      : 'text-ink-600 dark:text-ink-400 hover:text-ink-800 dark:hover:text-paper-200'
                  }`}
                >
                  Create Account
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100"
              >
                <ChevronLeft className="w-3 h-3" aria-hidden="true" />
                <span>Back to sign in</span>
              </button>
            )}

            {oauthMfaPending ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="folio-oauth-totp" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
                    Two-Factor Verification
                  </label>
                  <input
                    id="folio-oauth-totp"
                    type="text"
                    required
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="6-digit code or recovery code"
                    className="w-full h-10 px-3 r-control text-xs font-mono tracking-wider text-ink-900 dark:text-paper-50 placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-accent-600/60 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                  />
                  <p className="text-[11px] text-ink-500 dark:text-ink-400">
                    Enter the 6-digit code from your authenticator app to finish signing in.
                  </p>
                </div>

                {err && (
                  <div
                    role="alert"
                    className="p-2.5 r-control text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-start gap-2"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{err}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  aria-busy={busy}
                  className="relative overflow-hidden w-full h-10 px-4 r-control text-xs font-medium text-white inline-flex items-center justify-center gap-2 border border-white/25 dark:border-emerald-300/20 bg-gradient-to-b from-[#3a7363] via-accent-600 to-accent-700 hover:from-[#407e6d] hover:via-[#2a5448] hover:to-[#1e3f35] shadow-[0_8px_20px_-6px_rgba(47,93,80,0.55),0_1px_0_rgba(255,255,255,0.38)_inset,0_-1px_0_rgba(0,0,0,0.22)_inset] active:scale-[0.99] disabled:opacity-60 transition-all"
                >
                  {busy && <Loader2 className="relative z-10 w-3.5 h-3.5 animate-spin" />}
                  <span className="relative z-10">Verify &amp; Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="w-full text-center text-[11px] font-medium text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100"
                >
                  Back to sign in
                </button>
              </form>
            ) : mode === 'forgot' && forgotSent ? (
              <div className="space-y-4">
                <div
                  role="status"
                  className="p-2.5 r-control text-xs text-accent-700 dark:text-emerald-300 bg-accent-50 dark:bg-accent-900/40 border border-accent-600/25 flex items-start gap-2"
                >
                  <CheckSquare className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{forgotSent}</span>
                </div>
                <p className="text-[11px] text-ink-500 dark:text-ink-400">
                  Check your inbox (and spam folder). The link expires in 30 minutes and can be used once.
                </p>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="w-full h-10 px-4 r-control text-xs font-medium text-white inline-flex items-center justify-center gap-2 border border-white/25 dark:border-emerald-300/20 bg-gradient-to-b from-[#3a7363] via-accent-600 to-accent-700 hover:from-[#407e6d] hover:via-[#2a5448] hover:to-[#1e3f35] shadow-[0_8px_20px_-6px_rgba(47,93,80,0.55),0_1px_0_rgba(255,255,255,0.38)_inset,0_-1px_0_rgba(0,0,0,0.22)_inset] transition-all"
                >
                  <span>Back to sign in</span>
                </button>
              </div>
            ) : (
            <div className="space-y-4">
              {mode !== 'forgot' && (providers.google || providers.github) && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 gap-2">
                    {providers.google && (
                      <button
                        type="button"
                        onClick={() => window.location.assign('/api/auth/oauth/google')}
                        className="w-full h-10 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-950 hover:bg-paper-50 dark:hover:bg-ink-800 text-xs font-medium text-ink-800 dark:text-paper-100 inline-flex items-center justify-center gap-2.5 transition-colors"
                      >
                        <GoogleIcon />
                        <span>Continue with Google</span>
                      </button>
                    )}
                    {providers.github && (
                      <button
                        type="button"
                        onClick={() => window.location.assign('/api/auth/oauth/github')}
                        className="w-full h-10 px-3 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-950 hover:bg-paper-50 dark:hover:bg-ink-800 text-xs font-medium text-ink-800 dark:text-paper-100 inline-flex items-center justify-center gap-2.5 transition-colors"
                      >
                        <GitHubIcon />
                        <span>Continue with GitHub</span>
                      </button>
                    )}
                  </div>
                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-paper-200 dark:border-ink-800" />
                    <span className="px-2.5 text-[10px] uppercase tracking-wider text-ink-400">
                      or continue with email
                    </span>
                    <div className="flex-grow border-t border-paper-200 dark:border-ink-800" />
                  </div>
                </div>
              )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'register' && (
                <div className="space-y-1.5">
                  <label htmlFor="folio-auth-name" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
                    Name
                  </label>
                  <div className="relative">
                    <input
                      id="folio-auth-name"
                      type="text"
                      required
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your name"
                      className="w-full h-10 px-3 r-control text-xs text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="folio-auth-email" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
                  Email
                </label>
                <div className="relative">
                  <input
                    id="folio-auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full h-10 px-3 r-control text-xs text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                  />
                </div>
              </div>

              {mode !== 'forgot' && (
                <div className="space-y-1.5">
                  <label htmlFor="folio-auth-password" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="folio-auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 6 characters"
                      className="w-full h-10 pl-3 pr-9 r-control text-xs text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-ink-500 hover:text-ink-800 dark:text-ink-400 dark:hover:text-paper-200 transition-colors"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {mode === 'login' && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-[11px] font-medium text-accent-600 dark:text-emerald-300 hover:underline"
                      >
                        Forgot password?
                      </button>
                    </div>
                  )}
                </div>
              )}

              {mode === 'login' && mfaRequired && (
                <div className="space-y-1.5">
                  <label htmlFor="folio-auth-totp" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
                    Two-Factor Code
                  </label>
                  <input
                    id="folio-auth-totp"
                    type="text"
                    required
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="6-digit code or recovery code"
                    className="w-full h-10 px-3 r-control text-xs font-mono tracking-wider text-ink-900 dark:text-paper-50 placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-500 dark:placeholder:text-ink-400 bg-paper-50/70 dark:bg-ink-950 border border-accent-600/60 focus:outline-none focus:border-accent-600 focus:ring-2 focus:ring-accent-600/15 transition-shadow"
                  />
                  <p className="text-[11px] text-ink-500 dark:text-ink-400">
                    Enter the 6-digit code from your authenticator app, or one of your saved recovery codes.
                  </p>
                </div>
              )}

              {mode === 'forgot' && (
                <p className="text-[11px] text-ink-500 dark:text-ink-400">
                  We will email a reset link to this address if an account exists for it.
                </p>
              )}

              {providers.turnstileSiteKey && (
                <TurnstileWidget
                  siteKey={providers.turnstileSiteKey}
                  darkMode={darkMode}
                  resetKey={turnstileResetKey}
                  onToken={setTurnstileToken}
                  onExpire={() => setTurnstileToken('')}
                />
              )}

              {err && (
                <div
                  role="alert"
                  className="p-2.5 r-control text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-start gap-2"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{err}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                aria-busy={busy}
                className="relative overflow-hidden w-full h-10 px-4 r-control text-xs font-medium text-white inline-flex items-center justify-center gap-2 border border-white/25 dark:border-emerald-300/20 bg-gradient-to-b from-[#3a7363] via-accent-600 to-accent-700 hover:from-[#407e6d] hover:via-[#2a5448] hover:to-[#1e3f35] shadow-[0_8px_20px_-6px_rgba(47,93,80,0.55),0_1px_0_rgba(255,255,255,0.38)_inset,0_-1px_0_rgba(0,0,0,0.22)_inset] active:scale-[0.99] disabled:opacity-60 transition-all"
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/25 via-white/5 to-transparent"
                />
                {busy && <Loader2 className="relative z-10 w-3.5 h-3.5 animate-spin" />}
                <span className="relative z-10">
                  {mode === 'register'
                    ? 'Create Account'
                    : mode === 'forgot'
                    ? 'Send reset link'
                    : mfaRequired
                    ? 'Verify & Sign In'
                    : 'Sign In'}
                </span>
              </button>
            </form>
            </div>
            )}
          </div>
        </div>
    </div>
  );
}

export function FolioWorkspace() {
  // Subscribe to the workspace shell state, but omit the high-frequency chat
  // messages (aiThreadsById). Those are consumed by ChatThread directly, so
  // streaming tokens no longer re-render this entire component.
  const store = useWorkspaceStore(
    useShallow((s) => {
      const { aiThreadsById: _aiThreadsById, ...rest } = s;
      return rest;
    })
  );
  // The composer is "loading" while the *active* thread is streaming. This is
  // per thread, so switching notebooks leaves a background answer running.
  const aiLoading = useWorkspaceStore((s) => {
    const id = s.aiActiveThreadId;
    return id ? isThreadStreaming(s.aiThreadsById[id]?.messages ?? EMPTY_AI_MESSAGES) : false;
  });
  // Resolve which chat the assistant shows (the open notebook's, or the one
  // pinned from its header) whenever the view, notebooks or thread list change.
  useEffect(() => {
    void useWorkspaceStore.getState().ensureAiThread();
  }, [store.view, store.notebooks, store.aiThreads, store.dbConnected, store.aiPinnedThreadId]);

  // Restore the workspace screen from the URL slug on load, and follow
  // browser back/forward navigation between screens.
  useEffect(() => {
    const applyLocationView = () => {
      const next = viewFromPathname(window.location.pathname);
      const current = useWorkspaceStore.getState();
      if (current.view !== next) current.setView(next, { syncUrl: false });
    };
    applyLocationView();
    window.addEventListener('popstate', applyLocationView);
    return () => window.removeEventListener('popstate', applyLocationView);
  }, []);
  // The chat currently showing, and chats still answering in the background.
  const activeAiThread = useWorkspaceStore((s) =>
    s.aiActiveThreadId ? s.aiThreads.find((t) => t.id === s.aiActiveThreadId) ?? null : null
  );
  const backgroundAiThreads = useWorkspaceStore(
    useShallow((s) =>
      s.aiThreads.filter(
        (t) =>
          t.id !== s.aiActiveThreadId &&
          isThreadStreaming(s.aiThreadsById[t.id]?.messages ?? EMPTY_AI_MESSAGES)
      )
    )
  );
  const editorRef = useRef<NoteEditorHandle | null>(null);

  const [aiTab, setAiTab] = useState<'ask' | 'brief' | 'actions' | 'outline'>('ask');
  const [aiInput, setAiInput] = useState('');
  // Text committed before the current dictation tail, so live updates can
  // rewrite the tail in place inside the input field.
  const dictationBaseRef = useRef('');
  // Agent mode (tools enabled) vs Quick (direct answer).
  const [aiAgentic, setAiAgentic] = useState(true);
  // Model chosen by the user from the provider's configured model list.
  const [selectedChatModel, setSelectedChatModel] = useState<string>(() =>
    readStoredChatModel()
  );
  const chatModelOptions = useMemo(
    () => getAvailableModelOptions(store.aiConfig),
    [store.aiConfig]
  );
  const activeChatModel = useMemo(
    () => resolveModelSelection(store.aiConfig, selectedChatModel),
    [store.aiConfig, selectedChatModel]
  );
  const activeChatModelId = activeChatModel?.id || store.aiConfig.model || '';
  const activeChatModelName = activeChatModel?.displayName || '';
  const activeChatModelLogo = activeChatModel?.logo || '';

  useEffect(() => {
    if (!activeChatModel?.id) return;
    if (selectedChatModel === activeChatModel.id) return;
    setSelectedChatModel(activeChatModel.id);
    try {
      window.localStorage.setItem(SELECTED_CHAT_MODEL_KEY, activeChatModel.id);
    } catch {
      // ignore storage errors
    }
  }, [activeChatModel, selectedChatModel]);

  const handleChatModelSelect = (modelId: string) => {
    const match = chatModelOptions.find((opt) => opt.id === modelId);
    if (!match) return;
    setSelectedChatModel(match.id);
    try {
      window.localStorage.setItem(SELECTED_CHAT_MODEL_KEY, match.id);
    } catch {
      // ignore storage errors
    }
  };
  const [aiBusyAction, setAiBusyAction] = useState<QuickAiAction | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefLayout, setBriefLayout] = useState<'hybrid' | 'checkin' | 'lecture' | 'interview' | 'executive'>('hybrid');
  const [briefBullets, setBriefBullets] = useState<string[]>([]);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [transcriptSearch, setTranscriptSearch] = useState('');
  const [recipeLoadingId, setRecipeLoadingId] = useState<string | null>(null);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [transcriptUploading, setTranscriptUploading] = useState(false);
  const [creatingNote, setCreatingNote] = useState(false);
  const [savingNotebook, setSavingNotebook] = useState(false);
  const [notePage, setNotePage] = useState(1);
  const NOTES_PER_PAGE = 12;

  const [recipeOutput, setRecipeOutput] = useState<{ title: string; text: string } | null>(null);
  const [focusedCalendarEventId, setFocusedCalendarEventId] = useState<string | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptCorrectOpen, setTranscriptCorrectOpen] = useState(false);
  const [rawTranscriptInNote, setRawTranscriptInNote] = useState(true);
  const [liveNotesEnabled, setLiveNotesEnabled] = useState(false);
  const rawTranscriptInNoteRef = useRef(rawTranscriptInNote);
  rawTranscriptInNoteRef.current = rawTranscriptInNote;
  const liveNotesEnabledRef = useRef(liveNotesEnabled);
  liveNotesEnabledRef.current = liveNotesEnabled;
  const rawTranscriptUndoNoteRef = useRef<string | null>(null);
  const [manualSpeaker, setManualSpeaker] = useState('');
  const [manualTime, setManualTime] = useState('00:00');
  const [manualLine, setManualLine] = useState('');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'recipes' | 'mcp' | 'privacy'>('recipes');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [chatAttachments, setChatAttachments] = useState<ChatAttachmentMeta[]>([]);
  const [uploadingChatAttachments, setUploadingChatAttachments] = useState(false);
  const [clipModalOpen, setClipModalOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  /** Note whose public share link is being emailed via the Email Share Link modal. */
  const [emailShareNoteId, setEmailShareNoteId] = useState<string | null>(null);
  /** Study source note, chosen from the workspace header while in Study Mode. */
  const [studyNoteId, setStudyNoteId] = useState('');
  const [liveSpeaker, setLiveSpeaker] = useState('You');
  const [editingSpeakerId, setEditingSpeakerId] = useState<string | null>(null);
  const [editingSpeakerVal, setEditingSpeakerVal] = useState('');
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const replaceImageInputRef = useRef<HTMLInputElement | null>(null);
  /** Position of the image node waiting for a replacement file upload. */
  const replaceImagePosRef = useRef<number | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  /** Abort controller per chat thread, so each streaming answer can be stopped on its own. */
  const chatAbortRefs = useRef<Map<string, AbortController>>(new Map());
  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
  const transcriptStickToBottomRef = useRef(true);
  const createFlashcardRef = useRef<() => void>(() => {});

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [assistantOpen, setAssistantOpen] = useState(true);
  const focusRestoreRef = useRef<{ sidebar: boolean; assistant: boolean } | null>(null);
  const [assistantWidth, setAssistantWidth] = useState<number>(ASSISTANT_DEFAULT_WIDTH);
  const [assistantResizing, setAssistantResizing] = useState(false);
  const assistantWidthRef = useRef(ASSISTANT_DEFAULT_WIDTH);
  const assistantResizeCleanupRef = useRef<(() => void) | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [leftDrawer, setLeftDrawer] = useState(false);
  const [aiDrawer, setAiDrawer] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  /** Below the Tailwind `md` breakpoint: single-column mobile layout. */
  const isMobile = useMediaQuery('(max-width: 767px)');
  /** Mobile note header: tags are collapsed to a few chips until tapped. */
  const [mobileTagsExpanded, setMobileTagsExpanded] = useState(false);
  const mobileTitleRef = useRef<HTMLTextAreaElement | null>(null);

  const [newTag, setNewTag] = useState('');
  const [newNotebookName, setNewNotebookName] = useState('');
  const [addingNotebook, setAddingNotebook] = useState(false);
  /** When set, creating a notebook via the header "New Notebook" footer also moves this note into it. */
  const [notebookMoveTargetId, setNotebookMoveTargetId] = useState<string | null>(null);
  /**
   * Asked after a notebook is created while a note was open (and no explicit
   * move was requested): move that note in, or start a new note there?
   */
  const [notebookPrompt, setNotebookPrompt] = useState<{
    notebook: Notebook;
    noteId: string;
    noteTitle: string;
  } | null>(null);
  const [notebookPromptBusy, setNotebookPromptBusy] = useState(false);
  /** Note row being dragged onto a sidebar notebook, and the notebook under it. */
  const [draggingNoteId, setDraggingNoteId] = useState<string | null>(null);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);
  /** Clicks fired right after a drag end are swallowed so the note is not opened. */
  const suppressClickUntilRef = useRef(0);
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameTagDraft, setRenameTagDraft] = useState('');
  const renameTagInputRef = useRef<HTMLInputElement | null>(null);
  /** Set when a tag rename is cancelled with Escape, so the trailing blur does not commit it. */
  const renameTagCancelledRef = useRef(false);
  const [renamingNotebookId, setRenamingNotebookId] = useState<string | null>(null);
  const [renameNotebookDraft, setRenameNotebookDraft] = useState('');
  const newNotebookInputRef = useRef<HTMLInputElement | null>(null);
  const renameNotebookInputRef = useRef<HTMLInputElement | null>(null);
  const [taskFilter, setTaskFilter] = useState<'open' | 'completed' | 'all'>('open');
  const [taskOwner, setTaskOwner] = useState('all');
  const [toast, setToast] = useState<{ msg: string; onUndo?: () => void } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);

  // Per-note Undo / Redo history stacks
  const undoMapRef = useRef<Map<string, Array<{ title: string; content: string }>>>(new Map());
  const redoMapRef = useRef<Map<string, Array<{ title: string; content: string }>>>(new Map());
  const lastEditAtRef = useRef<Map<string, number>>(new Map());
  const [, setHistoryTick] = useState(0);

  const showToast = (msg: string, onUndo?: () => void) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ msg, onUndo });
    toastTimerRef.current = setTimeout(() => setToast(null), onUndo ? 6000 : 2800);
  };

  // Per-user service access (admins can revoke a service for an account).
  const userServices = store.user?.disabledServices ?? [];
  const serviceRevoked = (key: ServiceKey) => userServices.includes(key);
  const serviceBlockedMessage = (key: ServiceKey) =>
    `${serviceLabel(key)} has been disabled for your account. Contact your workspace administrator.`;
  const aiRevoked = serviceRevoked('ai');
  const studyRevoked = serviceRevoked('study');
  const transcriptionRevoked = serviceRevoked('transcription');
  const sharingRevoked = serviceRevoked('sharing');
  const importsRevoked = serviceRevoked('imports');
  const webSearchRevoked = serviceRevoked('web_search');
  const transcriptionUploadRevoked = transcriptionRevoked || aiRevoked;

  const pushUndoCheckpoint = (noteId: string, title: string, content: string) => {
    const stack = undoMapRef.current.get(noteId) ?? [];
    const last = stack[stack.length - 1];
    if (last && last.title === title && last.content === content) return;
    undoMapRef.current.set(noteId, [...stack.slice(-49), { title, content }]);
    redoMapRef.current.set(noteId, []);
    setHistoryTick((t) => t + 1);
  };

  const handleTypingEdit = (noteId: string, prevTitle: string, prevContent: string, patch: { title?: string; content?: string }) => {
    const now = Date.now();
    const lastAt = lastEditAtRef.current.get(noteId) ?? 0;
    if (now - lastAt > 900) {
      pushUndoCheckpoint(noteId, prevTitle, prevContent);
    }
    lastEditAtRef.current.set(noteId, now);
    store.updateNote(noteId, patch);
  };

  // Titles previously suggested by AI for each note, so a later AI title can
  // refine its own suggestion but never overwrite a title the user typed.
  const aiSuggestedTitlesRef = useRef<Map<string, string>>(new Map());

  const fetchNoteMetaSuggestion = async (
    noteId: string,
    content?: string
  ): Promise<{ title: string; tags: string[] } | null> => {
    try {
      const res = await fetch('/api/ai/note-meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId,
          ...(content !== undefined ? { content } : {}),
          ...(activeChatModelId ? { model: activeChatModelId } : {}),
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as {
        title?: unknown;
        tags?: unknown;
      } | null;
      if (!data) return null;
      return {
        title: sanitizeSuggestedTitle(data.title),
        tags: sanitizeSuggestedTags(data.tags),
      };
    } catch {
      return null;
    }
  };

  const buildNoteMetaPatchFor = (
    note: { id: string; title: string; tags: string[] },
    suggestion: { title?: string; tags?: string[] } | null
  ): { title?: string; tags?: string[] } => {
    if (!suggestion) return {};
    const patch = buildNoteMetaPatch(
      { title: note.title, tags: note.tags },
      suggestion,
      { previousAiTitle: aiSuggestedTitlesRef.current.get(note.id) ?? null }
    );
    if (patch.title) aiSuggestedTitlesRef.current.set(note.id, patch.title);
    return patch;
  };

  const applyLiveNoteMeta = async (noteId: string) => {
    const note = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
    if (!note || note.isPrivate) return;
    if (!note.content.trim() && note.transcript.length === 0) return;
    const suggestion = await fetchNoteMetaSuggestion(noteId, note.content);
    if (!suggestion) return;
    const latest = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
    if (!latest) return;
    const patch = buildNoteMetaPatchFor(latest, suggestion);
    if (Object.keys(patch).length === 0) return;
    store.updateNote(noteId, patch, false);
  };

  const transcription = useLiveTranscription({
    noteId: store.activeNoteId,
    speakerLabel: liveSpeaker,
    geminiConfigured: (store.transcription?.geminiConfigured ?? false) && !transcriptionRevoked,
    geminiModel: store.transcription?.geminiModel ?? 'gemini-transcribe-live-1',
    geminiVocabulary: store.transcription?.vocabulary ?? '',
    isPrivate: Boolean(store.notes.find((n) => n.id === store.activeNoteId)?.isPrivate),
    onSegmentsSaved: (noteId, segments) => {
      transcriptStickToBottomRef.current = true;
      store.addTranscriptSegments(noteId, segments);
      setTranscriptOpen(true);
      if (rawTranscriptInNoteRef.current && !liveNotesEnabledRef.current) {
        const latest = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
        if (latest && !latest.isPrivate) {
          const nextContent = appendRawTranscriptContent(latest.content, segments);
          if (nextContent !== latest.content) {
            if (rawTranscriptUndoNoteRef.current !== noteId) {
              rawTranscriptUndoNoteRef.current = noteId;
              pushUndoCheckpoint(latest.id, latest.title, latest.content);
            }
            store.updateNote(noteId, { content: nextContent }, false);
            if (useWorkspaceStore.getState().activeNoteId === noteId) {
              requestAnimationFrame(() => {
                editorRef.current?.scrollToBottom();
              });
            }
          }
        }
      }
    },
    onToast: showToast,
  });

  useEffect(() => {
    if (!transcription.isRecording) {
      rawTranscriptUndoNoteRef.current = null;
    }
  }, [transcription.isRecording]);

  // While live transcription runs, have AI append new notes into the note
  // editor as each transcript segment is finalized (streamed live typing).
  const { writing: liveNoteWriting } = useLiveNoteBuilder({
    isRecording: transcription.isRecording,
    recordingNoteId: transcription.recordingNoteId,
    enabled: liveNotesEnabled && aiBusyAction === null && !aiLoading,
    model: activeChatModelId || undefined,
    onToast: showToast,
    onBeforeFirstWrite: async (noteId) => {
      const note = useWorkspaceStore.getState().notes.find((n) => n.id === noteId);
      if (!note) return;
      pushUndoCheckpoint(note.id, note.title, note.content);
      await store.saveSnapshot(note.id, 'Before live AI notes');
    },
    onContentUpdate: (noteId) => {
      if (useWorkspaceStore.getState().activeNoteId !== noteId) return;
      requestAnimationFrame(() => {
        editorRef.current?.scrollToBottom();
      });
    },
    onFirstBuildComplete: (noteId) => {
      void applyLiveNoteMeta(noteId);
    },
    onSessionEnd: (noteId) => {
      void applyLiveNoteMeta(noteId);
    },
  });

  const dictation = useChatDictation({
    geminiConfigured: (store.transcription?.geminiConfigured ?? false) && !transcriptionRevoked,
    geminiModel: store.transcription?.geminiModel,
    geminiVocabulary: store.transcription?.vocabulary,
    getCommittedText: () => dictationBaseRef.current,
    onInterim: (text) => {
      // Type dictated words directly into the input field: keep the already
      // committed text as the base and replace only the live tail.
      const base = dictationBaseRef.current;
      setAiInput(withDictationTail(base, text));
    },
    onFinal: (text) => {
      const nextBase = appendDictation(dictationBaseRef.current, text);
      dictationBaseRef.current = nextBase;
      setAiInput(nextBase);
    },
    onToast: showToast,
  });

  useEffect(() => {
    if (!dictation.recording) {
      dictationBaseRef.current = aiInput;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dictation.recording]);

  // Restore the saved width of the AI Assistant panel and clamp it to the
  // current viewport so a wide saved value never squeezes the editor away.
  useEffect(() => {
    const stored = readStoredAssistantWidth();
    const clamped = clampAssistantWidth(Math.min(stored, window.innerWidth - 360));
    assistantWidthRef.current = clamped;
    setAssistantWidth(clamped);
    return () => {
      assistantResizeCleanupRef.current?.();
      assistantResizeCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      const maxForViewport = Math.max(
        ASSISTANT_MIN_WIDTH,
        Math.min(ASSISTANT_MAX_WIDTH, window.innerWidth - 360)
      );
      const next = Math.min(assistantWidthRef.current, maxForViewport);
      if (next !== assistantWidthRef.current) {
        assistantWidthRef.current = next;
        setAssistantWidth(next);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const persistAssistantWidth = (width: number) => {
    try {
      window.localStorage.setItem(ASSISTANT_WIDTH_KEY, String(width));
    } catch {
      // ignore storage errors
    }
  };

  const applyAssistantWidth = (rawWidth: number) => {
    const maxForViewport = Math.max(
      ASSISTANT_MIN_WIDTH,
      Math.min(ASSISTANT_MAX_WIDTH, window.innerWidth - 360)
    );
    const next = clampAssistantWidth(Math.min(rawWidth, maxForViewport));
    if (next === assistantWidthRef.current) return;
    assistantWidthRef.current = next;
    setAssistantWidth(next);
  };

  const startAssistantResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = assistantWidthRef.current;
    setAssistantResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      // Dragging left widens the assistant panel.
      applyAssistantWidth(startWidth + (startX - ev.clientX));
    };
    const finish = (ev?: PointerEvent) => {
      if (ev) applyAssistantWidth(startWidth + (startX - ev.clientX));
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      assistantResizeCleanupRef.current = null;
      setAssistantResizing(false);
      persistAssistantWidth(assistantWidthRef.current);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    assistantResizeCleanupRef.current = () =>
      finish();
  };

  const onAssistantResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    e.preventDefault();
    if (e.key === 'Home') {
      applyAssistantWidth(ASSISTANT_MIN_WIDTH);
    } else if (e.key === 'End') {
      applyAssistantWidth(ASSISTANT_MAX_WIDTH);
    } else {
      const step = e.shiftKey ? 64 : 24;
      applyAssistantWidth(assistantWidthRef.current + (e.key === 'ArrowLeft' ? step : -step));
    }
    persistAssistantWidth(assistantWidthRef.current);
  };

  useEffect(() => {
    const onOnline = async () => {
      store.setOfflineStatus(false);
      const flushed = await store.syncOfflineQueue();
      if (flushed > 0) {
        showToast(`Back online — synced ${flushed} queued edit${flushed === 1 ? '' : 's'}.`);
      }
    };
    const onOffline = () => {
      store.setOfflineStatus(true);
      showToast('You are offline. Edits will queue locally and sync automatically.');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void store.hydrate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Flush debounced note saves before the tab closes or is hidden
  useEffect(() => {
    const flushNow = () => flushPendingSavesSync();
    const onVisibilityHidden = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    window.addEventListener('beforeunload', flushNow);
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', onVisibilityHidden);
    return () => {
      window.removeEventListener('beforeunload', flushNow);
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', onVisibilityHidden);
    };
  }, []);

  // Live multi-device sync:
  // - On self-hosted Node (store.realtimeEnabled === true), open an SSE stream
  //   for instant push updates across devices.
  // - On serverless hosts (Vercel), skip SSE entirely (in-memory pub/sub isn't
  //   shared across instances anyway) and sync via conditional 304 ETag checks
  //   on tab visibility / reconnect so zero bandwidth is wasted when idle.
  useEffect(() => {
    if (!store.dbConnected || store.authRequired || typeof window === 'undefined') {
      return;
    }
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let lastVisibilitySyncAt = Date.now();
    const MIN_VISIBILITY_SYNC_MS = 30_000;
    const noteFetchTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const resourceTimers = new Map<string, ReturnType<typeof setTimeout>>();

    const scheduleSync = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        lastVisibilitySyncAt = Date.now();
        void useWorkspaceStore.getState().syncFromServer();
      }, 150);
    };

    const scheduleResourceRefresh = (
      resource: 'calendar' | 'notebook' | 'recipe' | 'proposal'
    ) => {
      const existing = resourceTimers.get(resource);
      if (existing) clearTimeout(existing);
      resourceTimers.set(
        resource,
        setTimeout(() => {
          resourceTimers.delete(resource);
          const state = useWorkspaceStore.getState();
          if (resource === 'calendar') void state.refreshCalendarEvents();
          else if (resource === 'notebook') void state.refreshNotebooks();
          else if (resource === 'recipe') void state.refreshRecipes();
          else if (resource === 'proposal') void state.refreshProposals();
        }, 100)
      );
    };

    const fetchNote = async (noteId: string) => {
      try {
        const res = await fetch(`/api/notes/${noteId}`, { cache: 'no-store' });
        const state = useWorkspaceStore.getState();
        if (res.status === 404) {
          state.removeNoteFromServer(noteId);
          return;
        }
        if (!res.ok) {
          scheduleSync();
          return;
        }
        const note = (await res.json()) as Note;
        if (note && typeof note === 'object' && note.id) {
          state.upsertNoteFromServer(note);
        }
      } catch {
        // Transient network error; next event/visibility resync will catch up.
      }
    };

    const scheduleNoteFetch = (noteId: string) => {
      const existing = noteFetchTimers.get(noteId);
      if (existing) clearTimeout(existing);
      noteFetchTimers.set(
        noteId,
        setTimeout(() => {
          noteFetchTimers.delete(noteId);
          void fetchNote(noteId);
        }, 100)
      );
    };

    let es: EventSource | null = null;
    if (store.realtimeEnabled && typeof EventSource !== 'undefined') {
      es = new EventSource('/api/workspace/events');
      let sseNeedsResync = false;
      const resyncAfterReconnect = () => {
        if (!sseNeedsResync) return;
        sseNeedsResync = false;
        scheduleSync();
      };
      es.addEventListener('connected', () => {
        // Only resync after a real disconnect/reconnect, not on initial connect
        // immediately following hydrate().
        resyncAfterReconnect();
      });
      es.onopen = () => {
        resyncAfterReconnect();
      };
      es.onerror = () => {
        sseNeedsResync = true;
      };
      es.addEventListener('sync', (ev) => {
        let payload: { resource?: string; id?: string; clientId?: string | null } = {};
        try {
          payload = JSON.parse((ev as MessageEvent).data) as typeof payload;
        } catch {
          scheduleSync();
          return;
        }
        const reaction = planSyncReaction(payload, FOLIO_CLIENT_ID);
        if (reaction.kind === 'ignore') return;
        if (reaction.kind === 'note') {
          scheduleNoteFetch(reaction.noteId);
        } else if (reaction.kind === 'resource') {
          scheduleResourceRefresh(reaction.resource);
        } else {
          scheduleSync();
        }
      });
    }

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastVisibilitySyncAt >= MIN_VISIBILITY_SYNC_MS
      ) {
        scheduleSync();
      }
    };
    const onOnline = () => {
      scheduleSync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      for (const timer of Array.from(noteFetchTimers.values())) clearTimeout(timer);
      noteFetchTimers.clear();
      for (const timer of Array.from(resourceTimers.values())) clearTimeout(timer);
      resourceTimers.clear();
      es?.close();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.dbConnected, store.authRequired, store.realtimeEnabled, store.user?.id]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', store.darkMode);
  }, [store.darkMode]);

  useEffect(() => {
    setBriefBullets([]);
    setBriefError(null);
    setRecipeOutput(null);
    setMobileListOpen(false);
    setMobileTagsExpanded(false);
  }, [store.activeNoteId]);

  // Remove ?auth=required once the user is authenticated
  useEffect(() => {
    if (store.authRequired || typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('auth') === 'required') {
        url.searchParams.delete('auth');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // ignore history errors
    }
  }, [store.authRequired]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        createFlashcardRef.current();
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setSettingsOpen(false);
        setHistoryOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openSettings = (tab: 'recipes' | 'mcp' | 'privacy' = 'recipes') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const activeNotes = useMemo(() => store.notes.filter((n) => !n.archived), [store.notes]);
  const tasksByNote = useMemo(() => {
    const map = new Map<string, ReturnType<typeof extractTasks>>();
    activeNotes.forEach((n) => map.set(n.id, extractTasks(n.content)));
    return map;
  }, [activeNotes]);

  // Only show a note in the editor when it belongs to the current view. A note
  // from another notebook never appears here, preventing the "note moved" illusion.
  const activeNote = useMemo(() => {
    const found = store.notes.find((n) => n.id === store.activeNoteId) ?? null;
    if (!found) return null;
    if (!isNoteInStructuralView(found, store.view, { notebooks: store.notebooks, tasksByNote })) {
      return null;
    }
    return found;
  }, [store.notes, store.activeNoteId, store.view, store.notebooks, tasksByNote]);

  // Grow the mobile title textarea to fit its wrapped text (desktop keeps a single-line input).
  useLayoutEffect(() => {
    const el = mobileTitleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [activeNote?.title, isMobile, store.activeNoteId]);
  const enhanceDraftReplaces = Boolean(
    store.enhanceDraft?.some((b) => b.kind === 'ai' && b.applyMode === 'replace')
  );

  // Keep the newest transcript turn/interim text in view while transcribing,
  // unless the user has scrolled up or is searching the transcript.
  const transcriptTurns = activeNote?.transcript ?? [];
  const lastTranscriptTurn = transcriptTurns[transcriptTurns.length - 1];
  const lastTranscriptTurnText = lastTranscriptTurn
    ? `${lastTranscriptTurn.id ?? ''}:${lastTranscriptTurn.text}`
    : '';
  useEffect(() => {
    transcriptStickToBottomRef.current = true;
    const el = transcriptScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [store.activeNoteId, transcriptOpen]);
  useEffect(() => {
    if (!transcriptOpen || transcriptSearch.trim()) return;
    if (!transcriptStickToBottomRef.current) return;
    const el = transcriptScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    transcriptOpen,
    transcriptSearch,
    store.activeNoteId,
    transcriptTurns.length,
    lastTranscriptTurnText,
    transcription.interimText,
  ]);

  const noteProposals = useMemo(
    () => (activeNote ? store.proposals.filter((p) => p.noteId === activeNote.id) : []),
    [store.proposals, activeNote]
  );

  const filteredNotes = useMemo(
    () =>
      filterAndSortNotes(store.notes, {
        view: store.view,
        notebooks: store.notebooks,
        activeTag: store.activeTag,
        searchQuery: store.searchQuery,
        sortBy: store.sortBy,
        tasksByNote,
      }),
    [store.notes, store.view, store.notebooks, store.activeTag, store.searchQuery, store.sortBy, tasksByNote]
  );

  useEffect(() => {
    setNotePage(1);
  }, [store.view, store.activeTag, store.searchQuery, store.sortBy]);

  const totalNotePages = Math.max(1, Math.ceil(filteredNotes.length / NOTES_PER_PAGE));
  const safeNotePage = Math.min(notePage, totalNotePages);
  const paginatedNotes = useMemo(() => {
    const start = (safeNotePage - 1) * NOTES_PER_PAGE;
    return filteredNotes.slice(start, start + NOTES_PER_PAGE);
  }, [filteredNotes, safeNotePage]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    activeNotes.forEach((n) => n.tags.forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [activeNotes]);

  const openTasksTotal = useMemo(
    () =>
      activeNotes.reduce(
        (acc, n) => acc + (tasksByNote.get(n.id) ?? []).filter((t) => !t.done).length,
        0
      ),
    [activeNotes, tasksByNote]
  );

  const notesWithOpenTasks = useMemo(
    () =>
      activeNotes.filter((n) => (tasksByNote.get(n.id) ?? []).some((t) => !t.done)).length,
    [activeNotes, tasksByNote]
  );

  const totalLinks = useMemo(
    () => activeNotes.reduce((acc, n) => acc + extractWikiLinks(n.content).length, 0),
    [activeNotes]
  );

  const allOwners = useMemo(() => {
    const set = new Set<string>();
    activeNotes.forEach((n) =>
      (tasksByNote.get(n.id) ?? []).forEach((t) => t.owner && set.add(t.owner))
    );
    return Array.from(set).sort();
  }, [activeNotes, tasksByNote]);

  const incomingBacklinks = useMemo(() => {
    if (aiTab !== 'outline' || !activeNote || !activeNote.title.trim()) return [];
    const targetLower = activeNote.title.toLowerCase();
    return activeNotes
      .filter(
        (n) =>
          n.id !== activeNote.id &&
          extractWikiLinks(n.content).some((l) => l.toLowerCase() === targetLower)
      )
      .map((n) => {
        const matchLine =
          n.content
            .split('\n')
            .find((line) => line.toLowerCase().includes(`[[${targetLower}]]`)) || '';
        return { note: n, snippet: matchLine.trim().slice(0, 140) };
      });
  }, [activeNotes, activeNote, aiTab]);

  const relatedNotes = useMemo(() => {
    if (aiTab !== 'outline' || !activeNote || activeNote.isPrivate) return [];
    const activeTags = new Set(activeNote.tags.map((t) => t.toLowerCase()));
    const activeWords = new Set(
      `${activeNote.title} ${activeNote.content.slice(0, 400)}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4)
    );
    const activeLinks = new Set(extractWikiLinks(activeNote.content).map((l) => l.toLowerCase()));
    return activeNotes
      .filter((n) => n.id !== activeNote.id && !n.isPrivate)
      .map((n) => {
        let score = 0;
        for (const t of n.tags) if (activeTags.has(t.toLowerCase())) score += 3;
        if (activeLinks.has(n.title.toLowerCase())) score += 4;
        const words = `${n.title} ${n.content.slice(0, 300)}`
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4);
        const matched = new Set<string>();
        for (const w of words) if (activeWords.has(w) && !matched.has(w)) {
          matched.add(w);
          score += 1;
        }
        return { note: n, score };
      })
      .filter((x) => x.score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
  }, [activeNotes, activeNote, aiTab]);

  const unlinkedMentions = useMemo(() => {
    if (aiTab !== 'outline' || !activeNote || activeNote.title.trim().length < 3) return [];
    const title = activeNote.title.trim();
    const lower = title.toLowerCase();
    return activeNotes
      .filter((n) => {
        if (n.id === activeNote.id) return false;
        const alreadyLinked = extractWikiLinks(n.content).some((l) => l.toLowerCase() === lower);
        if (alreadyLinked) return false;
        return n.content.toLowerCase().includes(lower);
      })
      .map((n) => {
        const line =
          n.content.split('\n').find((l) => l.toLowerCase().includes(lower)) || '';
        return { note: n, snippet: line.trim().slice(0, 130) };
      })
      .slice(0, 8);
  }, [activeNotes, activeNote, aiTab]);

  const uploadAttachmentFile = async (file: File) => {
    if (!activeNote || uploadingAttachment) return;
    const replacePos = replaceImagePosRef.current;
    replaceImagePosRef.current = null;
    setUploadingAttachment(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('noteId', activeNote.id);
      const res = await fetch('/api/attachments', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok || !data.markdown) {
        showToast(data.error || 'Could not upload attachment.');
        return;
      }
      if (replacePos !== null && editorRef.current) {
        const replaced = editorRef.current.imageActions.replaceImageAt(replacePos, data.markdown);
        if (!replaced) {
          editorRef.current.insertMarkdown(data.markdown);
          showToast('Could not replace the image; attached the file instead.');
        } else {
          showToast('Image replaced');
        }
        store.updateNote(activeNote.id, { content: editorRef.current.getMarkdown() }, true);
        return;
      }
      if (editorRef.current) {
        editorRef.current.insertMarkdown(data.markdown);
        store.updateNote(activeNote.id, { content: editorRef.current.getMarkdown() }, true);
      } else {
        pushUndoCheckpoint(activeNote.id, activeNote.title, activeNote.content);
        const next = `${activeNote.content.trimEnd()}${activeNote.content.trim() ? '\n\n' : ''}${data.markdown}\n`;
        store.updateNote(activeNote.id, { content: next }, true);
      }
      showToast(`Attached ${file.name}`);
    } catch {
      showToast('Failed to upload file.');
    } finally {
      setUploadingAttachment(false);
    }
  };

  const canUndo = Boolean(activeNote && (undoMapRef.current.get(activeNote.id)?.length ?? 0) > 0);
  const canRedo = Boolean(activeNote && (redoMapRef.current.get(activeNote.id)?.length ?? 0) > 0);

  const handleUndo = () => {
    if (!activeNote) return;
    const uStack = undoMapRef.current.get(activeNote.id) ?? [];
    if (!uStack.length) return;
    const prev = uStack[uStack.length - 1];
    undoMapRef.current.set(activeNote.id, uStack.slice(0, -1));
    const rStack = redoMapRef.current.get(activeNote.id) ?? [];
    redoMapRef.current.set(activeNote.id, [...rStack.slice(-49), { title: activeNote.title, content: activeNote.content }]);
    lastEditAtRef.current.set(activeNote.id, 0);
    store.updateNote(activeNote.id, { title: prev.title, content: prev.content }, true);
    setHistoryTick((t) => t + 1);
  };

  const handleRedo = () => {
    if (!activeNote) return;
    const rStack = redoMapRef.current.get(activeNote.id) ?? [];
    if (!rStack.length) return;
    const next = rStack[rStack.length - 1];
    redoMapRef.current.set(activeNote.id, rStack.slice(0, -1));
    const uStack = undoMapRef.current.get(activeNote.id) ?? [];
    undoMapRef.current.set(activeNote.id, [...uStack.slice(-49), { title: activeNote.title, content: activeNote.content }]);
    lastEditAtRef.current.set(activeNote.id, 0);
    store.updateNote(activeNote.id, { title: next.title, content: next.content }, true);
    setHistoryTick((t) => t + 1);
  };

  const requestDeleteNote = (target: typeof activeNote) => {
    if (!target) return;
    setConfirmState({
      title: 'Move Note to Trash?',
      description: `Move "${target.title || 'Untitled note'}" to Trash? You can restore it from Trash for 30 days with its content, transcript, snapshots and files.`,
      confirmLabel: 'Move to Trash',
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        await store.deleteNote(target.id);
        showToast('Note moved to Trash', () => {
          const restored = store.undoDeleteNote(target.id);
          showToast(restored ? 'Note restored' : 'Note could not be restored');
        });
      },
    });
  };

  /** Permanently remove a previous chat (shown for chats of deleted notebooks). */
  const requestDeleteAiThread = () => {
    const thread = activeAiThread;
    if (!thread) return;
    const label = aiThreadLabel(thread, store.notebooks);
    setConfirmState({
      title: 'Delete this chat?',
      description: `The conversation with "${label}" and all of its messages will be permanently deleted. This cannot be undone.`,
      confirmLabel: 'Delete Chat',
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        await store.deleteAiThread(thread.id);
        showToast('Chat deleted');
      },
    });
  };

  const requestDeleteNotebook = (nb: { id: string; name: string }) => {
    const count = countNotesInNotebook(store.notes, nb);
    const activeCount = countNotesInNotebook(activeNotes, nb);
    setConfirmState({
      title: `Delete "${nb.name}"?`,
      description:
        count > 0
          ? `This removes the notebook "${nb.name}" only. All ${count} note${count === 1 ? '' : 's'} (${activeCount} active${activeCount !== count ? `, ${count - activeCount} archived` : ''}) will be kept and moved to Unfiled — nothing is deleted.`
          : `Remove the empty notebook "${nb.name}"?`,
      confirmLabel: 'Delete Notebook',
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        const res = await store.deleteNotebook(nb.id);
        if (!res.ok) {
          showToast(res.error || `Could not delete notebook "${nb.name}"`);
          return;
        }
        showToast(`Deleted notebook "${nb.name}" (notes moved to Unfiled)`, () => {
          const restored = store.undoDeleteNotebook(nb.id);
          showToast(restored ? `Restored notebook "${nb.name}"` : 'Notebook could not be restored');
        });
      },
    });
  };

  const startRenameNotebook = (nb: { id: string; name: string }) => {
    setRenamingNotebookId(nb.id);
    setRenameNotebookDraft(nb.name);
    setTimeout(() => {
      renameNotebookInputRef.current?.focus();
      renameNotebookInputRef.current?.select();
    }, 0);
  };

  const commitRenameNotebook = async (id: string) => {
    const clean = renameNotebookDraft.trim();
    const current = store.notebooks.find((nb) => nb.id === id);
    if (!current || !clean || clean === current.name) {
      setRenamingNotebookId(null);
      setRenameNotebookDraft('');
      return;
    }
    const res = await store.renameNotebook(id, clean);
    setRenamingNotebookId(null);
    setRenameNotebookDraft('');
    if (res.ok) {
      showToast(`Renamed notebook to "${clean}"`);
    } else {
      showToast(res.error || 'Could not rename notebook');
    }
  };

  const openNewNotebookForm = (moveNoteId: string | null) => {
    leaveFocusModeForPanel();
    setSidebarOpen(true);
    setLeftDrawer(true);
    setNotebookMoveTargetId(moveNoteId);
    setNewNotebookName('');
    setAddingNotebook(true);
    setTimeout(() => {
      newNotebookInputRef.current?.focus();
    }, 50);
  };

  // ── Notebook moves: one routine for right-click, 3-dot, drag-and-drop and the header select ──

  /**
   * Move a note to another notebook (or 'Unfiled'). When it is the open note
   * and the current list would lose it, follow it to the destination. Undoable.
   */
  const moveNoteToFolder = (noteId: string, folder: string) => {
    const s = useWorkspaceStore.getState();
    const note = s.notes.find((n) => n.id === noteId);
    if (!note || note.folder === folder) return;
    const from = note.folder;
    const wasOpen = s.activeNoteId === noteId;
    s.updateNote(noteId, { folder }, true);
    if (wasOpen) {
      const next = resolveViewAfterMove(s.view, folder);
      if (next) s.setView(next);
    }
    showToast(`Moved to ${folder}`, () => moveNoteToFolder(noteId, from));
  };

  /** "Move to" submenu for a note: Unfiled and every notebook (current one ticked), then "New notebook…". */
  const moveToSubmenu = (note: Pick<Note, 'id' | 'folder'>): ContextMenuItem[] => [
    ...getMoveTargets({
      notebooks: store.notebooks,
      notes: store.notes,
      currentFolder: note.folder,
    }).map(
      (t): ContextMenuItem => ({
        id: `move-to:${t.folder}`,
        label: t.label,
        icon: <Folder className="w-3.5 h-3.5" />,
        selected: t.current,
        disabled: t.current,
        onClick: () => moveNoteToFolder(note.id, t.folder),
      })
    ),
    {
      id: 'move-to:new-notebook',
      label: 'New notebook…',
      icon: <FolderPlus className="w-3.5 h-3.5" />,
      dividerBefore: true,
      onClick: () => openNewNotebookForm(note.id),
    },
  ];

  const openNoteFromList = (note: Note) => {
    if (['tasks', 'graph', 'calendar', 'database'].includes(store.view)) store.setView('all');
    store.setActiveNoteId(note.id);
    setMobileListOpen(false);
  };

  /** Shared note menu for right-click, the row's 3-dot button, and Database rows/cards. */
  const noteMenuItems = (note: Note): ContextMenuItem[] => [
    {
      id: 'open-note',
      label: 'Open Note',
      icon: <FileText className="w-3.5 h-3.5" />,
      onClick: () => openNoteFromList(note),
    },
    {
      id: 'pin-note',
      label: note.pinned ? 'Unpin Note' : 'Pin Note',
      icon: <Pin className="w-3.5 h-3.5" />,
      onClick: () => {
        store.updateNote(note.id, { pinned: !note.pinned }, true);
        showToast(note.pinned ? 'Unpinned note' : 'Pinned note');
      },
    },
    {
      id: 'dup-note',
      label: 'Duplicate Note',
      icon: <Copy className="w-3.5 h-3.5" />,
      onClick: async () => {
        const copy = await store.createNote({
          title: `${note.title || 'Untitled'} (Copy)`,
          folder: note.folder,
          type: note.type,
          content: note.content,
          tags: [...note.tags],
          properties: { ...note.properties },
        });
        if (copy) showToast('Duplicated note');
      },
    },
    {
      id: 'move-note',
      label: 'Move to',
      icon: <FolderInput className="w-3.5 h-3.5" />,
      submenu: moveToSubmenu(note),
    },
    {
      id: 'export-note',
      label: 'Export Markdown',
      icon: <FileDown className="w-3.5 h-3.5" />,
      shortcut: '.md',
      onClick: () => exportNoteMd(note),
    },
    {
      id: 'archive-note',
      label: note.archived ? 'Unarchive Note' : 'Archive Note',
      icon: note.archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />,
      onClick: () => toggleArchiveWithUndo(note),
    },
    {
      id: 'del-note',
      label: 'Move to Trash',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      dividerBefore: true,
      onClick: () => requestDeleteNote(note),
    },
  ];

  const openNoteMenuAt = (x: number, y: number, note: Note) =>
    setContextMenu({ x, y, items: noteMenuItems(note) });

  /** Notes offered by the editor's `[[` wiki-link autocomplete. */
  const activeNoteOptions = useMemo(
    () =>
      activeNotes
        .filter((n) => n.id !== activeNote?.id)
        .map((n) => ({ id: n.id, title: n.title, folder: n.folder })),
    [activeNotes, activeNote?.id]
  );

  /** Navigate to the note a wiki-link points at (matched case-insensitively). */
  const openWikiLink = (title: string) => {
    const target = title.trim().toLowerCase();
    if (!target) return;
    const note = activeNotes.find((n) => n.title.trim().toLowerCase() === target);
    if (!note) {
      showToast(`No note titled "${title.trim()}" yet`);
      return;
    }
    store.setView('all');
    store.setActiveNoteId(note.id);
  };


  /** Apply an image presentation change from the context menu. */
  const applyImagePatch = (
    pos: number,
    patch: Parameters<NoteEditorHandle['imageActions']['updateImage']>[1],
    message?: string
  ) => {
    const ok = editorRef.current?.imageActions.updateImage(pos, patch);
    if (!ok) {
      showToast('Could not update the image.');
      return;
    }
    editorRef.current?.focus();
    if (message) showToast(message);
  };

  /** Open the editor-owned settings dialog for the image at `pos`. */
  const openImageSettings = (
    pos: number,
    mode: 'full' | 'link' = 'full',
    focus?: ImageSettingsFocus
  ) => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!ed.imageActions.selectImage(pos)) return;
    ed.imageActions.requestImageSettings(mode, focus, pos);
  };

  const requestReplaceImage = (pos: number) => {
    replaceImagePosRef.current = pos;
    replaceImageInputRef.current?.click();
  };

  const removeImageAt = (pos: number) => {
    const ok = editorRef.current?.imageActions.deleteImage(pos);
    if (!ok) {
      showToast('Could not remove the image.');
      return;
    }
    setContextMenu(null);
    showToast('Image removed');
  };

  /** Right-click menu for an image node inside the editor. */
  const openImageMenu = (
    image: { pos: number; attrs: SelectedImage['attrs'] },
    clientX: number,
    clientY: number
  ) => {
    const { pos, attrs } = image;
    const align: 'left' | 'center' | 'right' | null = attrs.align;
    const alignItem = (
      value: 'left' | 'center' | 'right',
      label: string,
      icon: ReactNode
    ): ContextMenuItem => ({
      id: `img-align-${value}`,
      label,
      icon,
      selected: align === value,
      onClick: () =>
        applyImagePatch(pos, { align: align === value ? null : value }, align === value ? 'Alignment reset' : `Image aligned ${value}`),
    });
    const sizeItem = (
      id: string,
      label: string,
      width: string | null
    ): ContextMenuItem => ({
      id: `img-size-${id}`,
      label,
      selected: attrs.width === width,
      onClick: () =>
        applyImagePatch(
          pos,
          { width },
          width ? `Image width ${width}` : 'Image size reset'
        ),
    });

    setContextMenu({
      x: clientX,
      y: clientY,
      keepFocus: true,
      items: [
        {
          id: 'img-settings',
          label: 'Image Settings…',
          icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
          onClick: () => openImageSettings(pos, 'full'),
        },
        {
          id: 'img-size',
          label: `Resize (${imageWidthLabel(attrs.width)})`,
          icon: <ImageUp className="w-3.5 h-3.5" />,
          submenu: [
            sizeItem('25', 'Small (25%)', '25%'),
            sizeItem('50', 'Medium (50%)', '50%'),
            sizeItem('75', 'Large (75%)', '75%'),
            sizeItem('100', 'Full width', '100%'),
            { id: 'img-size-custom', label: 'Custom size…', icon: <SlidersHorizontal className="w-3.5 h-3.5" />, onClick: () => openImageSettings(pos, 'full', 'width') },
            sizeItem('original', 'Original size', null),
          ],
        },
        {
          id: 'img-align',
          label: 'Align',
          icon: <AlignLeft className="w-3.5 h-3.5" />,
          submenu: [
            alignItem('left', 'Align left', <AlignLeft className="w-3.5 h-3.5" />),
            alignItem('center', 'Align center', <AlignCenter className="w-3.5 h-3.5" />),
            alignItem('right', 'Align right', <AlignRight className="w-3.5 h-3.5" />),
          ],
        },
        {
          id: 'img-link',
          label: attrs.link ? 'Edit Image Link…' : 'Add Image Link…',
          icon: <Link2 className="w-3.5 h-3.5" />,
          dividerBefore: true,
          onClick: () => openImageSettings(pos, 'link', 'link'),
        },
        ...(attrs.link
          ? [
              {
                id: 'img-unlink',
                label: 'Remove Image Link',
                icon: <Unlink2 className="w-3.5 h-3.5" />,
                onClick: () => applyImagePatch(pos, { link: null }, 'Image link removed'),
              } as ContextMenuItem,
            ]
          : []),
        {
          id: 'img-edit',
          label: 'Edit Alt Text & Caption…',
          icon: <Pencil className="w-3.5 h-3.5" />,
          onClick: () => openImageSettings(pos, 'full'),
        },
        {
          id: 'img-replace',
          label: 'Replace Image…',
          icon: <ImageUp className="w-3.5 h-3.5" />,
          onClick: () => requestReplaceImage(pos),
        },
        {
          id: 'img-copy',
          label: attrs.link ? 'Copy Image Link' : 'Copy Image Address',
          icon: <Copy className="w-3.5 h-3.5" />,
          onClick: () => {
            void navigator.clipboard?.writeText(attrs.link || attrs.src);
            showToast(attrs.link ? 'Copied image link' : 'Copied image address');
          },
        },
        {
          id: 'img-remove',
          label: 'Remove Image',
          icon: <Trash2 className="w-3.5 h-3.5" />,
          danger: true,
          dividerBefore: true,
          onClick: () => removeImageAt(pos),
        },
      ],
    });
  };

  /** Right-click menu inside the formatted editor (selection stays visible). */
  const openEditorMenu = (payload: NoteEditorContextMenuPayload) => {
    if (!activeNote) return;
    const { from, to, text: selText, hasSelection, clientX, clientY, image } = payload;
    if (image) {
      openImageMenu(image, clientX, clientY);
      return;
    }
    const withEditorSelection = (fn: () => void) => () => {
      editorRef.current?.restoreSelection(from, to);
      editorRef.current?.focus();
      fn();
    };
    setContextMenu({
      x: clientX,
      y: clientY,
      keepFocus: true,
      items: [
        {
          id: 'ed-undo',
          label: 'Undo',
          icon: <Undo2 className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+Z',
          disabled: !canUndo,
          onClick: handleUndo,
        },
        {
          id: 'ed-redo',
          label: 'Redo',
          icon: <Redo2 className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+Y',
          disabled: !canRedo,
          onClick: handleRedo,
        },
        {
          id: 'ed-copy',
          label: hasSelection ? 'Copy Selection' : 'Copy Note',
          icon: <Copy className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+C',
          dividerBefore: true,
          onClick: () => {
            void navigator.clipboard?.writeText(hasSelection ? selText : activeNote.content);
            showToast(hasSelection ? 'Copied selection' : 'Copied note');
          },
        },
        {
          id: 'ed-bold',
          label: 'Bold',
          icon: <Bold className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+B',
          dividerBefore: true,
          onClick: withEditorSelection(() => applyFormat('bold')),
        },
        {
          id: 'ed-italic',
          label: 'Italic',
          icon: <Italic className="w-3.5 h-3.5" />,
          shortcut: 'Ctrl+I',
          onClick: withEditorSelection(() => applyFormat('italic')),
        },
        {
          id: 'ed-h2',
          label: 'Heading 2',
          icon: <Heading2 className="w-3.5 h-3.5" />,
          onClick: withEditorSelection(() => applyFormat('h2')),
        },
        {
          id: 'ed-todo',
          label: 'Insert Checklist',
          icon: <ListTodo className="w-3.5 h-3.5" />,
          onClick: withEditorSelection(() => applyFormat('todo')),
        },
        {
          id: 'ed-link',
          label: 'Wrap as [[Wiki-Link]]',
          icon: <Link2 className="w-3.5 h-3.5" />,
          onClick: withEditorSelection(() => applyFormat('wikilink')),
        },
        {
          id: 'ed-tighten',
          label: hasSelection ? 'AI Tighten Selection' : 'AI Tighten Note',
          icon: <Sparkles className="w-3.5 h-3.5" />,
          dividerBefore: true,
          onClick: withEditorSelection(() => void handleQuickAiAction('tighten')),
        },
        {
          id: 'ed-summarize',
          label: 'AI Summarize',
          icon: <Wand2 className="w-3.5 h-3.5" />,
          onClick: withEditorSelection(() => void handleQuickAiAction('summarize')),
        },
      ],
    });
  };

  const handleNoteDragStart = (e: ReactDragEvent, note: Note) => {
    // The 3-dot button must stay clickable without starting a drag.
    if ((e.target as HTMLElement).closest('[data-no-drag]')) {
      e.preventDefault();
      return;
    }
    setNoteDragData(e.dataTransfer, note.id);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingNoteId(note.id);
  };

  const handleNoteDragEnd = () => {
    setDraggingNoteId(null);
    setDropTargetFolder(null);
    // Some browsers fire a click right after a drag; swallow it so the note is not opened.
    suppressClickUntilRef.current = Date.now() + 300;
  };

  /** Props for a sidebar drop target (a notebook row or Unfiled). */
  const dropTargetProps = (folder: string) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (!hasNoteDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropTargetFolder(folder);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setDropTargetFolder((cur) => (cur === folder ? null : cur));
      }
    },
    onDrop: (e: ReactDragEvent) => {
      if (!hasNoteDrag(e.dataTransfer)) return;
      e.preventDefault();
      const id = readNoteDragId(e.dataTransfer);
      setDropTargetFolder(null);
      if (id) moveNoteToFolder(id, folder);
    },
  });

  const dropTargetClass = (folder: string) =>
    dropTargetFolder === folder
      ? 'bg-accent-50 dark:bg-accent-900/20 ring-2 ring-inset ring-accent-600'
      : '';

  // ── "Move the open note, or create a new note?" after creating a notebook ──

  const closeNotebookPrompt = () => {
    if (notebookPromptBusy) return;
    setNotebookPrompt(null);
  };

  const skipNotebookPrompt = () => {
    const p = notebookPrompt;
    closeNotebookPrompt();
    if (p) store.setView(`folder:${p.notebook.name}` as WorkspaceView);
  };

  const moveOpenNoteIntoNewNotebook = () => {
    const p = notebookPrompt;
    if (!p) return;
    moveNoteToFolder(p.noteId, p.notebook.name);
    closeNotebookPrompt();
    store.setView(`folder:${p.notebook.name}` as WorkspaceView);
    store.setActiveNoteId(p.noteId);
  };

  const createNoteInNewNotebook = async () => {
    const p = notebookPrompt;
    if (!p || notebookPromptBusy) return;
    setNotebookPromptBusy(true);
    try {
      const created = await store.createNote({ folder: p.notebook.name });
      closeNotebookPrompt();
      // Navigate explicitly: createNote only follows an explicit folder from folder-like views.
      store.setView(`folder:${p.notebook.name}` as WorkspaceView);
      if (created) store.setActiveNoteId(created.id);
      else showToast('Could not create note');
    } finally {
      setNotebookPromptBusy(false);
    }
  };

  // ── Tag actions (right-click a tag in the sidebar) ──

  const startRenameTag = (tag: string) => {
    renameTagCancelledRef.current = false;
    setRenamingTag(tag);
    setRenameTagDraft(tag);
    setTimeout(() => {
      renameTagInputRef.current?.focus();
      renameTagInputRef.current?.select();
    }, 0);
  };

  /** Rewrite tags on the given notes. Tags only: titles, content and notebooks are untouched. */
  const applyTagsToNotes = (tagsByNoteId: Record<string, string[]>) => {
    const s = useWorkspaceStore.getState();
    for (const [id, tags] of Object.entries(tagsByNoteId)) {
      if (s.notes.some((n) => n.id === id)) s.updateNote(id, { tags }, true);
    }
  };

  const renameTagEverywhere = (oldTag: string, nextName: string) => {
    const clean = nextName.trim().replace(/^#+/, '');
    setRenamingTag(null);
    if (!clean || clean === oldTag) return;
    const s = useWorkspaceStore.getState();
    const affected = s.notes.filter((n) => n.tags.includes(oldTag));
    if (affected.length === 0) return;
    const before: Record<string, string[]> = {};
    const after: Record<string, string[]> = {};
    for (const n of affected) {
      before[n.id] = n.tags;
      after[n.id] = Array.from(new Set(n.tags.map((t) => (t === oldTag ? clean : t))));
    }
    applyTagsToNotes(after);
    if (s.activeTag === oldTag) s.setActiveTag(clean);
    showToast(
      `Renamed #${oldTag} to #${clean} (${affected.length} note${affected.length === 1 ? '' : 's'})`,
      () => {
        applyTagsToNotes(before);
        const now = useWorkspaceStore.getState();
        if (now.activeTag === clean) now.setActiveTag(oldTag);
        showToast(`Restored #${oldTag}`);
      }
    );
  };

  const removeTagEverywhere = (tag: string) => {
    const s = useWorkspaceStore.getState();
    const affected = s.notes.filter((n) => n.tags.includes(tag));
    if (affected.length === 0) return;
    const before: Record<string, string[]> = {};
    const after: Record<string, string[]> = {};
    for (const n of affected) {
      before[n.id] = n.tags;
      after[n.id] = n.tags.filter((t) => t !== tag);
    }
    applyTagsToNotes(after);
    if (s.activeTag === tag) s.setActiveTag(null);
    showToast(`Removed #${tag} from ${affected.length} note${affected.length === 1 ? '' : 's'}`, () => {
      applyTagsToNotes(before);
      showToast(`Restored #${tag}`);
    });
  };

  const tagMenuItems = (tag: string): ContextMenuItem[] => [
    {
      id: 'tag-new-note',
      label: 'New Note with Tag',
      icon: <Plus className="w-3.5 h-3.5" />,
      onClick: async () => {
        const created = await store.createNote({ tags: [tag] });
        showToast(created ? `Created note with #${tag}` : 'Failed to create note');
      },
    },
    {
      id: 'tag-rename',
      label: 'Rename Tag…',
      icon: <Pencil className="w-3.5 h-3.5" />,
      onClick: () => startRenameTag(tag),
    },
    {
      id: 'tag-remove',
      label: 'Remove Tag from All Notes',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      dividerBefore: true,
      onClick: () => removeTagEverywhere(tag),
    },
  ];

  const toggleArchiveWithUndo = (target: NonNullable<typeof activeNote>) => {
    const nextArchived = !target.archived;
    store.updateNote(target.id, { archived: nextArchived }, true);
    showToast(nextArchived ? 'Moved to archive' : 'Restored from archive', () => {
      store.updateNote(target.id, { archived: !nextArchived }, true);
      showToast(nextArchived ? 'Restored from archive' : 'Moved back to archive');
    });
  };

  const exportNoteMd = (target: NonNullable<typeof activeNote>) => {
    const md = `# ${target.title || 'Untitled'}\n\n${target.content}`;
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(target.title || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported Markdown');
  };

  const applyFormat = (action: FormatAction) => {
    if (!activeNote) return;
    editorRef.current?.format(action);
  };

  const handleCreateFlashcardFromSelection = async () => {
    if (studyRevoked) {
      showToast(serviceBlockedMessage('study'));
      return;
    }
    const state = useWorkspaceStore.getState();
    const note = state.notes.find((n) => n.id === state.activeNoteId);
    if (!note) return;
    const editor = editorRef.current;
    let snippet = editor ? editor.getSelectedText().trim() : '';
    if (!snippet && editor) {
      snippet = editor.getCurrentLineText().trim();
    }
    const clean = snippet.replace(/^[-*]\s+(\[[ xX]\]\s+)?/, '').trim();
    if (!clean) {
      showToast('Select text or place cursor on a bullet line first');
      return;
    }
    const parts = clean.split(/\s*(?:[:—–]|->|::)\s*/);
    const front = parts.length >= 2 ? parts[0].trim() : `Key concept from "${note.title || 'Untitled'}"`;
    const back = parts.length >= 2 ? parts.slice(1).join(' — ').trim() : clean;
    try {
      const res = await fetch('/api/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: note.id, front, back }),
      });
      if (res.ok) {
        showToast('Flashcard added to Study Mode');
      } else {
        showToast('Could not create flashcard');
      }
    } catch {
      showToast('Network error creating flashcard');
    }
  };
  createFlashcardRef.current = () => {
    void handleCreateFlashcardFromSelection();
  };

  const handleShareNote = async (revoke = false) => {
    if (!activeNote) return;
    if (!revoke && sharingRevoked) {
      showToast(serviceBlockedMessage('sharing'));
      return;
    }
    try {
      const res = await fetch(`/api/notes/${activeNote.id}/share`, {
        method: revoke ? 'DELETE' : 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        shareToken?: string;
        token?: string;
        sharePath?: string;
        expiresAt?: string | null;
        error?: string;
      };
      if (!res.ok) {
        showToast(data.error || 'Could not update share link');
        return;
      }
      if (revoke) {
        store.updateNote(activeNote.id, { shareToken: null, shareExpiresAt: null }, false);
        showToast('Public share link revoked');
      } else if (data.shareToken || data.token) {
        const tok = (data.shareToken || data.token)!;
        const expiresAt = data.expiresAt ? new Date(data.expiresAt).getTime() : null;
        store.updateNote(
          activeNote.id,
          { shareToken: tok, shareExpiresAt: Number.isFinite(expiresAt) ? expiresAt : null },
          false
        );
        const shareUrl = data.sharePath
          ? `${window.location.origin}${data.sharePath}`
          : `${window.location.origin}/share/${tok}`;
        await navigator.clipboard?.writeText(shareUrl).catch(() => {});
        showToast('Public summary link copied to clipboard');
      }
    } catch {
      showToast('Network error updating share link');
    }
  };

  const emailShareNote = emailShareNoteId
    ? store.notes.find((n) => n.id === emailShareNoteId) ?? null
    : null;

  const handleSendShareEmail = async (
    to: string,
    message: string
  ): Promise<{ ok: boolean; error?: string; sentTo?: string }> => {
    if (!emailShareNote) return { ok: false, error: 'Note not found.' };
    if (sharingRevoked) return { ok: false, error: serviceBlockedMessage('sharing') };
    try {
      const res = await fetch(`/api/notes/${emailShareNote.id}/share/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, ...(message ? { message } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        shareToken?: string;
        sharePath?: string;
        expiresAt?: string | null;
        sentTo?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || 'Could not send the email.' };
      }
      if (data.shareToken) {
        const expiresAt = data.expiresAt ? new Date(data.expiresAt).getTime() : null;
        store.updateNote(
          emailShareNote.id,
          {
            shareToken: data.shareToken,
            shareExpiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
          },
          false
        );
      }
      return { ok: true, sentTo: data.sentTo || to };
    } catch {
      return { ok: false, error: 'Network error while sending the email.' };
    }
  };

  const handleQuickAiAction = async (
    action: QuickAiAction,
    opts?: { targetLanguage?: string; customPrompt?: string; label?: string }
  ) => {
    if (!activeNote || aiBusyAction) return;
    if (aiRevoked) {
      showToast(serviceBlockedMessage('ai'));
      return;
    }
    if (activeNote.isPrivate) {
      showToast('Unlock this note before using AI.');
      return;
    }
    setAiBusyAction(action);
    try {
      if (action === 'enhance') {
        const res = await fetch('/api/ai/enhance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            noteId: activeNote.id,
            ...(activeChatModelId ? { model: activeChatModelId } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { blocks?: EnhanceBlock[]; error?: string };
        if (!res.ok || !data.blocks) {
          showToast(data.error || 'Enhance failed — ask your admin to check AI settings');
        } else {
          store.setEnhanceDraft(data.blocks);
        }
        return;
      }

      const editor = editorRef.current;
      const selectedText = editor ? editor.getSelectedText() : '';

      const res = await fetch('/api/ai/transform', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: activeNote.id,
          mode: action,
          selectedText: selectedText || undefined,
          targetLanguage: action === 'translate' ? opts?.targetLanguage : undefined,
          customPrompt: opts?.customPrompt || undefined,
          ...(activeChatModelId ? { model: activeChatModelId } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        blocks?: EnhanceBlock[];
        text?: string;
        replaceSelection?: boolean;
        error?: string;
      };
      if (!res.ok || !data.blocks) {
        showToast(data.error || `${action} failed — ask your admin to check AI settings`);
      } else if (data.replaceSelection && data.text && editor) {
        const range = editor.getSelectionRange();
        await store.saveSnapshot(activeNote.id, `Before ${opts?.label || action}`);
        editor.replaceSelectionWithMarkdown(data.text, range);
        store.updateNote(activeNote.id, { content: editor.getMarkdown() }, true);
        showToast(opts?.label || 'Updated selected text', () => handleUndo());
      } else {
        // A full-note Summarize is a replacement: accepting it should replace
        // the noisy originals (e.g. live notes) with the clean summary rather
        // than appending a duplicate at the bottom.
        const replaceNote = action === 'summarize' && !selectedText;
        store.setEnhanceDraft(
          replaceNote
            ? data.blocks.map((b) =>
                b.kind === 'ai' ? { ...b, applyMode: 'replace' as const } : b
              )
            : data.blocks
        );
      }
    } catch {
      showToast('Failed to reach AI endpoint');
    } finally {
      setAiBusyAction(null);
    }
  };

  const uploadChatAttachmentFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setUploadingChatAttachments(true);
    // Show optimistic chips immediately so large uploads feel responsive.
    const pendingEntries = files.map((file) => {
      const tempId = `pending:${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const mimeType = file.type || guessMimeType(file.name);
      const optimistic: ChatAttachmentMeta = {
        id: tempId,
        filename: file.name,
        mimeType,
        sizeBytes: file.size,
        kind: classifyFile(file.name, mimeType),
        hasText: false,
        textChars: 0,
        image: (mimeType || '').startsWith('image/'),
        note: '',
        url: '',
        createdAt: new Date().toISOString(),
      };
      return { file, tempId, optimistic };
    });
    setChatAttachments((prev) => [...prev, ...pendingEntries.map((p) => p.optimistic)]);

    try {
      for (const entry of pendingEntries) {
        try {
          const form = new FormData();
          form.append('file', entry.file, entry.file.name);
          const res = await fetch('/api/chat/attachments', { method: 'POST', body: form });
          const data = (await res.json().catch(() => ({}))) as Partial<ChatAttachmentMeta> & {
            error?: string;
          };
          if (!res.ok || !data.id) {
            setChatAttachments((prev) =>
              prev.filter((item) => item.id !== entry.tempId)
            );
            showToast(data.error || `Could not attach ${entry.file.name}.`);
            continue;
          }
          const meta: ChatAttachmentMeta = {
            id: data.id,
            filename: data.filename || entry.file.name,
            mimeType: data.mimeType || entry.optimistic.mimeType,
            sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : entry.file.size,
            kind: (data.kind as ChatAttachmentKind) || entry.optimistic.kind,
            hasText: Boolean(data.hasText),
            textChars: typeof data.textChars === 'number' ? data.textChars : 0,
            image: Boolean(data.image),
            note: data.note || '',
            url: data.url || `/api/chat/attachments/${data.id}`,
            createdAt: data.createdAt || new Date().toISOString(),
          };
          setChatAttachments((prev) =>
            prev.map((item) => (item.id === entry.tempId ? meta : item))
          );
        } catch {
          setChatAttachments((prev) => prev.filter((item) => item.id !== entry.tempId));
          showToast(`Could not upload ${entry.file.name}.`);
        }
      }
    } finally {
      setUploadingChatAttachments(false);
    }
  };

  const removeChatAttachment = (id: string) => {
    setChatAttachments((prev) => prev.filter((item) => item.id !== id));
    if (!id.startsWith('pending:')) {
      void fetch(`/api/chat/attachments/${id}`, { method: 'DELETE' }).catch(() => undefined);
    }
  };

  const submitAiQuestion = (promptText: string): boolean => {
    if (aiRevoked) {
      showToast(serviceBlockedMessage('ai'));
      return false;
    }
    const q = promptText.trim();
    if (uploadingChatAttachments) {
      showToast('Wait for attachments to finish uploading.');
      return false;
    }
    const readyAttachments = chatAttachments.filter((a) => !a.id.startsWith('pending:'));
    if (!q && readyAttachments.length === 0) return false;

    // Every update below is bound to the thread the question was asked in, so an
    // answer keeps landing in the right conversation even if the user switches
    // notebooks while it is still streaming.
    const live = useWorkspaceStore.getState();
    const threadId = live.aiActiveThreadId;
    if (!threadId) {
      showToast('The assistant is still loading this chat.');
      return false;
    }
    const threadMessages = live.aiThreadsById[threadId]?.messages ?? EMPTY_AI_MESSAGES;
    if (isThreadStreaming(threadMessages)) return false;
    const push = (msg: AiChatMessage) => store.pushAiMessage(threadId, msg);
    const updateLast = (updater: (prev: AiChatMessage) => AiChatMessage) =>
      store.updateLastAiMessage(threadId, updater);

    if (store.aiScope === 'note' && !store.activeNoteId) {
      showToast('Open a note before asking with note scope.');
      return false;
    }
    if (activeNote?.isPrivate) {
      showToast('Unlock this note before using AI.');
      return false;
    }

    const history = threadMessages
      .filter((m) => !m.error && m.text.trim())
      .slice(-80)
      .map((m) => ({ role: m.role, content: m.text }));

    push({
      role: 'user',
      text: q,
      ...(readyAttachments.length > 0 ? { attachments: readyAttachments } : {}),
    });
    push({ role: 'assistant', text: '', streaming: true });

    const controller = new AbortController();
    chatAbortRefs.current.set(threadId, controller);

    void (async () => {
      try {
        // Make sure the server has the user's latest edits before the AI reads
        // or modifies the note.
        await flushPendingSaves();
        const res = await fetch('/api/ai/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-folio-client-id': FOLIO_CLIENT_ID,
          },
          signal: controller.signal,
          body: JSON.stringify({
            question: q,
            threadId,
            scope: store.aiScope,
            noteId: store.activeNoteId ?? undefined,
            stream: true,
            history,
            agentic: aiAgentic,
            ...(activeChatModelId ? { model: activeChatModelId } : {}),
            ...(readyAttachments.length > 0
              ? { attachmentIds: readyAttachments.map((a) => a.id) }
              : {}),
          }),
        });

        const contentType = res.headers.get('content-type') || '';
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          updateLast((prev) => ({
            ...prev,
            text: data.error || 'AI request failed.',
            error: true,
            streaming: false,
            toolCalls: settleToolCalls(prev.toolCalls),
          }));
          return;
        }

        if (contentType.includes('text/event-stream') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const events = buffer.split('\n\n');
            buffer = events.pop() ?? '';

            for (const rawEv of events) {
              const line = rawEv.trim();
              if (!line.startsWith('data:')) continue;
              try {
                const payload = JSON.parse(line.slice(5).trim()) as {
                  type:
                    | 'status'
                    | 'delta'
                    | 'thinking'
                    | 'tool_call'
                    | 'tool_result'
                    | 'tool_approval_required'
                    | 'ui_action'
                    | 'done'
                    | 'error';
                  text?: string;
                  citations?: AiCitation[];
                  insertable?: string | null;
                  error?: string;
                  compactedCount?: number;
                  compactedNow?: boolean;
                  retrievalMode?: string;
                  id?: string;
                  name?: string;
                  arguments?: Record<string, unknown>;
                  output?: string;
                  durationMs?: number;
                  approvalId?: string;
                  expiresAt?: number;
                  preview?: ApprovalPreview | null;
                  toolCalls?: AgentToolCall[];
                  thinking?: string;
                  action?: { type?: string; eventId?: string };
                  uiActions?: Array<{ type?: string; eventId?: string }>;
                };
                const applyUiActions = (actions: Array<{ type?: string; eventId?: string }> | undefined) => {
                  if (!Array.isArray(actions)) return;
                  for (const action of actions) {
                    if (action?.type === 'open_calendar_event' && typeof action.eventId === 'string') {
                      setFocusedCalendarEventId(action.eventId);
                      store.setView('calendar');
                    }
                  }
                };
                if (payload.type === 'status') {
                  // progress signal only
                } else if (payload.type === 'ui_action') {
                  if (
                    payload.action?.type === 'open_calendar_event' &&
                    typeof payload.action.eventId === 'string'
                  ) {
                    setFocusedCalendarEventId(payload.action.eventId);
                    store.setView('calendar');
                  }
                } else if (payload.type === 'delta' && payload.text) {
                  updateLast((prev) => ({
                    ...prev,
                    text: prev.text + payload.text,
                  }));
                } else if (payload.type === 'thinking' && payload.text) {
                  updateLast((prev) => ({
                    ...prev,
                    thinking: (prev.thinking ?? '') + payload.text,
                  }));
                } else if (payload.type === 'tool_call') {
                  updateLast((prev) => {
                    const existing = prev.toolCalls || [];
                    if (payload.id && existing.some((t) => t.id === payload.id)) {
                      return prev;
                    }
                    const call: AgentToolCall = {
                      id: payload.id || `tool-${Date.now()}-${existing.length}`,
                      name: payload.name || 'tool',
                      arguments:
                        payload.arguments && typeof payload.arguments === 'object'
                          ? payload.arguments
                          : {},
                      status: 'running',
                    };
                    return { ...prev, toolCalls: [...existing, call] };
                  });
                } else if (payload.type === 'tool_approval_required') {
                  updateLast((prev) => {
                    const existing = prev.toolCalls || [];
                    const approvalId = payload.approvalId || '';
                    const matched = Boolean(payload.id) && existing.some((t) => t.id === payload.id);
                    const next = matched
                      ? existing.map((t) =>
                          t.id === payload.id
                            ? {
                                ...t,
                                status: 'pending_approval' as const,
                                approvalId,
                                approvalStatus: 'pending' as const,
                                approvalExpiresAt: payload.expiresAt,
  approvalPreview: payload.preview ?? t.approvalPreview ?? null,
}
                            : t
                        )
                      : [
                          ...existing,
                          {
                            id: payload.id || `tool-${Date.now()}-${existing.length}`,
                            name: payload.name || 'tool',
                            arguments:
                              payload.arguments && typeof payload.arguments === 'object'
                                ? payload.arguments
                                : {},
                            status: 'pending_approval' as const,
                            approvalId,
                            approvalStatus: 'pending' as const,
                            approvalExpiresAt: payload.expiresAt,
  approvalPreview: payload.preview ?? null,
},
                        ];
                    return { ...prev, toolCalls: next };
                  });
                } else if (payload.type === 'tool_result') {
                  updateLast((prev) => {
                    const existing = prev.toolCalls || [];
                    const isError = Boolean(payload.error);
                    const durationMs =
                      typeof payload.durationMs === 'number' ? payload.durationMs : undefined;
                    const matched = Boolean(payload.id) && existing.some((t) => t.id === payload.id);
                    const next = existing.map((t) =>
                      t.id === payload.id
                        ? {
                            ...t,
                            output: payload.output ?? '',
                            durationMs: durationMs ?? t.durationMs,
                            error: isError,
                            status: isError ? ('error' as const) : ('complete' as const),
                          }
                        : t
                    );
                    if (!matched && payload.id) {
                      next.push({
                        id: payload.id,
                        name: payload.name || 'tool',
                        arguments: {},
                        output: payload.output ?? '',
                        durationMs,
                        error: isError,
                        status: isError ? 'error' : 'complete',
                      });
                    }
                    return { ...prev, toolCalls: next };
                  });
                } else if (payload.type === 'done') {
                  updateLast((prev) => {
                    const providedToolCalls = Array.isArray(payload.toolCalls)
                      ? payload.toolCalls.map((call) => ({
                          ...call,
                          status:
                            call.status === 'pending_approval'
                              ? ('pending_approval' as const)
                              : call.error || call.status === 'error'
                              ? ('error' as const)
                              : ('complete' as const),
                        }))
                      : settleToolCalls(prev.toolCalls);
                    return {
                      ...prev,
                      text: payload.text ?? prev.text,
                      citations: payload.citations || [],
                      insertable: payload.insertable || null,
                      streaming: false,
                      toolCalls: providedToolCalls,
                      thinking:
                        payload.thinking && !prev.thinking ? payload.thinking : prev.thinking,
                    };
                  });
                  if (typeof payload.compactedCount === 'number') {
                    store.setAiThreadCompactedCount(threadId, payload.compactedCount);
                  }
                  if (payload.compactedNow) {
                    showToast('Older chat turns compacted into session memory');
                  }
                  applyUiActions(payload.uiActions);
                } else if (payload.type === 'error') {
                  updateLast((prev) => ({
                    ...prev,
                    text: payload.error || 'AI stream interrupted.',
                    error: true,
                    streaming: false,
                    toolCalls: settleToolCalls(prev.toolCalls),
                  }));
                }
              } catch {
                // ignore malformed SSE frame
              }
            }
          }
          updateLast((prev) => ({
            ...prev,
            streaming: false,
            toolCalls: settleToolCalls(prev.toolCalls),
          }));
        } else {
          const data = (await res.json().catch(() => ({}))) as {
            text?: string;
            citations?: AiCitation[];
            insertable?: string | null;
            compactedCount?: number;
            error?: string;
            toolCalls?: AgentToolCall[];
            thinking?: string;
            uiActions?: Array<{ type?: string; eventId?: string }>;
          };
          if (Array.isArray(data.uiActions)) {
            for (const action of data.uiActions) {
              if (action?.type === 'open_calendar_event' && typeof action.eventId === 'string') {
                setFocusedCalendarEventId(action.eventId);
                store.setView('calendar');
              }
            }
          }
          updateLast((prev) => ({
            ...prev,
            text: data.text || 'No response.',
            citations: data.citations || [],
            insertable: data.insertable || null,
            streaming: false,
            toolCalls: Array.isArray(data.toolCalls)
              ? data.toolCalls.map((call) => ({
                  ...call,
                  status:
                    call.status === 'pending_approval'
                      ? ('pending_approval' as const)
                      : call.error || call.status === 'error'
                      ? ('error' as const)
                      : ('complete' as const),
                }))
              : settleToolCalls(prev.toolCalls),
            thinking: data.thinking && !prev.thinking ? data.thinking : prev.thinking,
          }));
          if (typeof data.compactedCount === 'number') {
            store.setAiThreadCompactedCount(threadId, data.compactedCount);
          }
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          updateLast((prev) => ({
            ...prev,
            text: prev.text || 'Stopped.',
            streaming: false,
            toolCalls: settleToolCalls(prev.toolCalls),
          }));
        } else {
          updateLast((prev) => ({
            ...prev,
            text: 'Could not reach AI assistant.',
            error: true,
            streaming: false,
            toolCalls: settleToolCalls(prev.toolCalls),
          }));
        }
      } finally {
        if (chatAbortRefs.current.get(threadId) === controller) {
          chatAbortRefs.current.delete(threadId);
        }
      }
    })();

    return true;
  };

  const handleGenerateBrief = async () => {
    if (!activeNote || briefLoading) return;
    if (aiRevoked) {
      showToast(serviceBlockedMessage('ai'));
      return;
    }
    setBriefLoading(true);
    setBriefError(null);
    try {
      const res = await fetch('/api/ai/brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: activeNote.id,
          layout: briefLayout,
          ...(activeChatModelId ? { model: activeChatModelId } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { bullets?: string[]; error?: string };
      if (!res.ok || !data.bullets) {
        setBriefError(data.error || 'Failed to generate takeaways.');
      } else {
        setBriefBullets(data.bullets);
      }
    } catch {
      setBriefError('Failed to reach /api/ai/brief.');
    } finally {
      setBriefLoading(false);
    }
  };

  /**
   * Summarize the active note + transcript into the note page itself.
   * This is what the transcript drawer's Summarize button used to send to the
   * AI Assistant Brief tab; it now appends a Markdown summary to the note
   * (with a pre-change snapshot and Undo).
   */
  const handleSummarizeTranscript = async () => {
    if (!activeNote || aiBusyAction) return;
    if (aiRevoked) {
      showToast(serviceBlockedMessage('ai'));
      return;
    }
    if (activeNote.isPrivate) {
      showToast('Unlock this note before using AI.');
      return;
    }
    const noteId = activeNote.id;
    setAiBusyAction('summarize');
    try {
      const res = await fetch('/api/ai/transform', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId,
          mode: 'summarize',
          ...(activeChatModelId ? { model: activeChatModelId } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      const summary = (data.text || '').trim();
      if (!res.ok || !summary) {
        showToast(data.error || 'Summarize failed — ask your admin to check AI settings');
        return;
      }
      // Read the latest note content so we replace the current draft rather
      // than overwriting edits typed while the AI request was in flight.
      const latest =
        useWorkspaceStore.getState().notes.find((n) => n.id === noteId) ?? activeNote;
      pushUndoCheckpoint(latest.id, latest.title, latest.content);
      const [, metaSuggestion] = await Promise.all([
        store.saveSnapshot(latest.id, 'Before summarizing transcript', {
          title: latest.title,
          content: latest.content,
        }),
        fetchNoteMetaSuggestion(latest.id, summary),
      ]);
      const nextContent = summary.endsWith('\n') ? summary : `${summary}\n`;
      const metaPatch = buildNoteMetaPatchFor(latest, metaSuggestion);
      store.updateNote(latest.id, { content: nextContent, ...metaPatch }, true);
      requestAnimationFrame(() => {
        editorRef.current?.scrollToBottom();
        editorRef.current?.focusEnd();
      });
      showToast(
        'Note replaced with AI summary — previous version saved in Version History',
        () => handleUndo()
      );
    } catch {
      showToast('Failed to reach AI endpoint');
    } finally {
      setAiBusyAction(null);
    }
  };

  const handleAcceptEnhanceDraft = async () => {
    if (!activeNote || !store.enhanceDraft) return;
    const draft = store.enhanceDraft;
    const replaceNote = draft.some((b) => b.kind === 'ai' && b.applyMode === 'replace');
    const addition = draft
      .filter((b) => b.kind === 'ai' && !b.dismissed)
      .map((b) => b.text)
      .join('\n\n')
      .trim();
    if (!addition) {
      store.setEnhanceDraft(null);
      return;
    }
    const latest =
      useWorkspaceStore.getState().notes.find((n) => n.id === activeNote.id) ?? activeNote;
    pushUndoCheckpoint(latest.id, latest.title, latest.content);
    const [, metaSuggestion] = await Promise.all([
      store.saveSnapshot(
        latest.id,
        replaceNote ? 'Before replacing note with AI summary' : 'Before accepting AI output',
        { title: latest.title, content: latest.content }
      ),
      replaceNote
        ? fetchNoteMetaSuggestion(latest.id, addition)
        : Promise.resolve(null),
    ]);
    const base = latest.content.trimEnd();
    const nextContent = replaceNote
      ? `${addition}\n`
      : base
      ? `${base}\n\n${addition}\n`
      : `${addition}\n`;
    const metaPatch = replaceNote ? buildNoteMetaPatchFor(latest, metaSuggestion) : {};
    store.updateNote(latest.id, { content: nextContent, ...metaPatch }, true);
    store.setEnhanceDraft(null);
    showToast(
      replaceNote
        ? 'Replaced note with AI summary — previous version saved in Version History'
        : 'Merged AI output into note',
      () => handleUndo()
    );
  };

  const runRecipe = async (recipeId: string) => {
    const recipe = store.recipes.find((r) => r.id === recipeId);
    if (!recipe || !activeNote || recipeLoadingId) return;
    if (aiRevoked) {
      showToast(serviceBlockedMessage('ai'));
      return;
    }
    setRecipeLoadingId(recipeId);
    try {
      const res = await fetch('/api/ai/recipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: activeNote.id,
          recipe: { name: recipe.name, prompt: recipe.prompt },
          ...(activeChatModelId ? { model: activeChatModelId } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!res.ok || !data.text) {
        showToast(data.error || 'Recipe failed — ask your admin to check AI settings');
      } else {
        setRecipeOutput({ title: recipe.name, text: data.text });
      }
    } catch {
      showToast('Failed to reach /api/ai/recipe');
    } finally {
      setRecipeLoadingId(null);
    }
  };

  const handleDraftProposals = async () => {
    if (!activeNote || proposalLoading) return;
    if (aiRevoked) {
      showToast(serviceBlockedMessage('ai'));
      return;
    }
    setProposalLoading(true);
    try {
        const res = await fetch('/api/ai/proposals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            noteId: activeNote.id,
            ...(activeChatModelId ? { model: activeChatModelId } : {}),
          }),
        });
      const data = (await res.json().catch(() => ({}))) as { proposals?: ActionProposal[]; error?: string };
      if (!res.ok || !data.proposals) {
        showToast(data.error || 'Failed to draft proposals — ask your admin to check AI settings');
      } else {
        store.addProposals(data.proposals);
        showToast(`Drafted ${data.proposals.length} proposal(s)`);
      }
    } catch {
      showToast('Failed to reach /api/ai/proposals');
    } finally {
      setProposalLoading(false);
    }
  };

  const handleUploadTranscriptFile = async (file: File) => {
    if (!activeNote) return;
    setTranscriptUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/notes/${activeNote.id}/transcript`, {
        method: 'POST',
        body: form,
      });
      const data = (await res.json()) as { segments?: TranscriptSegment[]; error?: string };
      if (!res.ok || !data.segments) {
        showToast(data.error || 'Failed to import transcript');
      } else {
        store.addTranscriptSegments(activeNote.id, data.segments);
        showToast(`Imported ${data.segments.length} transcript segment(s)`);
      }
    } catch {
      showToast('Failed to upload transcript file');
    } finally {
      setTranscriptUploading(false);
    }
  };

  const handleTranscriptScroll = () => {
    const el = transcriptScrollRef.current;
    if (!el) return;
    transcriptStickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const handleAddManualTranscript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNote || !manualLine.trim()) return;
    try {
      const res = await fetch(`/api/notes/${activeNote.id}/transcript`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segments: [
            {
              speaker: manualSpeaker.trim() || 'Speaker',
              time: manualTime.trim() || '00:00',
              text: manualLine.trim(),
            },
          ],
        }),
      });
      const data = (await res.json()) as { segments?: TranscriptSegment[]; error?: string };
      if (!res.ok || !data.segments) {
        showToast(data.error || 'Failed to save transcript turn');
      } else {
        transcriptStickToBottomRef.current = true;
        store.addTranscriptSegments(activeNote.id, data.segments);
        setManualLine('');
      }
    } catch {
      showToast('Failed to save transcript turn');
    }
  };

  if (store.loading) {
    return <WorkspaceSkeleton />;
  }

  if (store.authRequired) {
    return (
      <AuthScreen
        darkMode={store.darkMode}
        onToggleDarkMode={store.toggleDarkMode}
        onLogin={store.authLogin}
        onRegister={store.authRegister}
        onCompleteOAuthMfa={store.authCompleteOAuthMfa}
        onForgotPassword={store.authForgotPassword}
        onToast={showToast}
      />
    );
  }

  if (!store.dbConnected) {
    return (
      <div className="h-full w-full flex items-center justify-center p-6 bg-paper-50 dark:bg-ink-950">
        <div className="max-w-md w-full r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 p-6 space-y-4">
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 font-semibold text-sm">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>Can&apos;t reach your workspace storage</span>
          </div>
          <p className="text-xs text-ink-600 dark:text-ink-400 leading-relaxed">
            {store.dbError || 'Could not reach PostgreSQL.'}
          </p>
          <pre className="p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 font-mono text-[11px] overflow-x-auto">
            docker compose up -d db
          </pre>
          <button
            onClick={() => store.hydrate()}
            className="h-8 px-3.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Connection</span>
          </button>
        </div>
      </div>
    );
  }

  const showDesktopSidebars = sidebarOpen;
  const showDesktopAssistant = assistantOpen;

  const enterFocusMode = () => {
    focusRestoreRef.current = { sidebar: sidebarOpen, assistant: assistantOpen };
    setFocusMode(true);
    setSidebarOpen(false);
    setAssistantOpen(false);
  };

  const exitFocusMode = () => {
    const previous = focusRestoreRef.current;
    focusRestoreRef.current = null;
    setFocusMode(false);
    setSidebarOpen(previous ? previous.sidebar : true);
    setAssistantOpen(previous ? previous.assistant : true);
  };

  const toggleFocusMode = () => {
    if (focusMode) exitFocusMode();
    else enterFocusMode();
  };

  // Leaving focus mode by opening one panel should only reveal that panel.
  const leaveFocusModeForPanel = () => {
    if (!focusMode) return;
    focusRestoreRef.current = null;
    setFocusMode(false);
  };

  const noteTypeOptions = [
    { value: 'Note', label: 'Note', icon: <FileText className="w-3.5 h-3.5" /> },
    { value: 'Meeting', label: 'Meeting', icon: <Users className="w-3.5 h-3.5" /> },
    { value: 'Spec', label: 'Spec', icon: <FileCode2 className="w-3.5 h-3.5" /> },
    { value: 'Research', label: 'Research', icon: <BookOpen className="w-3.5 h-3.5" /> },
    { value: 'Daily', label: 'Daily', icon: <CalendarDays className="w-3.5 h-3.5" /> },
    { value: 'Web Clip', label: 'Web Clip', icon: <Globe className="w-3.5 h-3.5" /> },
    { value: 'Person', label: 'Person', icon: <User className="w-3.5 h-3.5" /> },
    { value: 'Book', label: 'Book', icon: <BookMarked className="w-3.5 h-3.5" /> },
    { value: 'Project', label: 'Project', icon: <Briefcase className="w-3.5 h-3.5" /> },
  ];

  const transcriptionToggle = () => {
    if (transcriptionRevoked && !transcription.isRecording) {
      showToast(serviceBlockedMessage('transcription'));
      return;
    }
    if (!transcription.isRecording) {
      transcriptStickToBottomRef.current = true;
      setTranscriptOpen(true);
    }
    transcription.toggle();
  };

  const togglePrivacyLock = () => {
    if (!activeNote) return;
    const next = !activeNote.isPrivate;
    store.updateNote(activeNote.id, { isPrivate: next }, true);
    showToast(
      next
        ? 'Privacy lock enabled — hidden from AI & search'
        : 'Privacy lock removed'
    );
  };

  // Mobile note header: title, meta and tags. It is rendered inside the
  // editor's own scroll area on mobile so it scrolls away as you read.
  const mobileNoteHeader = activeNote ? (
    <div className="pt-3 pb-2">
      <textarea
        ref={mobileTitleRef}
        rows={1}
        value={activeNote.title}
        onChange={(e) => handleTypingEdit(activeNote.id, activeNote.title, activeNote.content, { title: e.target.value })}
        placeholder="Untitled note"
        aria-label="Note title"
        className="w-full text-xl font-semibold tracking-tight bg-transparent focus:outline-none resize-none overflow-hidden leading-snug"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-ink-500">
        <span>Updated {formatRelativeTime(activeNote.updatedAt)}</span>
        <span className="tabular-nums">{getWordCount(activeNote.content)} words</span>
        <CustomSelect
          value={activeNote.type}
          onChange={(v) => store.updateNote(activeNote.id, { type: v as NoteType }, true)}
          variant="pill"
          menuWidthClass="min-w-[160px]"
          ariaLabel="Note type"
          options={noteTypeOptions}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {(mobileTagsExpanded ? activeNote.tags : activeNote.tags.slice(0, 3)).map((t) => (
          <span key={t} className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[11px] bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
            #{t}
            <button
              aria-label={`Remove tag ${t}`}
              onClick={() => store.updateNote(activeNote.id, { tags: activeNote.tags.filter((x) => x !== t) }, true)}
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </span>
        ))}
        {!mobileTagsExpanded && activeNote.tags.length > 3 && (
          <button
            type="button"
            onClick={() => setMobileTagsExpanded(true)}
            className="r-tag px-2 py-0.5 text-[11px] font-medium bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-ink-600 dark:text-paper-300"
          >
            +{activeNote.tags.length - 3}
          </button>
        )}
        {mobileTagsExpanded && activeNote.tags.length > 3 && (
          <button
            type="button"
            onClick={() => setMobileTagsExpanded(false)}
            className="r-tag px-2 py-0.5 text-[11px] font-medium text-ink-500"
          >
            Show less
          </button>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const clean = newTag.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
            if (clean && !activeNote.tags.includes(clean)) {
              store.updateNote(activeNote.id, { tags: [...activeNote.tags, clean] }, true);
            }
            setNewTag('');
          }}
        >
          <input
            value={newTag}
            onChange={(e) => setNewTag(e.target.value)}
            placeholder="+ Add tag"
            aria-label="Add tag"
            className="w-20 h-6 px-1.5 text-[11px] bg-transparent focus:outline-none"
          />
        </form>
      </div>
    </div>
  ) : null;

  return (
    <div className="flex h-full w-full overflow-hidden relative">
      {(leftDrawer || aiDrawer) && (
        <div
          onClick={() => {
            setLeftDrawer(false);
            setAiDrawer(false);
          }}
          className="fixed inset-0 bg-black/40 z-30 xl:hidden animate-backdrop-in"
        />
      )}

      {/* LEFT SIDEBAR */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 shrink-0 flex flex-col bg-paper-100 dark:bg-ink-900 border-paper-200 dark:border-ink-800 overflow-hidden transition-[width,opacity,transform] duration-200 ease-out ${
          leftDrawer ? 'translate-x-0 w-56 border-r' : '-translate-x-full w-56'
        } ${
          showDesktopSidebars
            ? 'lg:translate-x-0 lg:w-56 lg:opacity-100 lg:border-r'
            : 'lg:translate-x-0 lg:w-0 lg:opacity-0 lg:border-r-0 lg:pointer-events-none'
        }`}
      >
        <div className="h-12 px-3 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-light.png"
              alt=""
              aria-hidden="true"
              className="w-7 h-7 object-contain dark:hidden"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-dark.png"
              alt=""
              aria-hidden="true"
              className="hidden dark:block w-7 h-7 object-contain"
            />
            <span className="font-semibold text-sm tracking-tight">Folio</span>
            <span className="r-tag text-[10px] font-medium px-1.5 py-0.5 bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-400">
              {store.saving ? 'Saving' : 'Synced'}
            </span>
          </div>
          <button onClick={() => setLeftDrawer(false)} className="lg:hidden p-1 r-control text-ink-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-2.5 space-y-1.5 shrink-0">
          <button
            disabled={creatingNote}
            aria-busy={creatingNote}
            onClick={async () => {
              if (creatingNote) return;
              setCreatingNote(true);
              const created = await store.createNote();
              setCreatingNote(false);
              setLeftDrawer(false);
              if (created) showToast('New note created');
              else showToast('Failed to create note');
            }}
            className="w-full flex items-center justify-center gap-1.5 h-8 px-2.5 r-control bg-ink-900 hover:bg-ink-800 dark:bg-paper-100 dark:hover:bg-paper-200 text-paper-50 dark:text-ink-950 text-xs font-medium disabled:opacity-60"
          >
            {creatingNote ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>New Note</span>
          </button>
          <button
            onClick={() => setPaletteOpen(true)}
            className="w-full flex items-center justify-between h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-xs text-ink-500"
          >
            <span className="flex items-center gap-2">
              <Search className="w-3.5 h-3.5" />
              <span>Quick search...</span>
            </span>
            <kbd className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800">⌘K</kbd>
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-1 space-y-4">
          <div className="space-y-0.5">
            {([
              ['daily', 'Daily Note', CalendarDays, 'Today'],
              ['calendar', 'Calendar', Calendar, store.calendarEvents.length],
              ['database', 'Database', Table2, activeNotes.length],
              ['all', 'All Notes', FileText, activeNotes.length],
              ['pinned', 'Pinned', Pin, activeNotes.filter((n) => n.pinned).length],
              ['tasks', 'Action Items', CheckSquare, openTasksTotal],
              ['transcripts', 'Transcripts', Mic, activeNotes.filter((n) => n.hasTranscript || n.transcript.length > 0).length],
              ['graph', 'Knowledge Graph', GitFork, totalLinks],
              ['whiteboard', 'Whiteboard', LayoutGrid, activeNotes.length],
              ['study', 'Study Mode', GraduationCap, ''],
              ['archive', 'Archive', Archive, store.notes.filter((n) => n.archived).length],
              ['trash', 'Trash', Trash2, store.trashNotes.length],
            ] as const)
              .filter(([v]) => !(v === 'study' && studyRevoked))
              .map(([v, label, Icon, count]) => {
              const active = store.view === v && !store.activeTag;
              return (
                <button
                  key={v}
                  onClick={() => {
                    if (v === 'daily') void store.openOrCreateDailyNote();
                    else store.setView(v);
                    setLeftDrawer(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 r-control text-xs font-medium ${
                    active
                      ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                      : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </span>
                  <span className="tabular-nums text-[11px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div>
            <div className="flex items-center justify-between px-2.5 mb-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">Smart Folders</span>
            </div>
            <div className="space-y-0.5">
              {([
                ['smart:recent', 'Recent (7d)', Clock, activeNotes.filter((n) => Date.now() - n.updatedAt <= 7 * 86400 * 1000).length],
                ['smart:meetings', 'Meetings', Users, activeNotes.filter((n) => n.type === 'Meeting' || n.hasTranscript || n.transcript.length > 0).length],
                ['smart:tasks', 'Has Open Tasks', ListTodo, activeNotes.filter((n) => extractTasks(n.content).some((t) => !t.done)).length],
                ['smart:clips', 'Web Clips', Globe, activeNotes.filter((n) => n.type === 'Web Clip').length],
                ['smart:private', 'Private / Locked', Lock, activeNotes.filter((n) => n.isPrivate).length],
              ] as const).map(([v, label, Icon, count]) => {
                const active = store.view === v && !store.activeTag;
                return (
                  <button
                    key={v}
                    onClick={() => {
                      store.setView(v);
                      setLeftDrawer(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 r-control text-xs font-medium ${
                      active
                        ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                        : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="tabular-nums text-[11px] opacity-70">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between px-2.5 mb-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">Notebooks</span>
              <Tooltip label="New notebook" align="right">
                <button
                  onClick={() => {
                    if (addingNotebook && !notebookMoveTargetId) {
                      setAddingNotebook(false);
                    } else {
                      openNewNotebookForm(null);
                    }
                  }}
                  className="p-0.5 r-tag text-ink-500 hover:text-ink-900 dark:hover:text-paper-100"
                  aria-label="New notebook"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>
            {addingNotebook && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = newNotebookName.trim();
                  if (!clean || savingNotebook) return;
                  // A notebook is a folder: when a note is open and the user did
                  // not explicitly ask to move it, ask move-vs-new-note instead
                  // of silently jumping into the new notebook.
                  const openNote = activeNote;
                  const explicitMoveId = notebookMoveTargetId;
                  const alreadyExists = store.notebooks.some(
                    (nb) => nb.name.toLowerCase() === clean.toLowerCase()
                  );
                  const shouldPrompt = Boolean(openNote) && !explicitMoveId && !alreadyExists;
                  setSavingNotebook(true);
                  const res = await store.addNotebook(clean, {
                    switchToView: !shouldPrompt,
                    ...(explicitMoveId ? { moveNoteId: explicitMoveId } : {}),
                  });
                  setSavingNotebook(false);
                  if (res.ok && res.notebook) {
                    setNewNotebookName('');
                    setAddingNotebook(false);
                    setNotebookMoveTargetId(null);
                    if (window.innerWidth < 1024) setLeftDrawer(false);
                    if (shouldPrompt && openNote) {
                      setNotebookPrompt({
                        notebook: res.notebook,
                        noteId: openNote.id,
                        noteTitle: openNote.title || 'Untitled note',
                      });
                    } else {
                      showToast(
                        alreadyExists
                          ? `Notebook "${res.notebook.name}" already exists`
                          : `Created notebook "${res.notebook.name}"`
                      );
                    }
                  } else {
                    showToast(res.error || 'Could not create notebook');
                  }
                }}
                className="px-2 mb-1.5 space-y-1 animate-panel-in"
              >
                <div className="flex gap-1">
                  <input
                    ref={newNotebookInputRef}
                    autoFocus
                    value={newNotebookName}
                    onChange={(e) => setNewNotebookName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setAddingNotebook(false);
                        setNotebookMoveTargetId(null);
                      }
                    }}
                    placeholder="Notebook name..."
                    aria-label="Notebook name"
                    className="flex-1 min-w-0 h-7 px-2 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={savingNotebook}
                    aria-busy={savingNotebook}
                    className="h-7 px-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-[11px] inline-flex items-center gap-1 disabled:opacity-60"
                  >
                    {savingNotebook ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : notebookMoveTargetId ? (
                      'Add & Move'
                    ) : (
                      'Add'
                    )}
                  </button>
                </div>
                {notebookMoveTargetId && (
                  <p className="text-[10px] text-ink-500 px-0.5">
                    The open note will be moved into this notebook.
                  </p>
                )}
              </form>
            )}
            <div className="space-y-0.5">
              {store.notebooks.length === 0 && (
                <div className="px-2.5 py-1 text-[11px] text-ink-400">No notebooks yet</div>
              )}
              {store.notebooks.map((nb) => {
                const v = `folder:${nb.name}` as const;
                const active = store.view === v;
                const isRenaming = renamingNotebookId === nb.id;
                if (isRenaming) {
                  return (
                    <div key={nb.id} className="px-1 py-0.5">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void commitRenameNotebook(nb.id);
                        }}
                      >
                        <input
                          ref={renameNotebookInputRef}
                          value={renameNotebookDraft}
                          onChange={(e) => setRenameNotebookDraft(e.target.value)}
                          onBlur={() => void commitRenameNotebook(nb.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setRenamingNotebookId(null);
                              setRenameNotebookDraft('');
                            }
                          }}
                          aria-label="Rename notebook"
                          className="w-full h-7 px-2 r-control text-xs bg-white dark:bg-ink-950 border border-accent-600 focus:outline-none"
                        />
                      </form>
                    </div>
                  );
                }
                return (
                  <div
                    key={nb.id}
                    {...dropTargetProps(nb.name)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        items: [
                          {
                            id: 'open-nb',
                            label: 'Open Notebook',
                            icon: <Folder className="w-3.5 h-3.5" />,
                            onClick: () => store.setView(v),
                          },
                          {
                            id: 'new-in-nb',
                            label: 'New Note Here',
                            icon: <Plus className="w-3.5 h-3.5" />,
                            onClick: async () => {
                              store.setView(v);
                              const created = await store.createNote({ folder: nb.name });
                              if (created) showToast(`Created note in ${nb.name}`);
                              else showToast('Failed to create note');
                            },
                          },
                          {
                            id: 'rename-nb',
                            label: 'Rename Notebook',
                            icon: <Pencil className="w-3.5 h-3.5" />,
                            onClick: () => startRenameNotebook(nb),
                          },
                          {
                            id: 'delete-nb',
                            label: 'Delete Notebook',
                            icon: <Trash2 className="w-3.5 h-3.5" />,
                            danger: true,
                            dividerBefore: true,
                            onClick: () => requestDeleteNotebook(nb),
                          },
                        ],
                      });
                    }}
                    className="group flex items-center gap-0.5"
                  >
                    <button
                      onClick={() => {
                        store.setView(v);
                        setLeftDrawer(false);
                      }}
                      className={`flex-1 min-w-0 flex items-center justify-between px-2.5 py-1.5 r-control text-xs font-medium transition-colors ${
                        active
                          ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                          : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                      } ${dropTargetClass(nb.name)}`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Folder className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{nb.name}</span>
                      </span>
                      <span className="tabular-nums text-[11px] opacity-70">
                        {countNotesInNotebook(activeNotes, nb)}
                      </span>
                    </button>
                    <button
                      onClick={() => startRenameNotebook(nb)}
                      className="opacity-0 group-hover:opacity-100 p-1 r-tag text-ink-400 hover:text-ink-700 dark:hover:text-paper-100"
                      title={`Rename ${nb.name}`}
                      aria-label={`Rename notebook ${nb.name}`}
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => requestDeleteNotebook(nb)}
                      className="opacity-0 group-hover:opacity-100 p-1 r-tag text-ink-400 hover:text-red-600"
                      title={`Delete ${nb.name}`}
                      aria-label={`Delete notebook ${nb.name}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
              <button
                {...dropTargetProps('Unfiled')}
                onClick={() => {
                  store.setView('unfiled');
                  setLeftDrawer(false);
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 r-control text-xs font-medium transition-colors ${
                  store.view === 'unfiled'
                    ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                    : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                } ${dropTargetClass('Unfiled')}`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Folder className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Unfiled</span>
                </span>
                <span className="tabular-nums text-[11px] opacity-70">
                  {activeNotes.filter(isNoteUnfiled).length}
                </span>
              </button>
            </div>
          </div>

          {allTags.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-2.5 mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">Tags</span>
                {store.activeTag && (
                  <button onClick={() => store.setActiveTag(null)} className="text-[11px] text-accent-600 dark:text-emerald-400 hover:underline">
                    Clear
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5 px-2">
                {allTags.map((tag) =>
                  renamingTag === tag ? (
                    <form
                      key={tag}
                      className="flex items-center"
                      onSubmit={(e) => {
                        e.preventDefault();
                        renameTagEverywhere(tag, renameTagDraft);
                      }}
                    >
                      <input
                        ref={renameTagInputRef}
                        value={renameTagDraft}
                        onChange={(e) => setRenameTagDraft(e.target.value)}
                        onBlur={() => {
                          if (renameTagCancelledRef.current) {
                            renameTagCancelledRef.current = false;
                            return;
                          }
                          renameTagEverywhere(tag, renameTagDraft);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            renameTagCancelledRef.current = true;
                            setRenamingTag(null);
                          }
                        }}
                        aria-label="Rename tag"
                        className="h-6 w-28 px-1.5 r-tag text-[11px] bg-white dark:bg-ink-950 border border-accent-600 focus:outline-none"
                      />
                    </form>
                  ) : (
                    <button
                      key={tag}
                      onClick={() => store.setActiveTag(store.activeTag === tag ? null : tag)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, items: tagMenuItems(tag) });
                      }}
                      className={`r-tag px-2 py-0.5 text-[11px] font-medium border ${
                        store.activeTag === tag
                          ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 border-transparent'
                          : 'bg-paper-50 dark:bg-ink-950 text-ink-600 dark:text-ink-400 border-paper-200 dark:border-ink-800'
                      }`}
                    >
                      #{tag}
                    </button>
                  )
                )}
              </div>
            </div>
          )}
        </nav>

        <div className="p-2.5 border-t border-paper-200 dark:border-ink-800 space-y-2 shrink-0">
          {store.user?.isAdmin && (
            <Link
              href="/admin"
              className="w-full px-2.5 py-1.5 r-control text-xs font-medium text-accent-700 dark:text-emerald-300 bg-accent-50/70 dark:bg-accent-900/30 hover:bg-accent-50 dark:hover:bg-accent-900/50 border border-accent-600/20 flex items-center justify-between transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Admin Console</span>
              </span>
              <span className="text-[10px] uppercase tracking-wide opacity-75 shrink-0">
                {store.user.role}
              </span>
            </Link>
          )}
          <div className="flex items-center justify-between gap-1">
            <button
              onClick={() => openSettings('recipes')}
              className="flex items-center gap-1.5 px-2 py-1.5 r-control text-xs font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-200 dark:hover:bg-ink-800 shrink-0"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Settings</span>
            </button>
            <div className="flex items-center gap-0.5 shrink-0">
            <Tooltip label={store.darkMode ? 'Light mode' : 'Dark mode'} side="top">
              <button onClick={store.toggleDarkMode} className="p-1.5 r-control text-ink-600 dark:text-ink-400 hover:bg-paper-200 dark:hover:bg-ink-800" aria-label="Toggle theme">
                {store.darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            </Tooltip>
            <Tooltip
              label={
                importsRevoked ? serviceBlockedMessage('imports') : 'Clip web page'
              }
              side="top"
            >
              <button
                onClick={() => {
                  if (importsRevoked) {
                    showToast(serviceBlockedMessage('imports'));
                    return;
                  }
                  setClipModalOpen(true);
                }}
                disabled={importsRevoked}
                className="p-1.5 r-control text-ink-600 dark:text-ink-400 hover:bg-paper-200 dark:hover:bg-ink-800 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                aria-label="Clip web page"
              >
                <Globe className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
            <Tooltip label={importsRevoked ? 'Import & export (imports disabled)' : 'Import & export'} side="top">
              <button
                onClick={() => setImportExportOpen(true)}
                className="p-1.5 r-control text-ink-600 dark:text-ink-400 hover:bg-paper-200 dark:hover:bg-ink-800"
                aria-label="Import and export"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
            <Tooltip label={store.user ? `Account (${store.user.name})` : 'Account'} side="top" align="right">
              <button
                onClick={() => setAccountModalOpen(true)}
                className="p-1.5 r-control text-ink-600 dark:text-ink-400 hover:bg-paper-200 dark:hover:bg-ink-800"
                aria-label="Workspace account"
              >
                <User className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
            </div>
          </div>
        </div>
      </aside>

      {/* MOBILE NOTE LIST BACKDROP */}
      {mobileListOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setMobileListOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* MIDDLE NOTE LIST */}
      <section
        aria-label="Note list"
        className={`flex fixed md:static inset-y-0 left-0 z-40 md:z-auto shrink-0 flex-col bg-paper-50 dark:bg-ink-950 border-paper-200 dark:border-ink-800 overflow-hidden transition-transform md:transition-[width,opacity] duration-200 ease-out w-64 ${
          mobileListOpen ? 'translate-x-0 shadow-2xl md:shadow-none' : '-translate-x-full md:translate-x-0'
        } ${
          showDesktopSidebars
            ? 'md:opacity-100 md:border-r'
            : 'md:w-0 md:opacity-0 md:border-r-0 md:pointer-events-none'
        }`}
      >
        <div className="h-12 px-3.5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <h2 className="text-sm font-semibold tracking-tight truncate">
            {getViewDisplayTitle(store.view)}
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setMobileListOpen(false)}
              aria-label="Close note list"
              className="md:hidden p-1 r-control text-ink-500 hover:bg-paper-200 dark:hover:bg-ink-800"
            >
              <X className="w-3.5 h-3.5" />
            </button>
            <CustomSelect
              value={store.sortBy}
              onChange={(v) => store.setSortBy(v as 'updated' | 'created' | 'title')}
              variant="ghost"
              align="right"
              menuWidthClass="min-w-[144px]"
              leadingIcon={<ArrowUpDown className="w-3 h-3" />}
              ariaLabel="Sort notes"
              options={[
                { value: 'updated', label: 'Recent' },
                { value: 'created', label: 'Created' },
                { value: 'title', label: 'Title A–Z' },
              ]}
            />
          </div>
        </div>

        <div className="p-2.5 border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={store.searchQuery}
              onChange={(e) => store.setSearchQuery(e.target.value)}
              placeholder="Filter notes..."
              className="w-full h-8 pl-8 pr-3 r-control text-xs bg-paper-100 dark:bg-ink-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {store.view === 'trash' ? (
            store.trashNotes.length === 0 ? (
              <div className="p-4 text-center text-xs text-ink-400 space-y-1.5">
                <Trash2 className="w-6 h-6 mx-auto stroke-1" />
                <p>Trash is empty.</p>
                <p className="text-[11px]">Deleted notes stay here for 30 days and can be restored.</p>
              </div>
            ) : (
              store.trashNotes.map((item) => (
                <div
                  key={item.id}
                  data-testid="trash-row"
                  className="p-2.5 r-control border border-transparent hover:bg-paper-100/80 dark:hover:bg-ink-900/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold line-clamp-1">
                        {item.displayTitle}
                        {item.isEmpty && (
                          <span className="ml-1.5 px-1 py-0.5 r-tag text-[9px] font-medium bg-paper-100 dark:bg-ink-800 text-ink-500">
                            Empty note
                          </span>
                        )}
                      </div>
                      {item.preview && (
                        <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400 line-clamp-2">
                          {item.preview}
                        </p>
                      )}
                      <div className="mt-1.5 text-[10px] text-ink-400">
                        Deleted {formatRelativeTime(item.deletedAt)}
                        {item.wordCount > 0 ? ` · ${item.wordCount} words` : ''}
                        {item.deletedVia === 'agent' ? ' · by AI assistant' : ''}
                      </div>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await store.restoreTrashNote(item.id);
                        if (res.ok) showToast(`Restored "${item.displayTitle}"`);
                        else showToast(res.error || 'Could not restore the note.');
                      }}
                      className="h-6 px-2 r-control text-[10px] font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90 inline-flex items-center gap-1"
                    >
                      <ArchiveRestore className="w-3 h-3" />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          title: 'Delete forever?',
                          description: `Permanently delete "${item.displayTitle}"? This cannot be undone.`,
                          confirmLabel: 'Delete forever',
                          danger: true,
                          onConfirm: async () => {
                            setConfirmState(null);
                            const ok = await store.deleteTrashNote(item.id);
                            showToast(ok ? 'Deleted permanently' : 'Could not delete the note.');
                          },
                        })
                      }
                      className="h-6 px-2 r-control text-[10px] font-medium border border-paper-300 dark:border-ink-700 text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete forever
                    </button>
                  </div>
                </div>
              ))
            )
          ) : filteredNotes.length === 0 ? (
            <div className="p-4 text-center text-xs text-ink-400 space-y-2">
              <p>No notes in this view yet.</p>
              <button
                onClick={() => store.createNote()}
                className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 text-ink-700 dark:text-paper-200 text-[11px] font-medium"
              >
                Create Note
              </button>
            </div>
          ) : (
            paginatedNotes.map((note) => {
              const selected = note.id === store.activeNoteId && !['tasks', 'graph', 'calendar', 'database'].includes(store.view);
              const openCount = extractTasks(note.content).filter((t) => !t.done).length;
              return (
                <div
                  key={note.id}
                  draggable
                  onDragStart={(e) => handleNoteDragStart(e, note)}
                  onDragEnd={handleNoteDragEnd}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openNoteMenuAt(e.clientX, e.clientY, note);
                  }}
                  className={`group relative ${draggingNoteId === note.id ? 'opacity-50' : ''}`}
                >
                <button
                  type="button"
                  draggable
                  onClick={() => {
                    // Swallow the click some browsers fire right after a drag.
                    if (Date.now() < suppressClickUntilRef.current) return;
                    openNoteFromList(note);
                  }}
                  className={`w-full text-left p-2.5 r-control border transition-colors ${
                    selected
                      ? 'bg-white dark:bg-ink-900 border-paper-300 dark:border-ink-700 shadow-sm'
                      : 'border-transparent hover:bg-paper-100/80 dark:hover:bg-ink-900/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 max-lg:pr-6">
                    <div className="text-xs font-semibold line-clamp-1">{note.title || 'Untitled note'}</div>
                    {note.pinned && <Pin className="w-3 h-3 text-ink-500 shrink-0" />}
                  </div>
                  <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400 line-clamp-2">
                    {noteCardPreview({ title: note.title, content: note.content, transcriptCount: note.transcript?.length ?? 0, hasAudio: note.hasAudio })}
                  </p>
                  <div className="mt-2 flex items-center justify-between text-[10px] text-ink-400">
                    <span className="tabular-nums">{formatRelativeTime(note.updatedAt)} · {note.type}</span>
                    {openCount > 0 && (
                      <span className="r-tag px-1.5 py-0.5 bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-200">
                        {openCount} tasks
                      </span>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  data-no-drag
                  aria-label={`Actions for ${note.title || 'Untitled note'}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const r = e.currentTarget.getBoundingClientRect();
                    openNoteMenuAt(r.right - 8, r.bottom + 4, note);
                  }}
                  className="absolute right-1 top-1 p-1 r-tag text-ink-500 dark:text-ink-400 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-lg:opacity-100"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
                </div>
              );
            })
          )}
        </div>

        {filteredNotes.length > 0 && (
          <div className="h-10 px-3 border-t border-paper-200 dark:border-ink-800 flex items-center justify-between text-[11px] text-ink-500 shrink-0">
            <span className="tabular-nums">
              {(safeNotePage - 1) * NOTES_PER_PAGE + 1}–{Math.min(safeNotePage * NOTES_PER_PAGE, filteredNotes.length)} of {filteredNotes.length}
            </span>
            {totalNotePages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safeNotePage <= 1}
                  onClick={() => setNotePage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                  className="h-6 w-6 flex items-center justify-center r-control border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-35"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 tabular-nums font-medium">
                  {safeNotePage}/{totalNotePages}
                </span>
                <button
                  type="button"
                  disabled={safeNotePage >= totalNotePages}
                  onClick={() => setNotePage((p) => Math.min(totalNotePages, p + 1))}
                  aria-label="Next page"
                  className="h-6 w-6 flex items-center justify-center r-control border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-35"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* MAIN CANVAS */}
      <main className="flex-1 min-w-0 flex flex-col bg-white dark:bg-ink-950">
        {/* ROW 1: TOP HEADER BAR */}
        <header className="h-12 px-3 sm:px-4 flex items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Tooltip label={showDesktopSidebars ? 'Hide sidebar' : 'Show sidebar'} align="left">
              <button
                onClick={() => {
                  if (window.innerWidth < 1024) setLeftDrawer(true);
                  else {
                    leaveFocusModeForPanel();
                    setSidebarOpen((v) => !v);
                  }
                }}
                className="p-1.5 r-control text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800"
                aria-label="Toggle sidebar"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            </Tooltip>
            <button
              type="button"
              onClick={() => setMobileListOpen((v) => !v)}
              className="md:hidden p-1.5 r-control text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800"
              aria-label="Open note list"
              aria-expanded={mobileListOpen}
            >
              <Menu className="w-4 h-4" />
            </button>
            {!['tasks', 'graph', 'calendar', 'database', 'whiteboard', 'study'].includes(store.view) && (
              <div className="min-w-0 flex-1 md:flex-none md:max-w-[190px] overflow-hidden">
                  <CustomSelect
                    value={
                      store.view === 'all'
                        ? '__all__'
                        : store.view === 'unfiled'
                        ? 'Unfiled'
                        : store.view.startsWith('folder:')
                        ? store.view.slice('folder:'.length)
                        : activeNote?.folder || '__all__'
                    }
                    onChange={(v) => {
                      store.setView(
                        v === '__all__'
                          ? 'all'
                          : v === 'Unfiled'
                          ? 'unfiled'
                          : (`folder:${v}` as WorkspaceView)
                      );
                      setLeftDrawer(false);
                    }}
                    variant="ghost"
                    fullWidth
                    leadingIcon={
                      store.view === 'all' ||
                      (store.view !== 'unfiled' && !store.view.startsWith('folder:') && !activeNote?.folder) ? (
                        <FileText className="w-3.5 h-3.5" />
                      ) : (
                        <Folder className="w-3.5 h-3.5" />
                      )
                    }
                    menuWidthClass="min-w-[192px]"
                    ariaLabel="Switch notebook"
                    options={[
                      {
                        value: '__all__',
                        label: 'All Notes',
                        icon: <FileText className="w-3.5 h-3.5" />,
                        badge: String(activeNotes.length),
                      },
                      {
                        value: 'Unfiled',
                        label: 'Unfiled',
                        icon: <Folder className="w-3.5 h-3.5" />,
                        badge: String(activeNotes.filter(isNoteUnfiled).length),
                      },
                      ...store.notebooks.map((nb) => ({
                        value: nb.name,
                        label: nb.name,
                        icon: <Folder className="w-3.5 h-3.5" />,
                        badge: String(countNotesInNotebook(activeNotes, nb)),
                      })),
                    ]}
                    footerAction={{
                      label: 'New Notebook',
                      icon: <FolderPlus className="w-3.5 h-3.5" />,
                      onClick: () => {
                        openNewNotebookForm(null);
                      },
                    }}
                  />
              </div>
            )}
            {store.view === 'study' && (
              <div className="min-w-0 flex-1 md:flex-none md:max-w-[260px] overflow-hidden">
                <CustomSelect
                  value={studyNoteId}
                  onChange={(v) => setStudyNoteId(v)}
                  variant="ghost"
                  fullWidth
                  leadingIcon={<BookOpen className="w-3.5 h-3.5" />}
                  menuWidthClass="min-w-[220px]"
                  ariaLabel="Study source note"
                  placeholder="Choose a note..."
                  options={store.notes
                    .filter((n) => !n.archived && !n.isPrivate)
                    .map((n) => ({
                      value: n.id,
                      label: n.title || 'Untitled',
                    }))}
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeNote && !['tasks', 'graph', 'calendar', 'database', 'whiteboard', 'study'].includes(store.view) && (
              <>
                <Tooltip
                  label={
                    transcription.isRecording
                      ? 'Stop transcription'
                      : transcriptionRevoked
                      ? serviceBlockedMessage('transcription')
                      : activeNote?.isPrivate
                      ? 'Unlock this note before starting live transcription'
                      : 'Live voice transcription'
                  }
                >
                  <button
                    disabled={
                      (Boolean(activeNote?.isPrivate) || transcriptionRevoked) && !transcription.isRecording
                    }
                    onClick={transcriptionToggle}
                    className={`${transcription.isRecording ? 'flex' : 'hidden md:flex'} h-8 px-2.5 r-control border text-xs font-medium items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      transcription.isRecording
                        ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-800 text-red-700 dark:text-red-300'
                        : 'bg-white dark:bg-ink-900 border-paper-200 dark:border-ink-800 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                  >
                  {transcription.isRecording ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span className="font-mono tabular-nums">{transcription.elapsedFormatted}</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      <span className="hidden md:inline">Transcribe</span>
                    </>
                  )}
                  </button>
                </Tooltip>

                <Tooltip label={transcriptOpen ? 'Hide transcript' : 'Speaker transcript'}>
                  <button
                    onClick={() => setTranscriptOpen((v) => !v)}
                    className={`hidden md:flex p-1.5 r-control transition-colors ${
                      transcriptOpen
                        ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                        : 'text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                    aria-label="Speaker transcript"
                  >
                    <AudioLines className="w-4 h-4" />
                  </button>
                </Tooltip>

                <Tooltip
                  label={
                    activeNote.isPrivate
                      ? 'Private lock ON (hidden from AI & search)'
                      : 'Lock note from AI & search'
                  }
                >
                  <button
                    onClick={togglePrivacyLock}
                    className={`hidden md:flex p-1.5 r-control transition-colors ${
                      activeNote.isPrivate
                        ? 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50'
                        : 'text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                    aria-label={activeNote.isPrivate ? 'Unlock note' : 'Lock note from AI'}
                  >
                    {activeNote.isPrivate ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
                  </button>
                </Tooltip>

                <Tooltip label={activeNote.pinned ? 'Unpin note' : 'Pin note'}>
                  <button
                    onClick={() => store.updateNote(activeNote.id, { pinned: !activeNote.pinned }, true)}
                    className={`hidden md:flex p-1.5 r-control transition-colors ${
                      activeNote.pinned
                        ? 'text-accent-600 bg-accent-50 dark:bg-accent-900/40'
                        : 'text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                    aria-label={activeNote.pinned ? 'Unpin note' : 'Pin note'}
                  >
                    <Pin className="w-4 h-4" />
                  </button>
                </Tooltip>

                <Tooltip label={focusMode ? 'Exit focus mode' : 'Focus mode'}>
                  <button
                    onClick={toggleFocusMode}
                    className={`hidden md:flex p-1.5 r-control transition-colors ${
                      focusMode
                        ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                        : 'text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                    aria-label={focusMode ? 'Exit focus mode' : 'Focus mode'}
                  >
                    {focusMode ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                  </button>
                </Tooltip>

                <DropdownMenu
                  ariaLabel="More note actions"
                  trigger={
                    <span
                      className="inline-flex p-1.5 r-control text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800 cursor-pointer"
                      title="More actions"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </span>
                  }
                  items={[
                    // Mobile-only: the header collapses these into the overflow menu.
                    ...(isMobile
                      ? ([
                          {
                            id: 'mobile-transcribe',
                            label: transcription.isRecording
                              ? `Stop transcription (${transcription.elapsedFormatted})`
                              : 'Start live transcription',
                            icon: transcription.isRecording ? (
                              <Square className="w-3.5 h-3.5 fill-current" />
                            ) : (
                              <Mic className="w-3.5 h-3.5" />
                            ),
                            disabled:
                              (Boolean(activeNote.isPrivate) || transcriptionRevoked) &&
                              !transcription.isRecording,
                            onClick: transcriptionToggle,
                          },
                          {
                            id: 'mobile-transcript',
                            label: transcriptOpen ? 'Hide speaker transcript' : 'Show speaker transcript',
                            icon: <AudioLines className="w-3.5 h-3.5" />,
                            selected: transcriptOpen,
                            onClick: () => setTranscriptOpen((v) => !v),
                          },
                          {
                            id: 'mobile-privacy',
                            label: activeNote.isPrivate
                              ? 'Remove privacy lock'
                              : 'Lock note from AI & search',
                            icon: activeNote.isPrivate ? (
                              <Lock className="w-3.5 h-3.5" />
                            ) : (
                              <Unlock className="w-3.5 h-3.5" />
                            ),
                            selected: activeNote.isPrivate,
                            onClick: togglePrivacyLock,
                          },
                          {
                            id: 'mobile-pin',
                            label: activeNote.pinned ? 'Unpin note' : 'Pin note',
                            icon: <Pin className="w-3.5 h-3.5" />,
                            selected: activeNote.pinned,
                            onClick: () =>
                              store.updateNote(activeNote.id, { pinned: !activeNote.pinned }, true),
                          },
                        ] satisfies DropdownMenuItem[])
                      : []),
                    {
                      id: 'history',
                      label: 'Version History',
                      icon: <History className="w-3.5 h-3.5" />,
                      onClick: () => setHistoryOpen(true),
                    },
                    {
                      id: 'duplicate',
                      label: 'Duplicate Note',
                      icon: <Copy className="w-3.5 h-3.5" />,
                      onClick: async () => {
                        const copy = await store.createNote({
                          title: `${activeNote.title || 'Untitled'} (Copy)`,
                          folder: activeNote.folder,
                          type: activeNote.type,
                          content: activeNote.content,
                          tags: [...activeNote.tags],
                          properties: { ...activeNote.properties },
                        });
                        if (copy) showToast('Duplicated note');
                      },
                    },
                    {
                      id: 'move',
                      label: 'Move to',
                      icon: <FolderInput className="w-3.5 h-3.5" />,
                      submenu: moveToSubmenu(activeNote),
                    },
                    {
                      id: 'share-link',
                      label: activeNote.shareToken ? 'Copy Public Share Link' : 'Create Public Share Link',
                      description: sharingRevoked ? 'Sharing disabled for your account' : undefined,
                      icon: <Share2 className="w-3.5 h-3.5" />,
                      disabled: sharingRevoked,
                      onClick: () => void handleShareNote(false),
                    },
                    {
                      id: 'share-email',
                      label: 'Email Share Link…',
                      description: sharingRevoked ? 'Sharing disabled for your account' : undefined,
                      icon: <Mail className="w-3.5 h-3.5" />,
                      disabled: sharingRevoked,
                      onClick: () => setEmailShareNoteId(activeNote.id),
                    },
                    ...(activeNote.shareToken
                      ? [
                          {
                            id: 'revoke-share',
                            label: 'Revoke Share Link',
                            icon: <Lock className="w-3.5 h-3.5" />,
                            onClick: () => void handleShareNote(true),
                          },
                        ]
                      : []),
                    {
                      id: 'export',
                      label: 'Export Markdown',
                      icon: <FileDown className="w-3.5 h-3.5" />,
                      shortcut: '.md',
                      onClick: () => exportNoteMd(activeNote),
                    },
                    {
                      id: 'print-pdf',
                      label: 'Print / Save as PDF',
                      icon: <Printer className="w-3.5 h-3.5" />,
                      onClick: () => window.print(),
                    },
                    {
                      id: 'archive',
                      label: activeNote.archived ? 'Unarchive Note' : 'Archive Note',
                      icon: activeNote.archived ? (
                        <ArchiveRestore className="w-3.5 h-3.5" />
                      ) : (
                        <Archive className="w-3.5 h-3.5" />
                      ),
                      onClick: () => toggleArchiveWithUndo(activeNote),
                    },
                    {
                      id: 'delete',
                      label: 'Move to Trash',
                      icon: <Trash2 className="w-3.5 h-3.5" />,
                      danger: true,
                      dividerBefore: true,
                      onClick: () => requestDeleteNote(activeNote),
                    },
                  ]}
                />
              </>
            )}

            <Tooltip label={showDesktopAssistant ? 'Hide Assistant' : 'Show Assistant'} align="right">
              <button
                onClick={() => {
                  if (window.innerWidth < 1280) setAiDrawer(true);
                  else {
                    leaveFocusModeForPanel();
                    setAssistantOpen((v) => !v);
                  }
                }}
                className="p-1.5 r-control text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800"
                aria-label={showDesktopAssistant ? 'Hide Assistant' : 'Show Assistant'}
                aria-expanded={showDesktopAssistant}
              >
                <PanelLeft className="w-4 h-4 -scale-x-100" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </header>

        {/* ROW 2: EDITOR SHORTCUTS & QUICK AI TOOLBAR */}
        {!['graph', 'tasks', 'calendar', 'database', 'whiteboard', 'study'].includes(store.view) && activeNote && (
          <>
            <EditorToolbar
              canUndo={canUndo}
              canRedo={canRedo}
              aiBusyAction={aiBusyAction}
              uploadingAttachment={uploadingAttachment}
              disabled={aiRevoked}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onFormat={applyFormat}
              recipes={store.recipes}
              onAiAction={handleQuickAiAction}
              onUploadAttachment={() => attachmentInputRef.current?.click()}
              onCreateFlashcard={studyRevoked ? undefined : () => void handleCreateFlashcardFromSelection()}
            />
            <input
              ref={attachmentInputRef}
              type="file"
              accept="image/*,.pdf,.txt,.md,.csv,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadAttachmentFile(file);
                e.target.value = '';
              }}
            />
            <input
              ref={replaceImageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="Replace image file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadAttachmentFile(file);
                else replaceImagePosRef.current = null;
                e.target.value = '';
              }}
            />
          </>
        )}

        {/* LIVE RECORDING INTERIM BAR */}
        {transcription.isRecording && (
          <div
            className={`px-4 py-2 border-b flex items-center justify-between gap-3 text-xs shrink-0 animate-panel-in ${
              transcription.geminiStatus === 'reconnecting'
                ? 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900'
                : transcription.geminiStatus === 'error'
                ? 'bg-red-100/90 dark:bg-red-950/50 border-red-300 dark:border-red-800'
                : 'bg-red-50/80 dark:bg-red-950/30 border-red-200 dark:border-red-900'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  transcription.geminiStatus === 'reconnecting'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-red-600'
                }`}
              />
              <span
                className={`font-medium shrink-0 ${
                  transcription.geminiStatus === 'reconnecting'
                    ? 'text-amber-800 dark:text-amber-200'
                    : 'text-red-800 dark:text-red-200'
                }`}
              >
                {transcription.mode === 'speech' ? 'Transcribing' : 'Capturing meeting audio'} ({transcription.elapsedFormatted})
              </span>
              {transcription.geminiStatus === 'reconnecting' && (
                <span className="text-amber-700 dark:text-amber-300 truncate">
                  Reconnecting…{transcription.reconnectAttempt > 0 ? ` (attempt ${transcription.reconnectAttempt})` : ''} — audio buffered
                </span>
              )}
              {transcription.geminiStatus === 'error' && (
                <span className="text-red-700 dark:text-red-300 truncate">
                  {transcription.lastError || 'Connection error — retrying automatically'}
                </span>
              )}
              {transcription.geminiStatus !== 'reconnecting' &&
                transcription.geminiStatus !== 'error' &&
                transcription.interimText && (
                <span className="text-ink-600 dark:text-paper-200 truncate">
                  &ldquo;{transcription.interimText}&rdquo;
                </span>
              )}
              {transcription.geminiStatus !== 'reconnecting' &&
                transcription.geminiStatus !== 'error' &&
                !transcription.interimText && (
                <span className="text-ink-500 dark:text-ink-400 truncate">
                  {transcription.speaking ? 'Hearing you…' : 'Listening… speak to transcribe'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  transcription.switchAudioSource(
                    transcription.audioSource === 'mic' ? 'meeting' : 'mic'
                  )
                }
                title={
                  transcription.audioSource === 'mic'
                    ? 'Switch to Tab / Device Audio (captures YouTube, Zoom, Meet, or system audio)'
                    : 'Switch back to Microphone only'
                }
                className="h-6 px-2 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 text-ink-700 dark:text-paper-200 text-[11px] font-medium shrink-0 inline-flex items-center gap-1 hover:bg-paper-100 dark:hover:bg-ink-800"
              >
                {transcription.audioSource === 'mic' ? (
                  <>
                    <Monitor className="w-3 h-3" />
                    <span className="hidden sm:inline">Capture Tab / Device Audio</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3 h-3" />
                    <span className="hidden sm:inline">Use Mic Only</span>
                  </>
                )}
              </button>
              {(transcription.geminiStatus === 'error' ||
                transcription.geminiStatus === 'reconnecting') && (
                <button
                  onClick={transcription.retryNow}
                  className="h-6 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 text-ink-800 dark:text-paper-100 text-[11px] font-medium shrink-0 hover:bg-paper-100 dark:hover:bg-ink-800"
                >
                  Retry now
                </button>
              )}
              <button
                onClick={transcription.stop}
                className="h-6 px-2.5 r-control bg-red-600 text-white text-[11px] font-medium shrink-0"
              >
                Stop
              </button>
            </div>
          </div>
        )}

        {(store.isOffline || store.offlineQueueCount > 0) && (
          <div className="px-4 py-1.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/50 text-amber-800 dark:text-amber-200 text-xs flex items-center justify-between gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5">
              <CloudOff className="w-3.5 h-3.5" />
              {store.isOffline
                ? `Offline mode — ${store.offlineQueueCount} edit${store.offlineQueueCount === 1 ? '' : 's'} queued locally.`
                : `${store.offlineQueueCount} queued edit${store.offlineQueueCount === 1 ? '' : 's'} waiting to sync.`}
            </span>
            {!store.isOffline && store.offlineQueueCount > 0 && (
              <button
                type="button"
                onClick={async () => {
                  const n = await store.syncOfflineQueue();
                  showToast(`Synced ${n} queued edit${n === 1 ? '' : 's'}.`);
                }}
                className="h-6 px-2 r-control bg-amber-600 text-white text-[11px] font-medium"
              >
                Sync Now
              </button>
            )}
          </div>
        )}

        {store.view === 'calendar' ? (
          <CalendarView
            notes={store.notes}
            events={store.calendarEvents}
            focusedEventId={focusedCalendarEventId}
            onFocusedEventHandled={() => setFocusedCalendarEventId(null)}
            onOpenNote={(id) => {
              store.setView('all');
              store.setActiveNoteId(id);
            }}
            onOpenDailyDate={async (dateIso) => {
              await store.openOrCreateDailyNote(dateIso);
            }}
            onStartMeetingNote={async (ev) => {
              const dt = new Date(ev.startTime);
              const dateIso = dt.toISOString().slice(0, 10);
              const timeStr = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
              const note = await store.createNote({
                title: ev.title,
                type: 'Meeting',
                properties: {
                  date: dateIso,
                  status: 'In Progress',
                  ...(ev.location ? { location: ev.location } : {}),
                },
                tags: ['meeting'],
                content: `## Meeting Info\n- **Date:** ${dateIso} at ${timeStr}${ev.location ? `\n- **Location:** ${ev.location}` : ''}\n\n## Agenda\n- \n\n## Notes\n\n## Action Items\n- [ ] `,
              });
              if (note) {
                await store.linkCalendarEventToNote(ev.id, note.id);
                showToast(`Created meeting note for "${ev.title}"`);
              }
            }}
            onAddEvent={store.addCalendarEvent}
            onUpdateEvent={store.updateCalendarEvent}
            onImportIcs={store.importIcsCalendar}
            onDeleteEvent={store.deleteCalendarEvent}
            linkedNoteMenu={(noteId) => {
              const note = store.notes.find((n) => n.id === noteId);
              return note ? moveToSubmenu(note) : null;
            }}
            onToast={showToast}
          />
        ) : store.view === 'database' ? (
          <DatabaseViews
            notes={store.notes}
            notebooks={store.notebooks.map((nb) => nb.name)}
            onOpenNote={(id) => {
              store.setView('all');
              store.setActiveNoteId(id);
            }}
            onUpdateNote={store.updateNote}
            onCreateNote={store.createNote}
            onNoteMenu={openNoteMenuAt}
          />
        ) : store.view === 'whiteboard' ? (
          <WhiteboardView
            notes={store.notes}
            onOpenNote={(id) => {
              store.setView('all');
              store.setActiveNoteId(id);
            }}
            onUpdateNote={store.updateNote}
            onCreateNote={store.createNote}
          />
        ) : store.view === 'study' ? (
          studyRevoked ? (
            <div className="flex-1 overflow-y-auto bg-paper-50 dark:bg-ink-950 p-6 flex items-center justify-center">
              <div className="max-w-md w-full r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm p-6 text-center space-y-3">
                <GraduationCap className="w-8 h-8 mx-auto text-ink-400" aria-hidden="true" />
                <h2 className="text-base font-semibold text-ink-950 dark:text-paper-50">
                  Study Mode is disabled
                </h2>
                <p className="text-xs leading-relaxed text-ink-500 dark:text-ink-400">
                  {serviceBlockedMessage('study')}
                </p>
                <button
                  type="button"
                  onClick={() => store.setView('all')}
                  className="inline-flex h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium"
                >
                  Back to All Notes
                </button>
              </div>
            </div>
          ) : (
            <StudyView
              notes={store.notes}
              activeNoteId={store.activeNoteId}
              studyNoteId={studyNoteId}
              onStudyNoteChange={setStudyNoteId}
              model={activeChatModelId || undefined}
              onToast={showToast}
            />
          )
        ) : store.view === 'graph' ? (
          activeNotes.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-8 text-center text-xs text-ink-500">
              Create notes and connect them with <code className="mx-1 px-1 py-0.5 r-tag bg-paper-100 dark:bg-ink-800">[[Note Title]]</code> to populate your Knowledge Graph.
            </div>
          ) : (
            <KnowledgeGraph
              notes={store.notes}
              activeNoteId={store.activeNoteId}
              darkMode={store.darkMode}
              onSelectNote={(id) => {
                store.setView('all');
                store.setActiveNoteId(id);
              }}
            />
          )
        ) : store.view === 'tasks' ? (
          <div className="flex-1 overflow-y-auto px-6 py-6">
            <div className="max-w-3xl mx-auto space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-xl font-semibold tracking-tight">Action Items</h1>
                <div className="flex items-center gap-2">
                  <CustomSelect
                    value={taskOwner}
                    onChange={setTaskOwner}
                    align="right"
                    leadingIcon={<User className="w-3 h-3" />}
                    menuWidthClass="min-w-[156px]"
                    ariaLabel="Filter by owner"
                    options={[
                      { value: 'all', label: 'All owners' },
                      ...allOwners.map((o) => ({ value: o, label: `@${o}` })),
                    ]}
                  />
                  <div className="flex p-0.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-xs">
                    {(['open', 'completed', 'all'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setTaskFilter(f)}
                        className={`px-2.5 py-1 r-tag capitalize ${taskFilter === f ? 'bg-white dark:bg-ink-800 shadow-sm font-medium' : 'text-ink-500'}`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {activeNotes.every((note) =>
                extractTasks(note.content).filter((t) => {
                  if (taskFilter === 'open' && t.done) return false;
                  if (taskFilter === 'completed' && !t.done) return false;
                  if (taskOwner !== 'all' && t.owner !== taskOwner) return false;
                  return true;
                }).length === 0
              ) ? (
                <div className="p-6 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-xs text-ink-500">
                  No matching tasks. Add checkboxes in any note using <code className="px-1 py-0.5 r-tag bg-paper-100 dark:bg-ink-800">- [ ] Task @Owner due:2026-12-20</code>.
                </div>
              ) : (
                activeNotes.map((note) => {
                  const tasks = extractTasks(note.content).filter((t) => {
                    if (taskFilter === 'open' && t.done) return false;
                    if (taskFilter === 'completed' && !t.done) return false;
                    if (taskOwner !== 'all' && t.owner !== taskOwner) return false;
                    return true;
                  });
                  if (!tasks.length) return null;
                  return (
                    <div key={note.id} className="r-panel border border-paper-200 dark:border-ink-800 overflow-hidden">
                      <div className="px-4 py-2 bg-paper-100/70 dark:bg-ink-900 border-b border-paper-200 dark:border-ink-800 flex justify-between text-xs font-semibold">
                        <button onClick={() => { store.setView('all'); store.setActiveNoteId(note.id); }} className="hover:underline">
                          {note.title || 'Untitled note'}
                        </button>
                        <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-400">
                          {note.folder}
                        </span>
                      </div>
                      <div className="divide-y divide-paper-200/70 dark:divide-ink-800/70">
                        {tasks.map((t) => (
                          <label key={t.lineIndex} className="flex items-center gap-3 px-4 py-2.5 text-xs cursor-pointer">
                            <input
                              type="checkbox"
                              checked={t.done}
                              onChange={() => store.toggleTaskInNote(note.id, t.lineIndex)}
                              className="accent-[#2F5D50]"
                            />
                            <span className={`flex-1 ${t.done ? 'line-through text-ink-400' : ''}`}>{t.text}</span>
                            {t.owner && <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800">@{t.owner}</span>}
                            {t.due && <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-500">{t.due}</span>}
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : store.view === 'trash' ? (
          <div className="flex-1 flex flex-col min-h-0 overflow-y-auto px-6 py-8" data-testid="trash-view">
            <div className="max-w-2xl mx-auto w-full space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h1 className="text-lg font-semibold tracking-tight">Trash</h1>
                  <p className="text-xs text-ink-500 mt-1">
                    Deleted notes are kept here for 30 days with their content, transcript, snapshots, attachments and audio. Restore any note to bring it back exactly as it was.
                  </p>
                </div>
                {store.trashNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmState({
                        title: 'Empty Trash?',
                        description: `Permanently delete all ${store.trashNotes.length} trashed note${store.trashNotes.length === 1 ? '' : 's'}? This cannot be undone.`,
                        confirmLabel: 'Empty Trash',
                        danger: true,
                        onConfirm: async () => {
                          setConfirmState(null);
                          const ok = await store.emptyTrash();
                          showToast(ok ? 'Trash emptied' : 'Could not empty Trash.');
                        },
                      })
                    }
                    className="h-7 px-2.5 r-control text-[11px] font-medium border border-red-300 dark:border-red-900 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                    Empty Trash
                  </button>
                )}
              </div>
              {store.trashNotes.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center text-xs text-ink-400 space-y-2">
                  <Trash2 className="w-10 h-10 stroke-1" />
                  <p className="text-sm font-medium text-ink-600 dark:text-paper-200">Trash is empty</p>
                  <p>Deleted notes will appear here for 30 days.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {store.trashNotes.map((item) => (
                    <div
                      key={item.id}
                      className="r-panel border border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-900/40 p-3 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold flex items-center gap-2 flex-wrap">
                          <span className="truncate">{item.displayTitle}</span>
                          {item.isEmpty ? (
                            <span className="px-1.5 py-0.5 r-tag text-[9px] bg-paper-100 dark:bg-ink-800 text-ink-500">Empty note</span>
                          ) : (
                            <span className="px-1.5 py-0.5 r-tag text-[9px] bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">
                              {item.wordCount} word{item.wordCount === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        {item.preview && (
                          <p className="mt-1 text-xs text-ink-500 dark:text-paper-300 line-clamp-2">{item.preview}</p>
                        )}
                        <div className="mt-1.5 text-[10px] text-ink-400">
                          Deleted {formatRelativeTime(item.deletedAt)} · {item.noteType}
                          {item.notebookName ? ` · ${item.notebookName}` : ''}
                          {item.deletedVia === 'agent' ? ' · by AI assistant' : ''}
                          {' · '}auto-deletes {new Date(item.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await store.restoreTrashNote(item.id);
                            if (res.ok) showToast(`Restored "${item.displayTitle}"`);
                            else showToast(res.error || 'Could not restore the note.');
                          }}
                          className="h-7 px-2.5 r-control text-[11px] font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90 inline-flex items-center gap-1"
                        >
                          <ArchiveRestore className="w-3 h-3" />
                          Restore
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmState({
                              title: 'Delete forever?',
                              description: `Permanently delete "${item.displayTitle}"? This cannot be undone.`,
                              confirmLabel: 'Delete forever',
                              danger: true,
                              onConfirm: async () => {
                                setConfirmState(null);
                                const ok = await store.deleteTrashNote(item.id);
                                showToast(ok ? 'Deleted permanently' : 'Could not delete the note.');
                              },
                            })
                          }
                          className="h-7 px-2.5 r-control text-[11px] font-medium border border-paper-300 dark:border-ink-700 text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete forever
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : activeNote ? (
          <div className="flex-1 flex flex-col min-h-0 relative">
            {!isMobile && (
              <div className="px-6 pt-5 pb-3 max-w-4xl w-full mx-auto shrink-0">
                <input
                  type="text"
                  value={activeNote.title}
                  onChange={(e) => handleTypingEdit(activeNote.id, activeNote.title, activeNote.content, { title: e.target.value })}
                  placeholder="Untitled note"
                  aria-label="Note title"
                  className="w-full text-2xl font-semibold tracking-tight bg-transparent focus:outline-none"
                />
                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink-500">
                  <span>Updated {formatRelativeTime(activeNote.updatedAt)}</span>
                  <span className="tabular-nums">{getWordCount(activeNote.content)} words</span>
                  <CustomSelect
                    value={activeNote.type}
                    onChange={(v) => store.updateNote(activeNote.id, { type: v as NoteType }, true)}
                    variant="pill"
                    menuWidthClass="min-w-[160px]"
                    ariaLabel="Note type"
                    options={noteTypeOptions}
                  />
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {activeNote.tags.map((t) => (
                    <span key={t} className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[11px] bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
                      #{t}
                      <button onClick={() => store.updateNote(activeNote.id, { tags: activeNote.tags.filter((x) => x !== t) }, true)}>
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </span>
                  ))}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = newTag.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
                      if (clean && !activeNote.tags.includes(clean)) {
                        store.updateNote(activeNote.id, { tags: [...activeNote.tags, clean] }, true);
                      }
                      setNewTag('');
                    }}
                  >
                    <input
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      placeholder="+ Add tag"
                      className="w-20 h-6 px-1.5 text-[11px] bg-transparent focus:outline-none"
                    />
                  </form>
                </div>
              </div>
            )}

            {/* Granola-Style Enhance / Transform Diff Panel */}
            {store.enhanceDraft && (
              <div className="mx-4 sm:mx-6 mb-3 max-w-4xl lg:mx-auto w-[calc(100%-2rem)] sm:w-[calc(100%-3rem)] r-panel border border-accent-600/30 bg-paper-50 dark:bg-ink-900 overflow-hidden shrink-0 animate-panel-in">
                <div className="px-3.5 py-2 bg-accent-50/80 dark:bg-accent-900/40 border-b border-accent-600/20 flex items-center justify-between text-xs">
                  <span className="font-medium text-accent-700 dark:text-emerald-300">AI Output Preview</span>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => void handleAcceptEnhanceDraft()}
                      title={
                        enhanceDraftReplaces
                          ? 'Replace the note content with this summary. The previous version is saved to Version History.'
                          : 'Append the AI output to the end of the note'
                      }
                      className="h-6 px-2.5 r-control bg-accent-600 text-white text-[11px] font-medium"
                    >
                      {enhanceDraftReplaces ? 'Accept & Replace' : 'Accept & Append'}
                    </button>
                    <button onClick={() => store.setEnhanceDraft(null)} className="h-6 px-2 r-control border border-paper-300 dark:border-ink-700 text-[11px]">
                      Close
                    </button>
                  </div>
                </div>
                <div className="p-3 max-h-48 overflow-y-auto space-y-2 text-xs">
                  {store.enhanceDraft.filter((b) => !b.dismissed).map((b) => (
                    <div
                      key={b.id}
                      className={
                        b.kind === 'user'
                          ? 'font-medium text-ink-950 dark:text-paper-50 whitespace-pre-wrap'
                          : 'p-2 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-ink-600 dark:text-paper-200 whitespace-pre-wrap'
                      }
                    >
                      {b.text}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 px-4 sm:px-6 pb-5 max-w-4xl w-full mx-auto overflow-hidden flex flex-col">
              <NoteEditor
                key={activeNote.id}
                ref={editorRef}
                content={activeNote.content}
                notes={activeNoteOptions}
                scrollHeader={isMobile ? mobileNoteHeader : null}
                onChange={(md) => {
                  const latest =
                    useWorkspaceStore.getState().notes.find((n) => n.id === activeNote.id) ??
                    activeNote;
                  handleTypingEdit(activeNote.id, latest.title, latest.content, { content: md });
                }}
                onUndo={handleUndo}
                onRedo={handleRedo}
                onBeforeEdit={() => {
                  const latest = useWorkspaceStore
                    .getState()
                    .notes.find((n) => n.id === activeNote.id);
                  if (latest) pushUndoCheckpoint(latest.id, latest.title, latest.content);
                }}
                onUploadFile={(file) => void uploadAttachmentFile(file)}
                onContextMenu={openEditorMenu}
                onOpenWikiLink={openWikiLink}
                onNotify={showToast}
                onRequestReplaceImage={requestReplaceImage}
              />
            </div>

            <div
              className={`bg-paper-50 dark:bg-ink-900 border-paper-200 dark:border-ink-800 flex flex-col shrink-0 overflow-hidden transition-[max-height,opacity,border-width] duration-200 ease-out ${
                transcriptOpen ? 'max-h-64 opacity-100 border-t' : 'max-h-0 opacity-0 border-t-0 pointer-events-none'
              }`}
            >
                <div className="px-4 py-2 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold">Transcript ({activeNote.transcript.length})</span>
                    <div className="inline-flex items-center bg-paper-200/70 dark:bg-ink-800 p-0.5 r-control text-[10px]">
                      <button
                        type="button"
                        onClick={() => transcription.switchAudioSource('mic')}
                        title="Record from microphone"
                        className={`px-1.5 py-0.5 r-tag inline-flex items-center gap-1 ${
                          transcription.audioSource === 'mic'
                            ? 'bg-white dark:bg-ink-900 font-semibold shadow-sm'
                            : 'text-ink-500'
                        }`}
                      >
                        <Mic className="w-2.5 h-2.5" />
                        Mic
                      </button>
                      <button
                        type="button"
                        onClick={() => transcription.switchAudioSource('meeting')}
                        title="Capture browser tab or system/device audio (YouTube, Zoom, Meet)"
                        className={`px-1.5 py-0.5 r-tag inline-flex items-center gap-1 ${
                          transcription.audioSource === 'meeting'
                            ? 'bg-white dark:bg-ink-900 font-semibold shadow-sm'
                            : 'text-ink-500'
                        }`}
                      >
                        <Monitor className="w-2.5 h-2.5" />
                        Tab / Device Audio
                      </button>
                    </div>
                    <input
                      value={liveSpeaker}
                      onChange={(e) => setLiveSpeaker(e.target.value)}
                      placeholder="Active speaker"
                      title="Speaker label for live turns"
                      className="w-24 h-6 px-2 r-control text-[11px] bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <label
                      className={`h-6 px-2 r-control border border-paper-300 dark:border-ink-700 flex items-center gap-1 text-[11px] ${
                        transcriptionUploadRevoked
                          ? 'opacity-40 cursor-not-allowed'
                          : 'cursor-pointer'
                      }`}
                      title={
                        transcriptionUploadRevoked
                          ? serviceBlockedMessage('transcription')
                          : 'Import a transcript file or transcribe an audio file'
                      }
                    >
                      {transcriptUploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                      <span>Import .vtt/.srt/.txt or Audio</span>
                      <input
                        type="file"
                        accept=".vtt,.srt,.txt,audio/*"
                        className="hidden"
                        disabled={transcriptUploading || transcriptionUploadRevoked}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (transcriptionUploadRevoked) {
                            showToast(serviceBlockedMessage('transcription'));
                            e.target.value = '';
                            return;
                          }
                          if (f) void handleUploadTranscriptFile(f);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button onClick={() => setTranscriptOpen(false)}><X className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
                <div className="px-3 py-1.5 border-b border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-900/70 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => transcription.setStripFillers(!transcription.stripFillers)}
                      className={`h-6 px-2 r-tag border transition-colors ${
                        transcription.stripFillers
                          ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/30 font-medium'
                          : 'bg-white dark:bg-ink-950 text-ink-500 border-paper-300 dark:border-ink-700'
                      }`}
                    >
                      Strip fillers
                    </button>
                    <button
                      type="button"
                      onClick={() => transcription.setNoiseCleanup(!transcription.noiseCleanup)}
                      title="ON: cancels speaker echo & background noise for voice. OFF: captures raw room/speaker audio on mic. For YouTube/videos, Tab / Device Audio works best."
                      className={`h-6 px-2 r-tag border transition-colors ${
                        transcription.noiseCleanup
                          ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/30 font-medium'
                          : 'bg-white dark:bg-ink-950 text-ink-500 border-paper-300 dark:border-ink-700'
                      }`}
                    >
                      Noise cleanup
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRawTranscriptInNote((v) => {
                          const next = !v;
                          if (next) setLiveNotesEnabled(false);
                          return next;
                        });
                      }}
                      disabled={activeNote.isPrivate}
                      aria-pressed={rawTranscriptInNote}
                      title={
                        activeNote.isPrivate
                          ? 'Unlock this note to write transcript lines into the note.'
                          : rawTranscriptInNote
                          ? 'Appends raw timestamped transcript lines into the note while transcribing (no auto-summarizing)'
                          : 'Raw transcript writing to note is off'
                      }
                      className={`h-6 px-2 r-tag border transition-colors inline-flex items-center gap-1 disabled:opacity-40 ${
                        rawTranscriptInNote
                          ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/30 font-medium'
                          : 'bg-white dark:bg-ink-950 text-ink-500 border-paper-300 dark:border-ink-700'
                      }`}
                    >
                      <FileText className="w-3 h-3" />
                      <span>Raw transcript</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLiveNotesEnabled((v) => {
                          const next = !v;
                          if (next) setRawTranscriptInNote(false);
                          return next;
                        });
                      }}
                      disabled={activeNote.isPrivate || aiRevoked}
                      aria-pressed={liveNotesEnabled}
                      title={
                        aiRevoked
                          ? serviceBlockedMessage('ai')
                          : activeNote.isPrivate
                          ? 'Unlock this note to use live AI notes.'
                          : liveNotesEnabled
                          ? 'AI writes summarized notes into this note while transcribing'
                          : 'Auto-summarizing live AI notes is off (use Summarize when finished)'
                      }
                      className={`h-6 px-2 r-tag border transition-colors inline-flex items-center gap-1 disabled:opacity-40 ${
                        liveNotesEnabled
                          ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/30 font-medium'
                          : 'bg-white dark:bg-ink-950 text-ink-500 border-paper-300 dark:border-ink-700'
                      }`}
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Live AI notes</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="relative">
                      <Search className="w-3 h-3 text-ink-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        value={transcriptSearch}
                        onChange={(e) => setTranscriptSearch(e.target.value)}
                        placeholder="Search transcript..."
                        className="w-36 h-6 pl-6 pr-2 r-control bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-[11px] focus:outline-none focus:border-accent-600"
                      />
                    </div>
                    {activeNote.transcript.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => setTranscriptCorrectOpen(true)}
                          disabled={activeNote.isPrivate || aiRevoked}
                          title={
                            aiRevoked
                              ? serviceBlockedMessage('ai')
                              : activeNote.isPrivate
                              ? 'Unlock this note before using AI corrections.'
                              : 'Check the transcript for mis-transcribed words (you review before anything changes)'
                          }
                          className="h-6 px-2 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-950 text-ink-700 dark:text-paper-200 font-medium inline-flex items-center gap-1 hover:border-accent-600/40 hover:text-accent-700 dark:hover:text-emerald-300 disabled:opacity-40"
                        >
                          <SpellCheck className="w-3 h-3" />
                          <span>Fix transcript</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSummarizeTranscript()}
                          disabled={activeNote.isPrivate || aiRevoked || aiBusyAction !== null || liveNoteWriting}
                          title={
                            aiRevoked
                              ? serviceBlockedMessage('ai')
                              : activeNote.isPrivate
                              ? 'Unlock this note before using AI.'
                              : 'Summarize the note and transcript into the note page'
                          }
                          className="h-6 px-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          {aiBusyAction === 'summarize' ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                          <span>{aiBusyAction === 'summarize' ? 'Summarizing…' : 'Summarize'}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {transcription.recording && (
                  <div className="px-3 py-1.5 border-b border-accent-600/20 bg-accent-50/70 dark:bg-accent-900/30 flex items-center justify-between gap-3 text-[11px]">
                    <div className="flex items-center gap-2 text-accent-700 dark:text-emerald-300 font-medium min-w-0">
                      <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
                      <span className="truncate">
                        {transcription.audioSource === 'meeting' ? 'Live tab audio' : 'Live mic'} ({transcription.elapsedFormatted}) · Gemini Live
                      </span>
                      {liveNoteWriting && (
                        <span className="inline-flex items-center gap-1 shrink-0 text-[10px] font-semibold text-accent-700 dark:text-emerald-300">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>AI writing notes…</span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 flex-1 max-w-[240px]">
                      <div className="flex-1 h-1.5 rounded-full bg-paper-200 dark:bg-ink-800 overflow-hidden">
                        <div
                          className={`h-full transition-[width] duration-100 ${
                            transcription.geminiStatus === 'reconnecting'
                              ? 'bg-amber-500'
                              : transcription.geminiStatus === 'error'
                              ? 'bg-red-500'
                              : 'bg-accent-600 dark:bg-emerald-400'
                          }`}
                          style={{ width: `${Math.max(4, transcription.audioLevel)}%` }}
                        />
                      </div>
                      <span
                        className={`text-[10px] tabular-nums shrink-0 ${
                          transcription.geminiStatus === 'reconnecting'
                            ? 'text-amber-700 dark:text-amber-300 font-medium'
                            : transcription.geminiStatus === 'error'
                            ? 'text-red-600 dark:text-red-300 font-medium'
                            : 'text-ink-500'
                        }`}
                        title={transcription.lastError || undefined}
                      >
                        {transcription.geminiStatus === 'connecting'
                          ? 'Connecting…'
                          : transcription.geminiStatus === 'reconnecting'
                          ? `Reconnecting… (${transcription.reconnectAttempt})`
                          : transcription.geminiStatus === 'error'
                          ? 'Retrying…'
                          : transcription.speaking
                          ? 'Hearing you'
                          : 'Listening'}
                      </span>
                      {(transcription.geminiStatus === 'error' ||
                        transcription.geminiStatus === 'reconnecting') && (
                        <button
                          type="button"
                          onClick={transcription.retryNow}
                          className="h-5 px-1.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-[10px] text-ink-700 dark:text-paper-200 shrink-0 hover:bg-paper-100 dark:hover:bg-ink-800"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {activeNote.hasAudio && (
                  <div className="px-3 py-1.5 border-b border-paper-200 dark:border-ink-800 bg-white/80 dark:bg-ink-950/60 flex items-center gap-2">
                    <audio
                      ref={audioPlayerRef}
                      controls
                      src={`/api/notes/${activeNote.id}/audio`}
                      className="w-full h-7"
                    />
                  </div>
                )}
                <div
                  ref={transcriptScrollRef}
                  onScroll={handleTranscriptScroll}
                  className="flex-1 overflow-y-auto p-3 space-y-2 text-xs"
                >
                  {activeNote.transcript.length === 0 && !transcription.interimText ? (
                    <div className="text-ink-400">No transcript yet. Click Transcribe to record mic or meeting tab audio, upload a file, or type a line below.</div>
                  ) : (
                    activeNote.transcript
                      .filter((seg) => {
                        const q = transcriptSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          seg.text.toLowerCase().includes(q) ||
                          seg.speaker.toLowerCase().includes(q)
                        );
                      })
                      .map((seg, i) => (
                      <div key={seg.id || i} className="p-2 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (audioPlayerRef.current && typeof seg.startMs === 'number') {
                                audioPlayerRef.current.currentTime = seg.startMs / 1000;
                                void audioPlayerRef.current.play().catch(() => {});
                              }
                            }}
                            title={activeNote.hasAudio ? 'Jump audio to timestamp' : undefined}
                            className={`font-mono text-[10px] shrink-0 ${
                              activeNote.hasAudio ? 'text-accent-600 dark:text-emerald-300 hover:underline' : 'text-ink-400'
                            }`}
                          >
                            [{seg.time}]
                          </button>
                          {seg.id && editingSpeakerId === seg.id ? (
                            <form
                              onSubmit={async (e) => {
                                e.preventDefault();
                                if (editingSpeakerVal.trim() && seg.id) {
                                  await store.updateTranscriptSegment(activeNote.id, seg.id, {
                                    speaker: editingSpeakerVal.trim(),
                                  });
                                }
                                setEditingSpeakerId(null);
                              }}
                              className="inline-flex items-center gap-1"
                            >
                              <input
                                autoFocus
                                value={editingSpeakerVal}
                                onChange={(e) => setEditingSpeakerVal(e.target.value)}
                                onBlur={() => setEditingSpeakerId(null)}
                                className="w-24 h-5 px-1.5 r-tag text-[11px] bg-paper-50 dark:bg-ink-900 border border-accent-600 focus:outline-none"
                              />
                            </form>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (!seg.id) return;
                                setEditingSpeakerId(seg.id);
                                setEditingSpeakerVal(seg.speaker);
                              }}
                              title="Click to rename speaker"
                              className="font-semibold hover:text-accent-600 dark:hover:text-emerald-300 text-left"
                            >
                              {seg.speaker}
                            </button>
                          )}
                        </div>
                        <p
                          onClick={() => {
                            if (audioPlayerRef.current && typeof seg.startMs === 'number') {
                              audioPlayerRef.current.currentTime = seg.startMs / 1000;
                              void audioPlayerRef.current.play().catch(() => {});
                            }
                          }}
                          className={`text-ink-600 dark:text-paper-200 mt-0.5 ${
                            activeNote.hasAudio && typeof seg.startMs === 'number'
                              ? 'cursor-pointer hover:text-ink-950 dark:hover:text-paper-50'
                              : ''
                          }`}
                        >
                          {seg.text}
                        </p>
                      </div>
                    ))
                  )}
                  {transcription.interimText && (
                    <div className="p-2 r-control bg-white dark:bg-ink-950 border border-accent-600/40">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-ink-400">[now]</span>
                        <span className="font-semibold text-ink-900 dark:text-paper-50">
                          {liveSpeaker || 'You'}
                        </span>
                        <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" aria-hidden="true" />
                      </div>
                      <p className="text-ink-600 dark:text-paper-200 mt-0.5">{transcription.interimText}</p>
                    </div>
                  )}
                </div>
                <form onSubmit={handleAddManualTranscript} className="px-3 py-2 border-t border-paper-200 dark:border-ink-800 flex gap-1.5 text-xs">
                  <input
                    value={manualSpeaker}
                    onChange={(e) => setManualSpeaker(e.target.value)}
                    placeholder="Speaker"
                    className="w-24 h-7 px-2 r-control bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                  />
                  <input
                    value={manualTime}
                    onChange={(e) => setManualTime(e.target.value)}
                    placeholder="00:00"
                    className="w-16 h-7 px-2 r-control font-mono bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                  />
                  <input
                    value={manualLine}
                    onChange={(e) => setManualLine(e.target.value)}
                    placeholder="Add transcript turn..."
                    className="flex-1 h-7 px-2 r-control bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                  />
                  <button type="submit" className="h-7 px-2.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium">
                    Add
                  </button>
                </form>
            </div>
          </div>
        ) : store.notes.length > 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <Folder className="w-10 h-10 text-ink-400 stroke-1" />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">
                No notes in {getViewDisplayTitle(store.view)} yet
              </h2>
              <p className="text-xs text-ink-500 max-w-sm">
                Notes here stay in their own notebook. Create a note in {getViewDisplayTitle(store.view)} to start writing.
              </p>
            </div>
            <button
              onClick={() =>
                void store.createNote({
                  folder: store.view.startsWith('folder:')
                    ? store.view.slice(7)
                    : store.view === 'unfiled'
                    ? 'Unfiled'
                    : undefined,
                })
              }
              className="h-8 px-3.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Note</span>
            </button>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <div className="flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo-light.png"
                alt=""
                aria-hidden="true"
                className="w-12 h-12 object-contain dark:hidden"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo-dark.png"
                alt=""
                aria-hidden="true"
                className="hidden dark:block w-12 h-12 object-contain"
              />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">Start writing in Folio</h2>
              <p className="text-xs text-ink-500 max-w-sm">
                Capture notes, meeting transcripts, and action items in one place. Create your first note or connect an AI assistant in Settings.
              </p>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                onClick={() => store.createNote()}
                className="h-8 px-3.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create First Note</span>
              </button>
              {store.user?.isAdmin && (
                <Link
                  href="/admin"
                  className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-paper-100 dark:hover:bg-ink-800"
                >
                  <Shield className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  <span>Admin Console</span>
                </Link>
              )}
            </div>
          </div>
        )}
      </main>

      {/* DRAG HANDLE: resize the AI Assistant panel (desktop only) */}
      {showDesktopAssistant && (
        <Tooltip
          label="Drag to resize the AI Assistant panel (double-click to reset)"
          side="top"
          align="right"
          className="hidden xl:block self-stretch shrink-0 -mx-[3px] z-50"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize AI Assistant panel"
            aria-valuemin={ASSISTANT_MIN_WIDTH}
            aria-valuemax={ASSISTANT_MAX_WIDTH}
            aria-valuenow={assistantWidth}
            tabIndex={0}
            onPointerDown={startAssistantResize}
            onKeyDown={onAssistantResizeKeyDown}
            onDoubleClick={() => {
              applyAssistantWidth(ASSISTANT_DEFAULT_WIDTH);
              persistAssistantWidth(assistantWidthRef.current);
            }}
            className={`w-1.5 h-full cursor-col-resize touch-none relative group focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 ${
              assistantResizing ? 'bg-accent-600/40' : ''
            }`}
          >
            <span
              aria-hidden="true"
              className={`absolute inset-y-0 left-1/2 -translate-x-1/2 w-px transition-colors ${
                assistantResizing
                  ? 'bg-accent-600'
                  : 'bg-transparent group-hover:bg-accent-600/50 group-focus-visible:bg-accent-600'
              }`}
            />
          </div>
        </Tooltip>
      )}

      {/* RIGHT AI ASSISTANT PANEL */}
      <aside
        style={
          showDesktopAssistant
            ? ({ ['--assistant-width' as string]: `${assistantWidth}px` } as React.CSSProperties)
            : undefined
        }
        className={`fixed xl:static inset-y-0 right-0 z-40 shrink-0 flex flex-col bg-paper-50 dark:bg-ink-900 border-paper-200 dark:border-ink-800 overflow-hidden ${
          assistantResizing ? '' : 'transition-[width,opacity,transform] duration-200 ease-out'
        } ${
          aiDrawer ? 'translate-x-0 w-80 border-l' : 'translate-x-full w-80'
        } ${
          showDesktopAssistant
            ? 'xl:translate-x-0 xl:opacity-100 xl:border-l xl:w-[var(--assistant-width,304px)]'
            : 'xl:translate-x-0 xl:w-0 xl:opacity-0 xl:border-l-0 xl:pointer-events-none'
        }`}
      >
        <div className="h-12 px-3.5 flex items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Wand2 className="w-4 h-4 text-accent-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <span className="text-xs font-semibold text-ink-900 dark:text-paper-50 shrink-0">
              AI Assistant
            </span>
            {activeAiThread && (
              <span
                title={`Synced with ${aiThreadLabel(activeAiThread, store.notebooks)}`}
                className="px-1.5 py-0.5 r-tag text-[10px] font-medium bg-paper-200/70 dark:bg-ink-800 text-ink-600 dark:text-paper-300 truncate max-w-[120px]"
              >
                {aiThreadLabel(activeAiThread, store.notebooks)}
              </span>
            )}
            {backgroundAiThreads.length > 0 && (
              <Tooltip
                label={`Still answering in ${backgroundAiThreads
                  .map((t) => aiThreadLabel(t, store.notebooks))
                  .join(', ')}`}
                side="bottom"
              >
                <span
                  role="status"
                  aria-label="Assistant is still answering in another chat"
                  className="w-2 h-2 rounded-full bg-accent-600 dark:bg-emerald-400 animate-pulse shrink-0"
                />
              </Tooltip>
            )}
          </div>
          <Tooltip label="Close assistant" side="bottom" align="right">
            <button
              onClick={() => {
                setAiDrawer(false);
                setAssistantOpen(false);
              }}
              aria-label="Close assistant"
              className="p-1 text-ink-500 hover:bg-paper-200 dark:hover:bg-ink-800 r-control"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        <div className="p-2 border-b border-paper-200 dark:border-ink-800">
          <div className="grid grid-cols-4 gap-1 p-0.5 r-control bg-paper-200/70 dark:bg-ink-950 text-[11px] font-medium" role="tablist" aria-label="AI assistant tabs">
            {(['ask', 'brief', 'actions', 'outline'] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={aiTab === t}
                disabled={aiRevoked && t !== 'outline'}
                onClick={() => setAiTab(t)}
                title={aiRevoked && t !== 'outline' ? serviceBlockedMessage('ai') : undefined}
                className={`py-1.5 r-tag capitalize disabled:opacity-40 disabled:cursor-not-allowed ${aiTab === t ? 'bg-white dark:bg-ink-800 shadow-sm' : 'text-ink-500'}`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {aiRevoked && aiTab !== 'outline' && (
          <div className="flex-1 overflow-y-auto p-4 text-xs">
            <div className="r-panel border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 p-4 space-y-2 text-center">
              <Wand2 className="w-6 h-6 mx-auto text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <div className="font-semibold text-ink-900 dark:text-paper-100">AI assistant is disabled</div>
              <p className="text-[11px] leading-relaxed text-ink-600 dark:text-paper-300">
                {serviceBlockedMessage('ai')}
              </p>
            </div>
          </div>
        )}

        {aiTab === 'ask' && !aiRevoked && (
          <div className="flex-1 flex flex-col min-h-0">
            <ChatThread
              aiLoading={aiLoading}
              aiTab={aiTab}
              thread={activeAiThread}
              threadLabel={activeAiThread ? aiThreadLabel(activeAiThread, store.notebooks) : ''}
              onDeleteThread={requestDeleteAiThread}
              activeNoteId={activeNote?.id ?? null}
              activeNoteContent={activeNote?.content ?? ''}
              endpointUrl={store.aiConfig.endpointUrl}
              modelLabel={
                activeChatModelId
                  ? activeChatModelName || modelDisplayLabel(chatModelOptions, activeChatModelId, 'Default model')
                  : 'Configured by admin'
              }
              onDecideApproval={async (threadId, messageIndex, call, decision) => {
                if (!call.approvalId) {
                  return { ok: false, message: 'Missing approval id.' };
                }
                const result = await store.decideAgentToolApproval(
                  threadId,
                  messageIndex,
                  call.id,
                  call.approvalId,
                  decision
                );
                if (result.ok) {
                  let approvalMessage = '';
                  if (decision === 'approve' && !result.error && result.output) {
                    try {
                      const parsed = JSON.parse(result.output) as { message?: unknown };
                      if (typeof parsed.message === 'string') approvalMessage = parsed.message;
                    } catch {
                      // ignore non-JSON tool output
                    }
                  }
                  showToast(
                    decision === 'approve'
                      ? result.error
                        ? 'Action failed.'
                        : approvalMessage || 'Action approved and executed.'
                      : 'Action rejected.'
                  );
                }
                return result;
              }}
              onInsertIntoNote={async (insertable) => {
                if (!activeNote) return;
                await store.saveSnapshot(activeNote.id, 'Before inserting AI answer');
                store.updateNote(
                  activeNote.id,
                  { content: `${activeNote.content.trimEnd()}${insertable}` },
                  true
                );
                showToast('Inserted into note');
              }}
              onOpenSourceNote={(noteId) => {
                store.setView('all');
                store.setActiveNoteId(noteId);
              }}
            />

            <ChatComposer
              value={aiInput}
              onChange={(next) => {
                setAiInput(next);
                // Keep the committed-dictation base in sync so live speech
                // continues after any manual edit.
                dictationBaseRef.current = next;
              }}
              onSubmit={() => {
                if (dictation.recording) dictation.stop();
                if (submitAiQuestion(aiInput)) {
                  setAiInput('');
                  dictationBaseRef.current = '';
                  setChatAttachments([]);
                }
              }}
              loading={aiLoading}
              onStop={() => {
                const id = store.aiActiveThreadId;
                if (id) chatAbortRefs.current.get(id)?.abort();
              }}
              dictation={{
                recording: dictation.recording,
                status: dictation.status,
                supported: dictation.supported,
                ...(transcriptionRevoked
                  ? { disabledReason: serviceBlockedMessage('transcription') }
                  : {}),
                audioLevels: dictation.audioLevels,
                toggle: () => {
                  if (transcriptionRevoked && !dictation.recording) {
                    showToast(serviceBlockedMessage('transcription'));
                    return;
                  }
                  if (!dictation.recording) {
                    dictationBaseRef.current = aiInput;
                  }
                  dictation.toggle();
                },
              }}
              scope={store.aiScope}
              scopeOptions={scopeOptionsForThread(activeAiThread?.kind ?? 'workspace', Boolean(activeNote))}
              onScopeChange={(scope) => store.setAiScope(scope)}
              model={activeChatModelId}
              modelDisplayName={
                activeChatModelId
                  ? activeChatModelName || modelDisplayLabel(chatModelOptions, activeChatModelId, 'Default model')
                  : ''
              }
              modelLogo={activeChatModelLogo}
              modelOptions={chatModelOptions}
              onModelSelect={handleChatModelSelect}
              agentic={aiAgentic}
              onAgenticChange={setAiAgentic}
              attachments={chatAttachments}
              uploadingAttachments={uploadingChatAttachments}
              onUploadFiles={(files) => void uploadChatAttachmentFiles(files)}
              onRemoveAttachment={removeChatAttachment}
              isAdmin={Boolean(store.user?.isAdmin)}
            />
          </div>
        )}

        {aiTab === 'brief' && !aiRevoked && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold">Summary Brief</span>
                <button
                  onClick={handleGenerateBrief}
                  disabled={!activeNote || briefLoading}
                  aria-busy={briefLoading}
                  className="h-6 px-2.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                >
                  {briefLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>{briefLoading ? 'Generating' : 'Generate'}</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {([
                  ['hybrid', 'Hybrid'],
                  ['checkin', 'Check-in'],
                  ['lecture', 'Lecture'],
                  ['interview', 'Interview'],
                  ['executive', 'Executive'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setBriefLayout(key)}
                    className={`px-2 py-0.5 r-tag text-[10px] font-medium border transition-colors ${
                      briefLayout === key
                        ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/30'
                        : 'bg-paper-50 dark:bg-ink-900 text-ink-500 border-paper-200 dark:border-ink-800 hover:text-ink-900 dark:hover:text-paper-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {briefError && <p className="text-[11px] text-amber-700 dark:text-amber-300">{briefError}</p>}
              {briefLoading ? (
                <CardSkeleton lines={3} />
              ) : briefBullets.length === 0 && !briefError ? (
                <p className="text-ink-400">Click Generate to summarize the active note.</p>
              ) : (
                briefBullets.map((pt, i) => (
                  <p key={i} className="text-ink-600 dark:text-paper-200">• {pt}</p>
                ))
              )}
            </div>

            <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 space-y-2">
              <div className="flex justify-between">
                <span className="font-semibold">AI Recipes</span>
                <button onClick={() => openSettings('recipes')} className="text-[11px] text-accent-600 dark:text-emerald-400 hover:underline">
                  Manage
                </button>
              </div>
              {aiRevoked ? (
                <p className="text-[11px] text-amber-800 dark:text-amber-300">
                  {serviceBlockedMessage('ai')}
                </p>
              ) : store.recipes.length === 0 ? (
                <p className="text-ink-400">No recipes yet. Add reusable prompts under Settings → AI Recipes.</p>
              ) : (
                <div className="grid grid-cols-2 gap-1.5">
                  {store.recipes.map((r) => (
                    <button
                      key={r.id}
                      disabled={!activeNote || recipeLoadingId !== null}
                      aria-busy={recipeLoadingId === r.id}
                      onClick={() => runRecipe(r.id)}
                      className="px-2 py-2 r-control border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 text-left text-[11px] font-medium flex items-center gap-1.5 min-w-0 disabled:opacity-50"
                    >
                      {recipeLoadingId === r.id && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
                      <span className="truncate">{r.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {recipeOutput && (
                <div className="pt-2 border-t border-paper-200 dark:border-ink-800 space-y-1.5">
                  <div className="flex justify-between font-semibold text-[11px]">
                    <span>{recipeOutput.title}</span>
                    {activeNote && (
                      <button
                        onClick={async () => {
                          await store.saveSnapshot(activeNote.id, `Before appending ${recipeOutput.title}`);
                          store.updateNote(activeNote.id, { content: `${activeNote.content.trimEnd()}\n\n---\n\n${recipeOutput.text}` }, true);
                          showToast('Appended to note');
                        }}
                        className="text-accent-600 dark:text-emerald-400 hover:underline"
                      >
                        Append
                      </button>
                    )}
                  </div>
                  <pre className="p-2 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 whitespace-pre-wrap font-sans text-[11px] max-h-44 overflow-y-auto">
                    {recipeOutput.text}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {aiTab === 'actions' && !aiRevoked && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">Action Proposals</span>
              <button
                onClick={handleDraftProposals}
                disabled={!activeNote || proposalLoading}
                aria-busy={proposalLoading}
                className="h-6 px-2.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
              >
                {proposalLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>{proposalLoading ? 'Drafting' : 'Draft from Note'}</span>
              </button>
            </div>
            {proposalLoading && (
              <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3">
                <CardSkeleton lines={3} />
              </div>
            )}
            {!proposalLoading && noteProposals.length === 0 ? (
              <div className="p-3 r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-ink-400">
                No proposals for this note yet. Click &ldquo;Draft from Note&rdquo; to generate follow-up drafts with your AI model.
              </div>
            ) : (
              noteProposals.map((p) => (
                <div key={p.id} className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 space-y-2">
                  <div className="flex justify-between">
                    <span className="r-tag px-1.5 py-0.5 text-[10px] font-semibold bg-paper-100 dark:bg-ink-800">{p.target}</span>
                    <span className="text-[10px] text-ink-400 capitalize">{p.status}</span>
                  </div>
                  <div className="font-semibold">{p.title}</div>
                  <pre className="p-2 r-control bg-paper-50 dark:bg-ink-900 text-[11px] whitespace-pre-wrap font-sans">{p.payload}</pre>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(`*${p.title}*\n${p.payload}`);
                          showToast('Formatted & copied for Slack/Chat');
                        }}
                        className="h-6 px-2 r-control border border-paper-200 dark:border-ink-800 text-[10px] text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
                      >
                        <Send className="w-2.5 h-2.5" />
                        <span>Slack</span>
                      </button>
                      <a
                        href={`mailto:?subject=${encodeURIComponent(p.title)}&body=${encodeURIComponent(p.payload)}`}
                        className="h-6 px-2 r-control border border-paper-200 dark:border-ink-800 text-[10px] text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
                      >
                        <Mail className="w-2.5 h-2.5" />
                        <span>Email</span>
                      </a>
                    </div>
                    {p.status === 'pending' && (
                      <div className="flex items-center gap-1.5">
                        <button onClick={() => store.dismissProposal(p.id)} className="h-6 px-2 r-control text-[11px] text-ink-500">Dismiss</button>
                        <button
                          onClick={async () => {
                            await store.approveProposal(p.id);
                            navigator.clipboard?.writeText(`${p.title}\n${p.payload}`);
                            showToast(`Approved ${p.target} proposal`);
                          }}
                          className="h-6 px-2.5 r-control bg-accent-600 text-white text-[11px] font-medium"
                        >
                          Approve
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {aiTab === 'outline' && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 mb-2">Outline</div>
              {activeNote && extractHeadings(activeNote.content).length > 0 ? (
                extractHeadings(activeNote.content).map((h, i) => (
                  <div key={i} className="py-1 truncate" style={{ paddingLeft: `${(h.level - 1) * 10}px` }}>
                    {h.text}
                  </div>
                ))
              ) : (
                <div className="text-ink-400">No headings yet.</div>
              )}
            </div>
            <div className="border-t border-paper-200 dark:border-ink-800 pt-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 mb-2">
                Incoming Backlinks ({incomingBacklinks.length})
              </div>
              {incomingBacklinks.length === 0 ? (
                <div className="text-ink-400">No incoming [[links]] yet.</div>
              ) : (
                incomingBacklinks.map(({ note: n, snippet }) => (
                  <button
                    key={n.id}
                    onClick={() => store.setActiveNoteId(n.id)}
                    className="w-full text-left p-2 mb-1.5 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 hover:border-accent-600/40"
                  >
                    <div className="font-medium truncate">{n.title}</div>
                    {snippet && (
                      <div className="text-[11px] text-ink-500 mt-0.5 line-clamp-2">{snippet}</div>
                    )}
                  </button>
                ))
              )}
            </div>

            <div className="border-t border-paper-200 dark:border-ink-800 pt-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 mb-2">
                Related Notes ({relatedNotes.length})
              </div>
              {relatedNotes.length === 0 ? (
                <div className="text-ink-400">Write more or add tags to resurface related notes.</div>
              ) : (
                relatedNotes.map(({ note: n }) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => store.setActiveNoteId(n.id)}
                    className="w-full text-left p-2 mb-1.5 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 hover:border-accent-600/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{n.title || 'Untitled'}</span>
                      <span className="text-[10px] text-ink-400 shrink-0">{n.type}</span>
                    </div>
                    <div className="text-[11px] text-ink-500 mt-0.5 line-clamp-2">
                      {noteCardPreview({ title: n.title, content: n.content, transcriptCount: n.transcript?.length ?? 0, hasAudio: n.hasAudio }, 100)}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="border-t border-paper-200 dark:border-ink-800 pt-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 mb-2">
                Unlinked Mentions ({unlinkedMentions.length})
              </div>
              {unlinkedMentions.length === 0 ? (
                <div className="text-ink-400">No unlinked mentions detected.</div>
              ) : (
                unlinkedMentions.map(({ note: n, snippet }) => (
                  <div
                    key={n.id}
                    className="p-2 mb-1.5 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => store.setActiveNoteId(n.id)}
                        className="font-medium truncate hover:text-accent-600 dark:hover:text-emerald-300 text-left"
                      >
                        {n.title || 'Untitled'}
                      </button>
                      {activeNote && (
                        <button
                          type="button"
                          onClick={() => {
                            const escaped = activeNote.title.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                            const updated = n.content.replace(
                              new RegExp(escaped, 'i'),
                              `[[${activeNote.title.trim()}]]`
                            );
                            store.updateNote(n.id, { content: updated }, true);
                            showToast(`Linked "${n.title}"`);
                          }}
                          className="r-tag px-1.5 py-0.5 text-[10px] bg-accent-50 dark:bg-accent-900/40 text-accent-600 dark:text-emerald-300 hover:bg-accent-600 hover:text-white shrink-0"
                        >
                          Link
                        </button>
                      )}
                    </div>
                    {snippet && (
                      <div className="text-[11px] text-ink-500 line-clamp-2">{snippet}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </aside>

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        onToast={showToast}
      />

      {/* Version History Modal */}
      {historyOpen && activeNote && (
        <VersionHistoryModal
          note={activeNote}
          isOpen={historyOpen}
          onClose={() => setHistoryOpen(false)}
          onRestore={(snap) => {
            setConfirmState({
              title: 'Restore Snapshot?',
              description: `Replace "${activeNote.title || 'Untitled note'}" with "${snap.reason}"? A safety snapshot of your current version will be saved automatically.`,
              confirmLabel: 'Restore Version',
              onConfirm: async () => {
                setConfirmState(null);
                pushUndoCheckpoint(activeNote.id, activeNote.title, activeNote.content);
                const ok = await store.restoreSnapshot(activeNote.id, snap.id);
                if (ok) {
                  setHistoryOpen(false);
                  showToast('Restored snapshot', () => handleUndo());
                } else {
                  showToast('Could not restore snapshot');
                }
              },
            });
          }}
          onCreateCopy={async (snap) => {
            const copyTitle = snap.title
              ? `${snap.title} (from ${snap.reason})`
              : `Note (from ${snap.reason})`;
            const newNote = await store.createNote({
              title: copyTitle,
              content: snap.content,
              folder: activeNote.folder,
              type: (snap.metadata?.type as NoteType) || activeNote.type,
              tags: Array.isArray(snap.metadata?.tags)
                ? (snap.metadata.tags as string[])
                : activeNote.tags,
            });
            if (newNote) {
              setHistoryOpen(false);
              showToast(`Created new note: "${newNote.title}"`);
            } else {
              showToast('Could not branch new note');
            }
          }}
          onDeleteSnapshot={(snap) => {
            setConfirmState({
              title: 'Delete Snapshot?',
              description: `Are you sure you want to delete snapshot "${snap.reason}"? This action cannot be undone.`,
              confirmLabel: 'Delete Snapshot',
              onConfirm: async () => {
                setConfirmState(null);
                const ok = await store.deleteSnapshot(activeNote.id, snap.id);
                if (ok) {
                  showToast('Snapshot deleted');
                } else {
                  showToast('Could not delete snapshot');
                }
              },
            });
          }}
          onToast={showToast}
        />
      )}

      {/* Actionable Command & Note Palette */}
      {paletteOpen && (() => {
        const q = paletteQuery.trim().toLowerCase();
        const commands = [
          {
            id: 'cmd-new-note',
            group: 'Action',
            label: 'New Note',
            hint: 'Create blank note',
            run: () => void store.createNote(),
          },
          {
            id: 'cmd-new-meeting',
            group: 'Action',
            label: 'New Meeting Note',
            hint: 'Meeting template',
            run: () =>
              void store.createNote({
                title: `Meeting — ${new Date().toISOString().slice(0, 10)}`,
                type: 'Meeting',
                tags: ['meeting'],
                content: '## Agenda\n- \n\n## Notes\n\n## Action Items\n- [ ] ',
              }),
          },
          {
            id: 'cmd-daily',
            group: 'Action',
            label: 'Open Today’s Daily Note',
            hint: 'Daily',
            run: () => void store.openOrCreateDailyNote(),
          },
          ...(importsRevoked
            ? []
            : [
                {
                  id: 'cmd-clip',
                  group: 'Action',
                  label: 'Clip Web Page',
                  hint: 'URL to Markdown',
                  run: () => setClipModalOpen(true),
                },
              ]),
          {
            id: 'cmd-import-export',
            group: 'Action',
            label: 'Import / Export Workspace',
            hint: importsRevoked ? 'Export only' : 'ZIP, MD, JSON, PDF',
            run: () => setImportExportOpen(true),
          },
          {
            id: 'cmd-calendar',
            group: 'Action',
            label: 'Open Calendar View',
            hint: 'Schedule & .ics',
            run: () => store.setView('calendar'),
          },
          {
            id: 'cmd-database',
            group: 'Action',
            label: 'Open Database View (Table & Board)',
            hint: 'Structured view',
            run: () => store.setView('database'),
          },
          {
            id: 'cmd-graph',
            group: 'Action',
            label: 'Open Knowledge Graph',
            hint: 'Wiki-links',
            run: () => store.setView('graph'),
          },
          {
            id: 'cmd-focus',
            group: 'Action',
            label: focusMode ? 'Exit Focus Mode' : 'Enter Focus Mode',
            hint: 'Distraction-free',
            run: toggleFocusMode,
          },
          {
            id: 'cmd-theme',
            group: 'Action',
            label: store.darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode',
            hint: 'Appearance',
            run: () => store.toggleDarkMode(),
          },
          {
            id: 'cmd-settings',
            group: 'Action',
            label: 'Workspace Settings',
            hint: 'Recipes, MCP & privacy',
            run: () => openSettings('recipes'),
          },
          ...(store.user?.isAdmin
            ? [
                {
                  id: 'cmd-admin',
                  group: 'Action',
                  label: 'Open Admin Console',
                  hint: 'Global AI & user management',
                  run: () => {
                    window.location.href = '/admin';
                  },
                },
              ]
            : []),
          {
            id: 'cmd-account',
            group: 'Action',
            label: 'Workspace Account',
            hint: store.user?.name || 'Local',
            run: () => setAccountModalOpen(true),
          },
        ].filter((c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));

        const noteItems = activeNotes
          .filter(
            (n) =>
              !q ||
              n.title.toLowerCase().includes(q) ||
              n.folder.toLowerCase().includes(q) ||
              n.tags.some((t) => t.toLowerCase().includes(q))
          )
          .slice(0, 12)
          .map((n) => ({
            id: `note-${n.id}`,
            group: 'Note',
            label: n.title || 'Untitled',
            hint: n.folder,
            run: () => {
              store.setView('all');
              store.setActiveNoteId(n.id);
            },
          }));

        const allItems = [...commands, ...noteItems];
        const safeIdx = Math.min(paletteIndex, Math.max(0, allItems.length - 1));

        return (
          <div
            onClick={() => {
              setPaletteOpen(false);
              setPaletteQuery('');
            }}
            className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/45 animate-backdrop-in"
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Command palette"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden animate-dialog-in"
            >
              <div className="flex items-center gap-2 px-3.5 h-11 border-b border-paper-200 dark:border-ink-800">
                <Search className="w-4 h-4 text-ink-400" />
                <input
                  autoFocus
                  value={paletteQuery}
                  onChange={(e) => {
                    setPaletteQuery(e.target.value);
                    setPaletteIndex(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' && allItems.length > 0) {
                      e.preventDefault();
                      setPaletteIndex((i) => (i + 1) % allItems.length);
                    } else if (e.key === 'ArrowUp' && allItems.length > 0) {
                      e.preventDefault();
                      setPaletteIndex((i) => (i - 1 + allItems.length) % allItems.length);
                    } else if (e.key === 'Enter' && allItems[safeIdx]) {
                      e.preventDefault();
                      allItems[safeIdx].run();
                      setPaletteOpen(false);
                      setPaletteQuery('');
                    } else if (e.key === 'Escape') {
                      setPaletteOpen(false);
                    }
                  }}
                  placeholder="Type a command or jump to a note..."
                  className="flex-1 bg-transparent text-sm focus:outline-none"
                />
              </div>
              <div className="max-h-72 overflow-y-auto p-2 space-y-0.5 text-xs">
                {allItems.length === 0 ? (
                  <div className="py-6 text-center text-ink-400">No matching commands or notes.</div>
                ) : (
                  allItems.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setPaletteIndex(idx)}
                      onClick={() => {
                        item.run();
                        setPaletteOpen(false);
                        setPaletteQuery('');
                      }}
                      className={`w-full text-left px-2.5 py-2 r-control flex items-center justify-between gap-2 ${
                        idx === safeIdx
                          ? 'bg-paper-100 dark:bg-ink-800'
                          : 'hover:bg-paper-100 dark:hover:bg-ink-800'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="r-tag px-1.5 py-0.5 text-[9px] uppercase tracking-wider bg-paper-200/80 dark:bg-ink-700 text-ink-600 dark:text-paper-300 shrink-0">
                          {item.group}
                        </span>
                        <span className="font-medium truncate">{item.label}</span>
                      </span>
                      <span className="text-ink-400 shrink-0">{item.hint}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        );
      })()}

      <WebClipModal
        open={clipModalOpen}
        onClose={() => setClipModalOpen(false)}
        onClip={store.clipWebPage}
        onToast={showToast}
        disabledReason={importsRevoked ? serviceBlockedMessage('imports') : undefined}
      />

      <ImportExportModal
        open={importExportOpen}
        activeNoteId={activeNote?.id || null}
        onClose={() => setImportExportOpen(false)}
        onImport={store.importFiles}
        onMediaImported={store.hydrate}
        onToast={showToast}
        disabledReason={importsRevoked ? serviceBlockedMessage('imports') : undefined}
      />

      <AccountModal
        open={accountModalOpen}
        user={store.user}
        onClose={() => setAccountModalOpen(false)}
        onLogin={store.authLogin}
        onRegister={store.authRegister}
        onForgotPassword={store.authForgotPassword}
        onLogout={store.authLogout}
        onToast={showToast}
      />

      <EmailShareModal
        open={Boolean(emailShareNote)}
        noteTitle={emailShareNote?.title || 'Untitled Note'}
        hasShareLink={Boolean(emailShareNote?.shareToken)}
        onClose={() => setEmailShareNoteId(null)}
        onSend={handleSendShareEmail}
        onToast={showToast}
      />

      <TranscriptCorrectionModal
        open={transcriptCorrectOpen}
        noteId={activeNote?.id || null}
        model={activeChatModelId || undefined}
        transcript={activeNote?.transcript || []}
        onClose={() => setTranscriptCorrectOpen(false)}
        onApplied={(updatedCount, skippedCount) => {
          if (updatedCount > 0) {
            showToast(
              `Corrected ${updatedCount} transcript segment${updatedCount === 1 ? '' : 's'}${
                skippedCount > 0 ? ` · ${skippedCount} skipped` : ''
              }`
            );
          }
        }}
        onToast={showToast}
      />

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => confirmState?.onConfirm()}
      />

      <NewNotebookPrompt
        open={Boolean(notebookPrompt)}
        notebookName={notebookPrompt?.notebook.name ?? ''}
        noteTitle={notebookPrompt?.noteTitle ?? ''}
        busy={notebookPromptBusy}
        onMove={moveOpenNoteIntoNewNotebook}
        onCreateNote={() => void createNoteInNewNotebook()}
        onSkip={skipNotebookPrompt}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium shadow-lg flex items-center gap-3 animate-toast-in"
        >
          <span>{toast.msg}</span>
          {toast.onUndo && (
            <button
              type="button"
              onClick={() => {
                const fn = toast.onUndo;
                setToast(null);
                fn?.();
              }}
              className="r-tag px-2 py-0.5 bg-paper-50/15 dark:bg-ink-900/15 hover:bg-paper-50/25 dark:hover:bg-ink-900/25 font-semibold underline-offset-2 hover:underline"
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
