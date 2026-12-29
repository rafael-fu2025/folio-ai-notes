'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckSquare,
  Download,
  FilePlus2,
  FileText,
  Film,
  FolderInput,
  FolderPlus,
  Globe,
  Image as ImageIcon,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  Printer,
  Upload,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import { AuthUser } from '@/lib/types';
import { SERVICE_CATALOG } from '@/lib/services';
import { Modal } from '@/components/ui/Modal';
import { TurnstileWidget } from '@/components/auth/TurnstileWidget';

/* ── Web Clipper Modal ─────────────────────────────────────────── */

interface WebClipModalProps {
  open: boolean;
  onClose: () => void;
  onClip: (url: string, folder?: string) => Promise<{ ok: boolean; error?: string }>;
  onToast: (msg: string) => void;
  /** When set, clipping is blocked by account service access and this notice is shown. */
  disabledReason?: string;
}

export function WebClipModal({ open, onClose, onClip, onToast, disabledReason }: WebClipModalProps) {
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState('Reading');
  const [clipping, setClipping] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setUrl('');
      setFolder('Reading');
      setErr(null);
    }
  }, [open]);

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
    <Modal open={open} onClose={onClose} title={<span className="inline-flex items-center gap-2"><Globe className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />Clip Web Page</span>} className="max-w-md" busy={clipping}>
      <div className="p-5 space-y-4">

        <p className="text-xs text-ink-500">
          Paste any article or documentation URL to extract its readable content into a Markdown note.
        </p>

        {disabledReason ? (
          <div
            role="alert"
            className="p-3 r-control border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300"
          >
            {disabledReason}
          </div>
        ) : (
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
        )}
      </div>
    </Modal>
  );
}

/* ── New Notebook Prompt ───────────────────────────────────────── */

interface NewNotebookPromptProps {
  open: boolean;
  notebookName: string;
  noteTitle: string;
  busy?: boolean;
  /** Move the note that was open when the notebook was created into it. */
  onMove: () => void;
  /** Leave that note where it is and start a new note in the notebook. */
  onCreateNote: () => void;
  /** Just open the (empty) notebook. */
  onSkip: () => void;
}

/**
 * Asked right after a notebook is created while a note was open: a notebook is
 * a folder of notes, so the user chooses whether the open note moves into it
 * or a fresh note is started there. Nothing is deleted either way.
 */
export function NewNotebookPrompt({
  open,
  notebookName,
  noteTitle,
  busy = false,
  onMove,
  onCreateNote,
  onSkip,
}: NewNotebookPromptProps) {
  const moveRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Modal
      open={open}
      onClose={onSkip}
      busy={busy}
      className="max-w-md"
      title={
        <span className="inline-flex items-center gap-2">
          <FolderPlus className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
          Notebook &ldquo;{notebookName}&rdquo; is ready
        </span>
      }
      initialFocusRef={moveRef}
      footer={
        <div className="px-4 py-3 bg-paper-50 dark:bg-ink-950/60 border-t border-paper-200 dark:border-ink-800 flex flex-col gap-2">
          <button
            ref={moveRef}
            type="button"
            disabled={busy}
            onClick={onMove}
            className="h-9 px-3.5 r-control text-xs font-medium text-white bg-ink-900 hover:bg-ink-800 dark:bg-paper-100 dark:hover:bg-paper-200 dark:text-ink-950 inline-flex items-center justify-center gap-1.5 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
          >
            <FolderInput className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              Move &ldquo;{noteTitle}&rdquo; to {notebookName}
            </span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCreateNote}
            className="h-9 px-3.5 r-control text-xs font-medium border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
          >
            <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Create a new note in {notebookName}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onSkip}
            className="h-7 text-[11px] text-ink-500 dark:text-ink-400 hover:text-ink-800 dark:hover:text-paper-100 r-control disabled:opacity-60"
          >
            Skip — open &ldquo;{notebookName}&rdquo; empty
          </button>
        </div>
      }
    >
      <div className="p-5 text-xs text-ink-600 dark:text-paper-200 leading-relaxed">
        <p>
          You have{' '}
          <span className="font-semibold text-ink-900 dark:text-paper-50">
            &ldquo;{noteTitle}&rdquo;
          </span>{' '}
          open. What would you like to do in the new notebook?
        </p>
        <p className="mt-1.5 text-ink-500 dark:text-ink-400">
          Moving keeps the note&rsquo;s content and history. Nothing is deleted either way.
        </p>
      </div>
    </Modal>
  );
}

