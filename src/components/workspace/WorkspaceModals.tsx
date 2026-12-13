'use client';

import React, { useRef, useState } from 'react';
import {
  Archive,
  Download,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Loader2,
  LogIn,
  LogOut,
  Printer,
  Upload,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import { AuthUser } from '@/lib/types';

/* ── Web Clipper Modal ─────────────────────────────────────────── */

interface WebClipModalProps {
  open: boolean;
  onClose: () => void;
  onClip: (url: string, folder?: string) => Promise<{ ok: boolean; error?: string }>;
  onToast: (msg: string) => void;
}

export function WebClipModal({ open, onClose, onClip, onToast }: WebClipModalProps) {
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState('Reading');
  const [clipping, setClipping] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setClipping(true);
    setErr(null);
    try {
      const res = await onClip(url.trim(), folder.trim() || 'Reading');
      if (res.ok) {
        onToast('Web page clipped into a new note.');
        setUrl('');
        onClose();
      } else {
        setErr(res.error || 'Could not clip page.');
      }
    } finally {
      setClipping(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 animate-backdrop-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md r-panel bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 shadow-2xl p-5 space-y-4 animate-dialog-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Globe className="w-4 h-4 text-accent-600 dark:text-emerald-300" />
            Clip Web Page
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 r-control hover:bg-paper-100 dark:hover:bg-ink-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-ink-500">
          Paste any article or documentation URL to extract its readable content into a Markdown note.
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium mb-1">Web Page URL</label>
            <input
              type="url"
              required
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/article"
              className="w-full h-9 px-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Save to Notebook</label>
            <input
              type="text"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder="Reading"
              className="w-full h-9 px-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
            />
          </div>
          {err && <div className="text-xs text-red-600 dark:text-red-400">{err}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 r-control text-xs border border-paper-300 dark:border-ink-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={clipping}
              className="h-8 px-3.5 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center gap-1.5"
            >
              {clipping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
              Clip Page
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ── Import / Export Modal ─────────────────────────────────────── */

interface ImportExportModalProps {
  open: boolean;
  activeNoteId: string | null;
  onClose: () => void;
  onImport: (
    files: Array<{ name: string; content: string }>
  ) => Promise<{ ok: boolean; count: number; error?: string }>;
  onMediaImported?: () => Promise<void> | void;
  onToast: (msg: string) => void;
}

export function ImportExportModal({
  open,
  activeNoteId,
  onClose,
  onImport,
  onMediaImported,
  onToast,
}: ImportExportModalProps) {
  const [importing, setImporting] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoBusy, setVideoBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    if (selected.length === 0) return;
    setImporting(true);
    try {
      const payload = await Promise.all(
        selected.map(async (f) => ({
          name: f.name,
          content: await f.text(),
        }))
      );
      const res = await onImport(payload);
      if (res.ok) {
        onToast(`Imported ${res.count} note${res.count === 1 ? '' : 's'}.`);
        onClose();
      } else {
        onToast(res.error || 'Import failed.');
      }
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleImageOcr = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setOcrBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/media/import', { method: 'POST', body: fd });
      const data = (await res.json()) as { note?: { title: string }; error?: string };
      if (!res.ok) {
        onToast(data.error || 'Could not read text from image.');
      } else {
        onToast(`Imported text from "${file.name}"`);
        await onMediaImported?.();
        onClose();
      }
    } catch {
      onToast('Network error while scanning image.');
    } finally {
      setOcrBusy(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const handleVideoImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!videoUrl.trim() || videoBusy) return;
    setVideoBusy(true);
    try {
      const res = await fetch('/api/media/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: videoUrl.trim() }),
      });
      const data = (await res.json()) as { note?: { title: string }; error?: string };
      if (!res.ok) {
        onToast(data.error || 'Could not import video link.');
      } else {
        onToast(`Imported video "${data.note?.title || 'Media Note'}"`);
        setVideoUrl('');
        await onMediaImported?.();
        onClose();
      }
    } catch {
      onToast('Network error while importing video.');
    } finally {
      setVideoBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 animate-backdrop-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md r-panel bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 shadow-2xl p-5 space-y-4 animate-dialog-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Archive className="w-4 h-4 text-accent-600 dark:text-emerald-300" />
            Import & Export
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 r-control hover:bg-paper-100 dark:hover:bg-ink-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Import Notes
          </div>
          <p className="text-xs text-ink-500">
            Select one or more Markdown (`.md`), plain text (`.txt`), or Folio backup (`.json`) files. YAML frontmatter tags and folders are imported automatically.
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".md,.markdown,.txt,.json"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="w-full h-9 px-3 r-control text-xs border border-dashed border-paper-300 dark:border-ink-700 hover:border-accent-600 hover:bg-paper-50 dark:hover:bg-ink-800 inline-flex items-center justify-center gap-2"
          >
            {importing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            Choose .md, .txt, or .json Files
          </button>
        </div>

        <div className="space-y-2.5 pt-3 border-t border-paper-200 dark:border-ink-800">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Scan Photo / Import Video Link
          </div>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageOcr}
            className="hidden"
          />
          <button
            type="button"
            disabled={ocrBusy}
            onClick={() => imageInputRef.current?.click()}
            className="w-full h-9 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center justify-center gap-2"
          >
            {ocrBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ImageIcon className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-300" />
            )}
            <span>{ocrBusy ? 'Reading text from image…' : 'Scan Photo / Whiteboard / Receipt (OCR)'}</span>
          </button>
          <form onSubmit={handleVideoImport} className="flex items-center gap-2">
            <input
              type="url"
              value={videoUrl}
              onChange={(e) => setVideoUrl(e.target.value)}
              placeholder="Paste YouTube or video URL..."
              className="flex-1 h-8 px-2.5 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
            />
            <button
              type="submit"
              disabled={videoBusy || !videoUrl.trim()}
              className="h-8 px-3 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
            >
              {videoBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
              <span>Import</span>
            </button>
          </form>
        </div>

        <div className="space-y-2 pt-3 border-t border-paper-200 dark:border-ink-800">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            Export Workspace
          </div>
          <div className="grid grid-cols-1 gap-2">
            <a
              href="/api/export?format=zip"
              download
              className="h-9 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-between"
            >
              <span className="inline-flex items-center gap-2 font-medium">
                <Download className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-300" />
                Download All Notes (Markdown ZIP)
              </span>
              <span className="text-[10px] text-ink-400">.zip</span>
            </a>
            <a
              href="/api/export?format=json"
              download
              className="h-9 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-between"
            >
              <span className="inline-flex items-center gap-2 font-medium">
                <FileText className="w-3.5 h-3.5 text-ink-500" />
                Download Workspace Backup
              </span>
              <span className="text-[10px] text-ink-400">.json</span>
            </a>
            {activeNoteId && (
              <>
                <a
                  href={`/api/export?noteId=${encodeURIComponent(activeNoteId)}`}
                  download
                  className="h-9 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-between"
                >
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Download className="w-3.5 h-3.5 text-ink-500" />
                    Export Current Note
                  </span>
                  <span className="text-[10px] text-ink-400">.md</span>
                </a>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    setTimeout(() => window.print(), 150);
                  }}
                  className="h-9 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-between"
                >
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Printer className="w-3.5 h-3.5 text-ink-500" />
                    Print / Save Current Note as PDF
                  </span>
                  <span className="text-[10px] text-ink-400">PDF</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Account / Auth Modal ──────────────────────────────────────── */

interface AccountModalProps {
  open: boolean;
  user: AuthUser | null;
  onClose: () => void;
  onLogin: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  onRegister: (name: string, email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  onLogout: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function AccountModal({
  open,
  user,
  onClose,
  onLogin,
  onRegister,
  onLogout,
  onToast,
}: AccountModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!open) return null;

  const isSignedInAccount = Boolean(user && !user.isDefaultLocal);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const res =
        mode === 'register'
          ? await onRegister(name.trim(), email.trim(), password)
          : await onLogin(email.trim(), password);
      if (res.ok) {
        onToast(mode === 'register' ? 'Account created and signed in.' : 'Signed in.');
        setPassword('');
        onClose();
      } else {
        setErr(res.error || 'Authentication failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 animate-backdrop-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm r-panel bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 shadow-2xl p-5 space-y-4 animate-dialog-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <User className="w-4 h-4 text-accent-600 dark:text-emerald-300" />
            Workspace Account
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 r-control hover:bg-paper-100 dark:hover:bg-ink-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isSignedInAccount && user ? (
          <div className="space-y-4">
            <div className="p-3 r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950">
              <div className="text-xs font-semibold">{user.name}</div>
              <div className="text-[11px] text-ink-500">{user.email}</div>
              <div className="text-[10px] text-accent-600 dark:text-emerald-300 mt-1">
                Private workspace isolated to this account.
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onLogout();
                  onToast('Signed out to Local Workspace.');
                  onClose();
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full h-9 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center justify-center gap-2"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
              Sign Out to Local Workspace
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-ink-500">
              You are currently using the default Local Workspace. Sign in or create an account to keep separate private workspaces.
            </p>
            <div className="flex bg-paper-100 dark:bg-ink-800 p-0.5 r-control text-xs">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setErr(null);
                }}
                className={`flex-1 py-1 r-tag ${
                  mode === 'login' ? 'bg-white dark:bg-ink-900 font-medium shadow-sm' : 'text-ink-500'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setErr(null);
                }}
                className={`flex-1 py-1 r-tag ${
                  mode === 'register' ? 'bg-white dark:bg-ink-900 font-medium shadow-sm' : 'text-ink-500'
                }`}
              >
                Create Account
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-2.5">
              {mode === 'register' && (
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  className="w-full h-9 px-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
                />
              )}
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                className="w-full h-9 px-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 6 characters)"
                className="w-full h-9 px-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
              />
              {err && <div className="text-xs text-red-600 dark:text-red-400">{err}</div>}
              <button
                type="submit"
                disabled={busy}
                className="w-full h-9 px-3 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center justify-center gap-1.5"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : mode === 'register' ? (
                  <UserPlus className="w-3.5 h-3.5" />
                ) : (
                  <LogIn className="w-3.5 h-3.5" />
                )}
                {mode === 'register' ? 'Create Account' : 'Sign In'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