/* ── Email Share Link Modal ────────────────────────────────────── */

interface EmailShareModalProps {
  open: boolean;
  noteTitle: string;
  /** Whether the note already has a public share link. */
  hasShareLink: boolean;
  busy?: boolean;
  onClose: () => void;
  onSend: (
    to: string,
    message: string
  ) => Promise<{ ok: boolean; error?: string; sentTo?: string }>;
  onToast: (msg: string) => void;
}

/**
 * "Email Share Link…" dialog: sends the note's public share URL to a recipient
 * using the workspace SMTP settings. The share link is created (or reused) by
 * the server as part of sending.
 */
export function EmailShareModal({
  open,
  noteTitle,
  hasShareLink,
  busy = false,
  onClose,
  onSend,
  onToast,
}: EmailShareModalProps) {
  const [to, setTo] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const toRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setTo('');
      setMessage('');
      setErr(null);
      setSentTo(null);
      setSending(false);
    }
  }, [open]);

  const isBusy = busy || sending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    const target = to.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setErr('Enter a valid recipient email address.');
      return;
    }
    setSending(true);
    setErr(null);
    try {
      const res = await onSend(target, message.trim());
      if (!res.ok) {
        setErr(res.error || 'Could not send the email.');
        return;
      }
      const delivered = res.sentTo || target;
      setSentTo(delivered);
      onToast(`Share link emailed to ${delivered}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={isBusy}
      className="max-w-md"
      title={
        <span className="inline-flex items-center gap-2">
          <Mail className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
          Email share link
        </span>
      }
      initialFocusRef={toRef}
    >
      {sentTo ? (
        <div className="p-5 space-y-4 text-xs">
          <div
            role="status"
            className="p-3 r-control text-xs text-accent-700 dark:text-emerald-300 bg-accent-50 dark:bg-accent-900/40 border border-accent-600/25 flex items-start gap-2"
          >
            <CheckSquare className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              The share link for &ldquo;{noteTitle || 'Untitled Note'}&rdquo; was sent to{' '}
              <span className="font-semibold">{sentTo}</span>.
            </span>
          </div>
          <p className="text-ink-500 dark:text-ink-400">
            The recipient can open the link without a Folio account. You can revoke the link at any time from the note menu.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setSentTo(null);
                setTo('');
                setMessage('');
              }}
              className="h-8 px-3 r-control text-xs font-medium border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800"
            >
              Send another
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 r-control text-xs font-medium bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 hover:bg-ink-800 dark:hover:bg-paper-200"
            >
              Done
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="p-5 space-y-3 text-xs">
          <div className="p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 flex items-start gap-2 text-ink-600 dark:text-paper-200">
            <FileText className="w-3.5 h-3.5 shrink-0 mt-0.5 text-ink-400" aria-hidden="true" />
            <div className="min-w-0">
              <div className="font-semibold truncate text-ink-950 dark:text-paper-50">
                {noteTitle || 'Untitled Note'}
              </div>
              <div className="text-[11px] text-ink-500 dark:text-ink-400">
                {hasShareLink
                  ? 'The existing public share link will be emailed.'
                  : 'A public read-only share link will be created and emailed.'}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="folio-share-email-to" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
              Recipient email
            </label>
            <input
              ref={toRef}
              id="folio-share-email-to"
              type="email"
              required
              autoComplete="email"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                if (err) setErr(null);
              }}
              placeholder="name@example.com"
              className="w-full h-9 px-3 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="folio-share-email-message" className="block text-[11px] font-medium text-ink-700 dark:text-paper-200">
              Message <span className="font-normal text-ink-500">(optional)</span>
            </label>
            <textarea
              id="folio-share-email-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
              maxLength={1000}
              placeholder="Add a short note for the recipient…"
              className="w-full px-3 py-2 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 resize-none"
            />
          </div>

          {err && (
            <div
              role="alert"
              className="p-2.5 r-control text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 flex items-start gap-2"
            >
              <X className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{err}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isBusy}
              className="h-8 px-3 r-control text-xs font-medium border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              aria-busy={sending}
              className="h-8 px-3.5 r-control text-xs font-medium bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 hover:bg-ink-800 dark:hover:bg-paper-200 inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>Send link</span>
            </button>
          </div>
        </form>
      )}
    </Modal>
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
  /** When set, import controls are disabled (export stays available). */
  disabledReason?: string;
}

export function ImportExportModal({
  open,
  activeNoteId,
  onClose,
  onImport,
  onMediaImported,
  onToast,
  disabledReason,
}: ImportExportModalProps) {
  const [importing, setImporting] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoBusy, setVideoBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setVideoUrl('');
      setVideoBusy(false);
      setOcrBusy(false);
      setImporting(false);
    }
  }, [open]);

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
    <Modal open={open} onClose={onClose} title={<span className="inline-flex items-center gap-2"><Archive className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />Import &amp; Export</span>} className="max-w-md" busy={importing || ocrBusy || videoBusy}>
      <div className="p-5 space-y-4">

        {disabledReason && (
          <div
            role="alert"
            className="p-3 r-control border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300"
          >
            {disabledReason}
          </div>
        )}

        {!disabledReason && (
        <>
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
        </>
        )}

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
    </Modal>
  );
}

/* ── Account / Auth Modal ──────────────────────────────────────── */

interface AccountModalProps {
  open: boolean;
  user: AuthUser | null;
  onClose: () => void;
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
  onForgotPassword?: (
    email: string,
    turnstileToken?: string
  ) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onLogout: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function AccountModal({
  open,
  user,
  onClose,
  onLogin,
  onRegister,
  onForgotPassword,
  onLogout,
  onToast,
}: AccountModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [forgotBusy, setForgotBusy] = useState(false);
  const [forgotMsg, setForgotMsg] = useState<string | null>(null);
  const [authProviders, setAuthProviders] = useState<{
    google: boolean;
    github: boolean;
    turnstileSiteKey: string | null;
  }>({ google: false, github: false, turnstileSiteKey: null });
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);

  const isSignedInAccount = Boolean(user && !user.isDefaultLocal);

  useEffect(() => {
    if (open) {
      setMode('login');
      setName('');
      setEmail('');
      setPassword('');
      setMfaRequired(false);
      setTotpCode('');
      setErr(null);
      setBusy(false);
      setForgotBusy(false);
      setForgotMsg(null);
      setTurnstileToken('');
      setTurnstileReset((k) => k + 1);
    }
  }, [open]);

  useEffect(() => {
    if (!open || isSignedInAccount) return;
    let cancelled = false;
    fetch('/api/auth/providers', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { google?: boolean; github?: boolean; turnstileSiteKey?: string | null } | null) => {
        if (!cancelled && data) {
          setAuthProviders({
            google: Boolean(data.google),
            github: Boolean(data.github),
            turnstileSiteKey: data.turnstileSiteKey || null,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, isSignedInAccount]);

  if (!open) return null;

  const resetTurnstile = () => {
    if (authProviders.turnstileSiteKey) {
      setTurnstileToken('');
      setTurnstileReset((k) => k + 1);
    }
  };

  const handleForgotPassword = async () => {
    const target = email.trim();
    if (!onForgotPassword) return;
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setErr('Enter your email address first, then choose “Forgot password?”.');
      return;
    }
    if (authProviders.turnstileSiteKey && !turnstileToken) {
      setErr('Please complete the bot verification check first.');
      return;
    }
    setForgotBusy(true);
    setErr(null);
    setForgotMsg(null);
    try {
      const res = await onForgotPassword(target, turnstileToken || undefined);
      resetTurnstile();
      if (res.ok) {
        setForgotMsg(
          res.message || 'If an account exists for that email, a password reset link is on its way.'
        );
        onToast('Password reset email requested.');
      } else {
        setErr(res.error || 'Could not send the reset email.');
      }
    } finally {
      setForgotBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authProviders.turnstileSiteKey && !turnstileToken) {
      setErr('Please complete the bot verification check.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      if (mode === 'register') {
        const res = await onRegister(
          name.trim(),
          email.trim(),
          password,
          turnstileToken || undefined
        );
        if (res.ok) {
          onToast('Account created and signed in.');
          setPassword('');
          onClose();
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
        turnstileToken || undefined
      );
      if (res.ok) {
        onToast('Signed in.');
        setPassword('');
        setTotpCode('');
        setMfaRequired(false);
        onClose();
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
    <Modal open={open} onClose={onClose} title={<span className="inline-flex items-center gap-2"><User className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />Workspace Account</span>} className="max-w-sm" busy={busy}>
      <div className="p-5 space-y-4">

        {isSignedInAccount && user ? (
          <div className="space-y-4">
            <div className="p-3 r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950">
              <div className="text-xs font-semibold">{user.name}</div>
              <div className="text-[11px] text-ink-500">{user.email}</div>
              <div className="text-[10px] text-accent-600 dark:text-emerald-300 mt-1">
                Private workspace isolated to this account.
              </div>
              {Array.isArray(user.disabledServices) && user.disabledServices.length > 0 && (
                <div className="mt-2 pt-2 border-t border-paper-200 dark:border-ink-800 text-[10px] text-amber-800 dark:text-amber-300">
                  Disabled for your account:{' '}
                  {user.disabledServices
                    .map((key) => SERVICE_CATALOG.find((s) => s.key === key)?.label || key)
                    .join(', ')}
                </div>
              )}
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
                  setMfaRequired(false);
                  setTotpCode('');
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
                  setMfaRequired(false);
                  setTotpCode('');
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
              {mode === 'login' && mfaRequired && (
                <div className="space-y-1">
                  <input
                    type="text"
                    required
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="6-digit 2FA or recovery code"
                    className="w-full h-9 px-3 r-control text-xs font-mono tracking-wider placeholder:font-sans placeholder:tracking-normal bg-paper-50 dark:bg-ink-950 border border-accent-600/60 focus:outline-none focus:border-accent-600"
                  />
                  <p className="text-[10px] text-ink-500">
                    Enter your authenticator app code or a recovery code.
                  </p>
                </div>
              )}
              {mode === 'login' && onForgotPassword && (
                <div className="flex justify-end -mt-0.5">
                  <button
                    type="button"
                    disabled={forgotBusy || busy}
                    onClick={() => void handleForgotPassword()}
                    className="text-[11px] font-medium text-accent-600 dark:text-emerald-300 hover:underline disabled:opacity-50 inline-flex items-center gap-1"
                  >
                    {forgotBusy && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                    <span>Forgot password?</span>
                  </button>
                </div>
              )}
              {forgotMsg && (
                <div
                  role="status"
                  className="p-2 r-control text-[11px] text-accent-700 dark:text-emerald-300 bg-accent-50 dark:bg-accent-900/40 border border-accent-600/25"
                >
                  {forgotMsg}
                </div>
              )}
              {authProviders.turnstileSiteKey && (
                <div className="pt-1 flex justify-center">
                  <TurnstileWidget
                    siteKey={authProviders.turnstileSiteKey}
                    darkMode={
                      typeof document !== 'undefined' &&
                      document.documentElement.classList.contains('dark')
                    }
                    resetKey={turnstileReset}
                    onToken={setTurnstileToken}
                    onExpire={() => setTurnstileToken('')}
                  />
                </div>
              )}
              {err && <div className="text-xs text-red-600 dark:text-red-400">{err}</div>}
              <button
                type="submit"
                disabled={busy || (Boolean(authProviders.turnstileSiteKey) && !turnstileToken)}
                className="w-full h-9 px-3 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : mode === 'register' ? (
                  <UserPlus className="w-3.5 h-3.5" />
                ) : (
                  <LogIn className="w-3.5 h-3.5" />
                )}
                {mode === 'register' ? 'Create Account' : mfaRequired ? 'Verify & Sign In' : 'Sign In'}
              </button>
              {(authProviders.google || authProviders.github) && (
                <div className="pt-2 space-y-2">
                  <div className="flex items-center gap-2 text-[10px] text-ink-400">
                    <span className="flex-1 h-px bg-paper-200 dark:bg-ink-800" />
                    <span>or continue with</span>
                    <span className="flex-1 h-px bg-paper-200 dark:bg-ink-800" />
                  </div>
                  <div className="grid grid-cols-1 gap-1.5">
                    {authProviders.google && (
                      <button
                        type="button"
                        onClick={() => window.location.assign('/api/auth/oauth/google')}
                        className="w-full h-8 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center justify-center font-medium"
                      >
                        Continue with Google
                      </button>
                    )}
                    {authProviders.github && (
                      <button
                        type="button"
                        onClick={() => window.location.assign('/api/auth/oauth/github')}
                        className="w-full h-8 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center justify-center font-medium"
                      >
                        Continue with GitHub
                      </button>
                    )}
                  </div>
                </div>
              )}
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
}
