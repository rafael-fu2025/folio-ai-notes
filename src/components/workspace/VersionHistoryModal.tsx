'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkNoteImages } from '@/lib/remarkNoteImages';
import {
  Check,
  Clock,
  Copy,
  Eye,
  FileCode2,
  FileText,
  GitBranch,
  History,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  Split,
  Trash2,
  X,
} from 'lucide-react';
import type { Note, NoteSnapshot } from '@/lib/types';
import { formatRelativeTime } from '@/lib/parsers/noteParser';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import {
  computeLineDiff,
  groupSnapshotsByDate,
  pairDiffLinesForSideBySide,
  summarizeMetadataChanges,
  type DiffLine,
  type WordSpan,
} from '@/lib/noteDiff';

interface VersionHistoryModalProps {
  note: Note;
  isOpen: boolean;
  onClose: () => void;
  onRestore: (snapshot: NoteSnapshot) => void;
  onCreateCopy: (snapshot: NoteSnapshot) => void;
  onDeleteSnapshot: (snapshot: NoteSnapshot) => void;
  onToast: (msg: string) => void;
}

type ViewMode = 'diff' | 'split' | 'preview';
type CompareTarget = 'current' | 'older';

interface DiffSide {
  title: string;
  content: string;
  label: string;
  metadata?: Record<string, unknown> | null;
}

export function VersionHistoryModal({
  note,
  isOpen,
  onClose,
  onRestore,
  onCreateCopy,
  onDeleteSnapshot,
  onToast,
}: VersionHistoryModalProps) {
  // Narrow subscriptions: snapshot actions are stable, so unrelated store
  // updates (notes, AI streaming, etc.) no longer re-render this modal.
  const saveSnapshot = useWorkspaceStore((s) => s.saveSnapshot);
  const renameSnapshot = useWorkspaceStore((s) => s.renameSnapshot);
  const loadNoteSnapshots = useWorkspaceStore((s) => s.loadNoteSnapshots);

  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);

  // The workspace payload only carries snapshot summaries. Load full snapshot
  // bodies the first time the modal opens for a note.
  useEffect(() => {
    if (!isOpen) return;
    if (note.snapshotsLoaded) return;
    let cancelled = false;
    setSnapshotsLoading(true);
    setSnapshotsError(null);
    void loadNoteSnapshots(note.id).then((ok) => {
      if (cancelled) return;
      setSnapshotsLoading(false);
      if (!ok) setSnapshotsError('Could not load version history.');
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, note.id, note.snapshotsLoaded, loadNoteSnapshots]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('diff');
  const [compareTarget, setCompareTarget] = useState<CompareTarget>('current');
  const [previewRaw, setPreviewRaw] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Snapshot creation bar in left panel
  const [newLabel, setNewLabel] = useState('');
  const [savingSnapshot, setSavingSnapshot] = useState(false);

  // Inline rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Focus rename input on rename trigger
  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  // Keep selected snapshot valid and memoize snapshot list to prevent extra renders
  const snapshots = useMemo(() => note.snapshots || [], [note.snapshots]);
  useEffect(() => {
    if (snapshots.length === 0) {
      setSelectedId(null);
    } else if (!selectedId || !snapshots.some((s) => s.id === selectedId)) {
      setSelectedId(snapshots[0].id);
    }
  }, [snapshots, selectedId]);

  // Filter snapshots by search query (reason, title, or content)
  const filteredSnapshots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return snapshots;
    return snapshots.filter((s) => {
      const matchReason = s.reason.toLowerCase().includes(q);
      const matchTitle = (s.title || '').toLowerCase().includes(q);
      const matchContent = (s.content || '').toLowerCase().includes(q);
      return matchReason || matchTitle || matchContent;
    });
  }, [snapshots, searchQuery]);

  // Group filtered snapshots by date bucket
  const groupedSnapshots = useMemo(() => {
    return groupSnapshotsByDate(filteredSnapshots);
  }, [filteredSnapshots]);

  // Precompute compact diff stats against current note for sidebar badges
  const diffStatsMap = useMemo(() => {
    const map = new Map<
      string,
      { added: number; removed: number; identical: boolean; titleChanged: boolean }
    >();
    for (let idx = 0; idx < snapshots.length; idx++) {
      const s = snapshots[idx];
      const titleChanged = (s.title || '') !== (note.title || '');
      if (s.content === note.content && !titleChanged) {
        map.set(s.id, { added: 0, removed: 0, identical: true, titleChanged: false });
      } else {
        const diff = computeLineDiff(s.content, note.content);
        const identical = diff.added === 0 && diff.removed === 0 && !titleChanged;
        map.set(s.id, {
          added: diff.added,
          removed: diff.removed,
          identical,
          titleChanged,
        });
      }
    }
    return map;
  }, [snapshots, note.content, note.title]);

  const selectedSnapshot = useMemo(() => {
    return snapshots.find((s) => s.id === selectedId) || null;
  }, [snapshots, selectedId]);

  // Resolve target version to compare against
  const olderSnapshot = useMemo(() => {
    if (!selectedSnapshot) return null;
    const curIdx = snapshots.findIndex((s) => s.id === selectedSnapshot.id);
    if (curIdx < 0 || curIdx >= snapshots.length - 1) return null;
    return snapshots[curIdx + 1];
  }, [snapshots, selectedSnapshot]);

  // Chronological diff direction:
  // When compareTarget === 'older': oldSide = olderSnapshot, newSide = selectedSnapshot
  // When compareTarget === 'current': oldSide = selectedSnapshot, newSide = Current Note
  const { oldSide, newSide } = useMemo<{ oldSide: DiffSide; newSide: DiffSide }>(() => {
    if (!selectedSnapshot) {
      const fallback: DiffSide = {
        title: note.title || 'Untitled note',
        content: note.content || '',
        label: 'Current Note',
        metadata: {
          type: note.type,
          tags: note.tags,
          pinned: note.pinned,
          archived: note.archived,
        },
      };
      return { oldSide: fallback, newSide: fallback };
    }

    if (compareTarget === 'older' && olderSnapshot) {
      return {
        oldSide: {
          title: olderSnapshot.title || 'Untitled note',
          content: olderSnapshot.content,
          label: `Older Version (${olderSnapshot.reason})`,
          metadata: olderSnapshot.metadata,
        },
        newSide: {
          title: selectedSnapshot.title || 'Untitled note',
          content: selectedSnapshot.content,
          label: `Selected: ${selectedSnapshot.reason}`,
          metadata: selectedSnapshot.metadata,
        },
      };
    }

    return {
      oldSide: {
        title: selectedSnapshot.title || 'Untitled note',
        content: selectedSnapshot.content,
        label: `Selected: ${selectedSnapshot.reason}`,
        metadata: selectedSnapshot.metadata,
      },
      newSide: {
        title: note.title || 'Untitled note',
        content: note.content,
        label: 'Current Note',
        metadata: {
          type: note.type,
          tags: note.tags,
          pinned: note.pinned,
          archived: note.archived,
        },
      },
    };
  }, [
    selectedSnapshot,
    compareTarget,
    olderSnapshot,
    note.title,
    note.content,
    note.type,
    note.tags,
    note.pinned,
    note.archived,
  ]);

  // Compute line diff between oldSide and newSide
  const lineDiff = useMemo(() => {
    return computeLineDiff(oldSide.content, newSide.content);
  }, [oldSide.content, newSide.content]);

  // Pair lines for side-by-side split view
  const sideBySideRows = useMemo(() => {
    return pairDiffLinesForSideBySide(lineDiff.lines);
  }, [lineDiff.lines]);

  // Build lookup map from DiffLine to its WordSpan[] so unified diff can render inline word highlights
  const wordSpansMap = useMemo(() => {
    const map = new Map<DiffLine, WordSpan[]>();
    for (let i = 0; i < sideBySideRows.length; i++) {
      const row = sideBySideRows[i];
      if (row.left && row.wordOld) {
        map.set(row.left, row.wordOld);
      }
      if (row.right && row.wordNew) {
        map.set(row.right, row.wordNew);
      }
    }
    return map;
  }, [sideBySideRows]);

  // Metadata changes badges: compare oldSide vs newSide
  const metadataBadges = useMemo(() => {
    const targetMeta = {
      type: typeof newSide.metadata?.type === 'string' ? newSide.metadata.type : note.type,
      tags: Array.isArray(newSide.metadata?.tags) ? (newSide.metadata.tags as string[]) : note.tags,
      pinned: typeof newSide.metadata?.pinned === 'boolean' ? newSide.metadata.pinned : note.pinned,
      archived:
        typeof newSide.metadata?.archived === 'boolean' ? newSide.metadata.archived : note.archived,
    };
    return summarizeMetadataChanges(oldSide.metadata, targetMeta);
  }, [oldSide.metadata, newSide.metadata, note.type, note.tags, note.pinned, note.archived]);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (renamingId !== null) {
          setRenamingId(null);
          e.stopPropagation();
        } else {
          onClose();
        }
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (filteredSnapshots.length === 0) return;
        const curIdx = filteredSnapshots.findIndex((s) => s.id === selectedId);
        if (e.key === 'ArrowUp') {
          const nextIdx = curIdx <= 0 ? filteredSnapshots.length - 1 : curIdx - 1;
          setSelectedId(filteredSnapshots[nextIdx].id);
        } else {
          const nextIdx =
            curIdx < 0 || curIdx >= filteredSnapshots.length - 1 ? 0 : curIdx + 1;
          setSelectedId(filteredSnapshots[nextIdx].id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, renamingId, onClose, filteredSnapshots, selectedId]);

  if (!isOpen) return null;

  const handleSaveCurrentVersion = async () => {
    if (savingSnapshot) return;
    setSavingSnapshot(true);
    const label = newLabel.trim() || 'Manual snapshot';
    const ok = await saveSnapshot(note.id, label, {
      title: note.title,
      content: note.content,
    });
    setSavingSnapshot(false);
    if (ok) {
      setNewLabel('');
      onToast(`Saved version "${label}"`);
    } else {
      onToast('Could not save version');
    }
  };

  const handleCommitRename = async (snapId: string) => {
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    setRenamingBusy(true);
    const ok = await renameSnapshot(note.id, snapId, trimmed);
    setRenamingBusy(false);
    setRenamingId(null);
    if (ok) {
      onToast('Version renamed');
    } else {
      onToast('Could not rename version');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!selectedSnapshot) return;
    try {
      await navigator.clipboard.writeText(selectedSnapshot.content);
      onToast('Snapshot markdown copied to clipboard');
    } catch {
      onToast('Failed to copy to clipboard');
    }
  };

  const renderWordSpans = (spans?: WordSpan[]) => {
    if (!spans || spans.length === 0) return null;
    return spans.map((span, idx) => {
      if (span.type === 'remove') {
        return (
          <span
            key={idx}
            className="bg-red-200/90 dark:bg-red-900/60 rounded-[2px] px-0.5 line-through decoration-red-500/70"
          >
            {span.text}
          </span>
        );
      }
      if (span.type === 'add') {
        return (
          <span
            key={idx}
            className="bg-emerald-200/90 dark:bg-emerald-900/60 rounded-[2px] px-0.5 font-medium"
          >
            {span.text}
          </span>
        );
      }
      return <span key={idx}>{span.text}</span>;
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/45 backdrop-blur-sm animate-backdrop-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="version-history-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="max-w-5xl w-full h-[84vh] max-h-[780px] flex flex-col rounded-2xl bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl shadow-ink-950/20 overflow-hidden text-xs animate-dialog-in"
      >
        {/* MODAL HEADER */}
        <header className="h-14 px-4 sm:px-6 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between gap-3 shrink-0 bg-paper-50/60 dark:bg-ink-950/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-lg bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
              <History className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="version-history-dialog-title"
                  className="text-sm font-semibold text-ink-950 dark:text-paper-50 tracking-tight"
                >
                  Version History
                </h2>
                <span className="r-tag px-2 py-0.5 text-[10px] font-medium bg-paper-200/70 dark:bg-ink-800 text-ink-700 dark:text-paper-200">
                  {snapshots.length} {snapshots.length === 1 ? 'version' : 'versions'}
                </span>
              </div>
              <p className="text-[11px] text-ink-500 dark:text-ink-400 truncate">
                {note.title || 'Untitled note'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close version history"
            className="h-8 w-8 r-control text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* BODY SPLIT CONTAINER */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* LEFT SIDEBAR: Snapshot List & Actions */}
          <aside className="w-full md:w-80 shrink-0 border-r border-paper-200 dark:border-ink-800 flex flex-col bg-paper-50/40 dark:bg-ink-950/40 overflow-hidden">
            {/* Save Version Bar */}
            <div className="p-3 border-b border-paper-200 dark:border-ink-800 space-y-2 bg-white/70 dark:bg-ink-900/70 shrink-0">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveCurrentVersion();
                    }
                  }}
                  placeholder="Label this version (optional)..."
                  className="flex-1 h-8 px-2.5 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-ink-900 dark:text-paper-50 placeholder:text-ink-500 dark:placeholder:text-ink-400 focus:outline-none focus:border-accent-600 focus:ring-1 focus:ring-accent-600/20"
                />
                <button
                  type="button"
                  disabled={savingSnapshot}
                  aria-busy={savingSnapshot}
                  onClick={() => void handleSaveCurrentVersion()}
                  className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1 hover:bg-ink-800 dark:hover:bg-paper-200 disabled:opacity-50 transition-colors shrink-0"
                >
                  {savingSnapshot ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <span>Save</span>
                  )}
                </button>
              </div>
            </div>

            {/* Search Filter */}
            <div className="p-2.5 border-b border-paper-200 dark:border-ink-800 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search versions..."
                  className="w-full h-7 pl-8 pr-7 r-control text-[11px] bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-ink-900 dark:text-paper-50 placeholder:text-ink-400 focus:outline-none focus:border-accent-600"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 h-5 w-5 flex items-center justify-center text-ink-400 hover:text-ink-700 dark:hover:text-paper-200"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Snapshot Cards List */}
            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-4">
              {snapshotsLoading ? (
                <div className="py-12 text-center text-ink-400 space-y-2">
                  <Loader2 className="w-5 h-5 mx-auto animate-spin" />
                  <p>Loading version history…</p>
                </div>
              ) : snapshotsError ? (
                <div className="py-12 text-center text-ink-400 space-y-2">
                  <p>{snapshotsError}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSnapshotsError(null);
                      setSnapshotsLoading(true);
                      void loadNoteSnapshots(note.id).then((ok) => {
                        setSnapshotsLoading(false);
                        if (!ok) setSnapshotsError('Could not load version history.');
                      });
                    }}
                    className="text-[11px] text-accent-600 dark:text-emerald-400 font-medium hover:underline"
                  >
                    Try again
                  </button>
                </div>
              ) : snapshots.length === 0 ? (
                <div className="py-12 text-center text-ink-400 space-y-2">
                  <Clock className="w-6 h-6 mx-auto stroke-1" />
                  <p>No snapshots saved yet.</p>
                  <p className="text-[10px] text-ink-500">
                    Snapshots are created automatically before AI operations or manually with the Save button.
                  </p>
                </div>
              ) : filteredSnapshots.length === 0 ? (
                <div className="py-8 text-center text-ink-400">
                  No versions match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                groupedSnapshots.map((group) => (
                  <div key={group.label} className="space-y-1.5">
                    <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                      {group.label}
                    </div>
                    <div className="space-y-1">
                      {group.items.map((snap) => {
                        const isSelected = snap.id === selectedId;
                        const isRenaming = snap.id === renamingId;
                        const stats = diffStatsMap.get(snap.id);

                        return (
                          <div
                            key={snap.id}
                            onClick={() => setSelectedId(snap.id)}
                            className={`group relative p-2.5 r-control border transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-white dark:bg-ink-800/90 border-accent-600/50 dark:border-emerald-500/50 shadow-sm'
                                : 'bg-white/60 dark:bg-ink-900/60 border-paper-200/80 dark:border-ink-800 hover:bg-white dark:hover:bg-ink-800/60'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="flex-1 min-w-0">
                                {isRenaming ? (
                                  <div
                                    className="flex items-center gap-1"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <input
                                      ref={renameInputRef}
                                      type="text"
                                      value={renameValue}
                                      onChange={(e) => setRenameValue(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleCommitRename(snap.id);
                                        } else if (e.key === 'Escape') {
                                          e.preventDefault();
                                          setRenamingId(null);
                                        }
                                      }}
                                      disabled={renamingBusy}
                                      className="w-full h-6 px-1.5 r-control text-xs bg-white dark:bg-ink-950 border border-accent-600 focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => void handleCommitRename(snap.id)}
                                      aria-label="Confirm rename"
                                      className="p-1 text-accent-700 dark:text-emerald-300"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="font-semibold text-ink-950 dark:text-paper-50 truncate">
                                    {snap.reason}
                                  </div>
                                )}
                                <div
                                  className="text-[10px] text-ink-500 dark:text-ink-400 mt-0.5"
                                  title={new Date(snap.savedAt).toLocaleString()}
                                >
                                  {formatRelativeTime(snap.savedAt)}
                                </div>
                              </div>

                              {/* Diff stats pill vs current note */}
                              {stats && !isRenaming && (
                                <div className="shrink-0 flex items-center gap-1 text-[10px]">
                                  {stats.identical ? (
                                    <span className="r-tag px-1.5 py-0.5 bg-paper-200/70 dark:bg-ink-700 text-ink-600 dark:text-paper-200">
                                      Identical
                                    </span>
                                  ) : (
                                    <>
                                      {stats.added > 0 && (
                                        <span className="font-mono text-emerald-700 dark:text-emerald-400">
                                          +{stats.added}
                                        </span>
                                      )}
                                      {stats.removed > 0 && (
                                        <span className="font-mono text-red-700 dark:text-red-400">
                                          -{stats.removed}
                                        </span>
                                      )}
                                    </>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Hover / Selected Quick Actions: Rename & Delete */}
                            {!isRenaming && (
                              <div
                                className={`mt-2 pt-1.5 border-t border-paper-200/60 dark:border-ink-800 flex items-center justify-end gap-1 ${
                                  isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                } transition-opacity`}
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRenamingId(snap.id);
                                    setRenameValue(snap.reason);
                                  }}
                                  title="Rename version"
                                  aria-label={`Rename version ${snap.reason}`}
                                  className="p-1 r-control text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-700"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteSnapshot(snap)}
                                  title="Delete snapshot"
                                  aria-label={`Delete version ${snap.reason}`}
                                  className="p-1 r-control text-ink-500 hover:text-red-600 dark:text-ink-400 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>

          {/* RIGHT MAIN PANE: Diff / Split / Preview */}
          <main className="flex-1 min-w-0 flex flex-col bg-white dark:bg-ink-900 overflow-hidden">
            {!selectedSnapshot ? (
              <div className="flex-1 flex items-center justify-center text-ink-400 text-xs">
                Select a version on the left to inspect its diff and content.
              </div>
            ) : (
              <>
                {/* TOOLBAR */}
                <div className="p-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0 bg-paper-50/50 dark:bg-ink-950/30">
                  <div className="flex items-center gap-2">
                    {/* View Mode Tabs: Diff / Split / Preview */}
                    <div className="p-0.5 r-control bg-paper-200/80 dark:bg-ink-800 flex items-center text-[11px] font-medium">
                      <button
                        type="button"
                        onClick={() => setViewMode('diff')}
                        className={`px-2.5 py-1 r-tag transition-all inline-flex items-center gap-1.5 ${
                          viewMode === 'diff'
                            ? 'bg-white dark:bg-ink-900 text-ink-950 dark:text-paper-50 shadow-sm'
                            : 'text-ink-600 dark:text-paper-200 hover:text-ink-950 dark:hover:text-paper-50'
                        }`}
                      >
                        <FileText className="w-3 h-3" />
                        <span>Diff</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('split')}
                        className={`px-2.5 py-1 r-tag transition-all inline-flex items-center gap-1.5 ${
                          viewMode === 'split'
                            ? 'bg-white dark:bg-ink-900 text-ink-950 dark:text-paper-50 shadow-sm'
                            : 'text-ink-600 dark:text-paper-200 hover:text-ink-950 dark:hover:text-paper-50'
                        }`}
                      >
                        <Split className="w-3 h-3" />
                        <span>Split</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('preview')}
                        className={`px-2.5 py-1 r-tag transition-all inline-flex items-center gap-1.5 ${
                          viewMode === 'preview'
                            ? 'bg-white dark:bg-ink-900 text-ink-950 dark:text-paper-50 shadow-sm'
                            : 'text-ink-600 dark:text-paper-200 hover:text-ink-950 dark:hover:text-paper-50'
                        }`}
                      >
                        <Eye className="w-3 h-3" />
                        <span>Preview</span>
                      </button>
                    </div>

                    {/* Compare Target Selector (hidden in Preview mode) */}
                    {viewMode !== 'preview' && (
                      <div className="flex items-center gap-1 text-[11px]">
                        <span className="text-ink-500 dark:text-ink-400">vs</span>
                        <div className="p-0.5 r-control bg-paper-200/70 dark:bg-ink-800 inline-flex items-center">
                          <button
                            type="button"
                            onClick={() => setCompareTarget('current')}
                            className={`px-2 py-0.5 r-tag text-[10.5px] font-medium transition-colors ${
                              compareTarget === 'current'
                                ? 'bg-white dark:bg-ink-900 text-ink-950 dark:text-paper-50 shadow-sm'
                                : 'text-ink-600 dark:text-paper-200'
                            }`}
                          >
                            Current Note
                          </button>
                          <button
                            type="button"
                            disabled={!olderSnapshot}
                            onClick={() => setCompareTarget('older')}
                            title={
                              olderSnapshot
                                ? `Compare with older snapshot: ${olderSnapshot.reason}`
                                : 'No older version to compare with'
                            }
                            className={`px-2 py-0.5 r-tag text-[10.5px] font-medium transition-colors disabled:opacity-40 ${
                              compareTarget === 'older'
                                ? 'bg-white dark:bg-ink-900 text-ink-950 dark:text-paper-50 shadow-sm'
                                : 'text-ink-600 dark:text-paper-200'
                            }`}
                          >
                            Older Version
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Preview Mode Raw Toggle */}
                    {viewMode === 'preview' && (
                      <button
                        type="button"
                        onClick={() => setPreviewRaw((r) => !r)}
                        className={`h-7 px-2.5 r-control border text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                          previewRaw
                            ? 'bg-paper-200/80 dark:bg-ink-800 border-paper-300 dark:border-ink-700 text-ink-900 dark:text-paper-50'
                            : 'bg-white dark:bg-ink-950 border-paper-200 dark:border-ink-800 text-ink-600 dark:text-paper-200'
                        }`}
                      >
                        <FileCode2 className="w-3.5 h-3.5" />
                        <span>{previewRaw ? 'Raw monospaced' : 'Rendered HTML'}</span>
                      </button>
                    )}
                  </div>

                  {/* Action Buttons: Copy, Save as New Note, Restore */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyMarkdown()}
                      title="Copy version markdown"
                      className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-950 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onCreateCopy(selectedSnapshot)}
                      title="Branch version as a brand new note"
                      className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-950 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1"
                    >
                      <GitBranch className="w-3 h-3" />
                      <span>Save as New Note</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestore(selectedSnapshot)}
                      className="h-7 px-3 r-control bg-accent-600 hover:bg-accent-700 text-white font-medium inline-flex items-center gap-1.5 shadow-sm"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restore</span>
                    </button>
                  </div>
                </div>

                {/* SNAPSHOT METADATA BANNER */}
                <div className="px-4 py-2 border-b border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/60 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-semibold text-ink-950 dark:text-paper-50 truncate">
                      {selectedSnapshot.title || 'Untitled note'}
                    </span>
                    <span className="text-ink-400">·</span>
                    <span className="text-ink-500 dark:text-ink-400">
                      {new Date(selectedSnapshot.savedAt).toLocaleString()}
                    </span>
                    {metadataBadges.map((badge, idx) => (
                      <span
                        key={idx}
                        className="r-tag px-1.5 py-0.5 bg-paper-200/80 dark:bg-ink-800 text-[10px] text-ink-700 dark:text-paper-200 font-medium"
                      >
                        {badge}
                      </span>
                    ))}
                  </div>

                  {/* Title difference notice */}
                  {oldSide.title !== newSide.title && (
                    <div className="text-[10px] text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900/60 px-2 py-0.5 r-tag">
                      Title differs: &ldquo;{oldSide.title}&rdquo; → &ldquo;{newSide.title}&rdquo;
                    </div>
                  )}
                </div>

                {/* DIFF / SPLIT / PREVIEW BODY */}
                <div className="flex-1 min-h-0 overflow-y-auto">
                  {/* VIEW MODE: UNIFIED DIFF */}
                  {viewMode === 'diff' && (
                    <div className="p-3 font-mono text-[11px] leading-5">
                      {lineDiff.lines.length === 0 ||
                      (lineDiff.added === 0 &&
                        lineDiff.removed === 0 &&
                        oldSide.title === newSide.title) ? (
                        <div className="py-12 text-center text-ink-500 dark:text-ink-400 space-y-1">
                          <p className="font-semibold text-xs">No differences found</p>
                          <p className="text-[11px]">
                            Content is completely identical between {oldSide.label.toLowerCase()}{' '}
                            and {newSide.label.toLowerCase()}.
                          </p>
                        </div>
                      ) : (
                        <div className="divide-y divide-paper-200/40 dark:divide-ink-800/40">
                          {lineDiff.lines.map((line, idx) => {
                            const isAdd = line.type === 'add';
                            const isRemove = line.type === 'remove';
                            const wordSpans = wordSpansMap.get(line);

                            return (
                              <div
                                key={idx}
                                className={`flex items-start ${
                                  isAdd
                                    ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-950 dark:text-emerald-200'
                                    : isRemove
                                    ? 'bg-red-500/10 dark:bg-red-500/15 text-red-950 dark:text-red-200'
                                    : 'text-ink-700 dark:text-paper-200'
                                }`}
                              >
                                {/* Old line number column */}
                                <span className="w-10 shrink-0 text-right pr-2 py-0.5 text-ink-400 select-none tabular-nums text-[10px]">
                                  {line.oldLine ?? ''}
                                </span>
                                {/* New line number column */}
                                <span className="w-10 shrink-0 text-right pr-2 py-0.5 text-ink-400 select-none tabular-nums text-[10px]">
                                  {line.newLine ?? ''}
                                </span>
                                {/* Marker (+ / - / space) */}
                                <span
                                  className={`w-5 shrink-0 text-center py-0.5 select-none font-bold ${
                                    isAdd
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : isRemove
                                      ? 'text-red-700 dark:text-red-400'
                                      : 'text-ink-400'
                                  }`}
                                >
                                  {isAdd ? '+' : isRemove ? '-' : ' '}
                                </span>
                                {/* Line text with word-level highlights if available */}
                                <span className="flex-1 min-w-0 py-0.5 pr-2 whitespace-pre-wrap break-words">
                                  {wordSpans ? renderWordSpans(wordSpans) : line.text || '\u00A0'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* VIEW MODE: SIDE-BY-SIDE SPLIT */}
                  {viewMode === 'split' && (
                    <div className="font-mono text-[11px] leading-5 min-w-[700px]">
                      {/* Split Column Headers */}
                      <div className="grid grid-cols-2 border-b border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-950/80 text-[10.5px] font-sans font-semibold text-ink-700 dark:text-paper-200 sticky top-0 z-10">
                        <div className="px-3 py-1.5 border-r border-paper-200 dark:border-ink-800 flex items-center justify-between">
                          <span>Left: {oldSide.label}</span>
                        </div>
                        <div className="px-3 py-1.5 flex items-center justify-between">
                          <span>Right: {newSide.label}</span>
                        </div>
                      </div>

                      {/* Split Rows */}
                      <div className="divide-y divide-paper-200/40 dark:divide-ink-800/40">
                        {sideBySideRows.map((row, idx) => {
                          const left = row.left;
                          const right = row.right;

                          const leftBg = left
                            ? left.type === 'remove'
                              ? 'bg-red-500/10 dark:bg-red-500/15 text-red-950 dark:text-red-200'
                              : 'text-ink-700 dark:text-paper-200'
                            : 'bg-paper-100/40 dark:bg-ink-950/40';

                          const rightBg = right
                            ? right.type === 'add'
                              ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-950 dark:text-emerald-200'
                              : 'text-ink-700 dark:text-paper-200'
                            : 'bg-paper-100/40 dark:bg-ink-950/40';

                          return (
                            <div key={idx} className="grid grid-cols-2">
                              {/* Left Cell */}
                              <div
                                className={`flex items-start border-r border-paper-200 dark:border-ink-800 ${leftBg}`}
                              >
                                <span className="w-9 shrink-0 text-right pr-2 py-0.5 text-ink-400 select-none tabular-nums text-[10px]">
                                  {left?.oldLine ?? ''}
                                </span>
                                <span className="w-4 shrink-0 text-center py-0.5 select-none font-bold text-red-700 dark:text-red-400">
                                  {left?.type === 'remove' ? '-' : ' '}
                                </span>
                                <span className="flex-1 min-w-0 py-0.5 pr-2 whitespace-pre-wrap break-words">
                                  {row.wordOld ? (
                                    renderWordSpans(row.wordOld)
                                  ) : (
                                    left?.text || '\u00A0'
                                  )}
                                </span>
                              </div>

                              {/* Right Cell */}
                              <div className={`flex items-start ${rightBg}`}>
                                <span className="w-9 shrink-0 text-right pr-2 py-0.5 text-ink-400 select-none tabular-nums text-[10px]">
                                  {right?.newLine ?? ''}
                                </span>
                                <span className="w-4 shrink-0 text-center py-0.5 select-none font-bold text-emerald-700 dark:text-emerald-400">
                                  {right?.type === 'add' ? '+' : ' '}
                                </span>
                                <span className="flex-1 min-w-0 py-0.5 pr-2 whitespace-pre-wrap break-words">
                                  {row.wordNew ? (
                                    renderWordSpans(row.wordNew)
                                  ) : (
                                    right?.text || '\u00A0'
                                  )}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* VIEW MODE: PREVIEW */}
                  {viewMode === 'preview' && (
                    <div className="p-6 max-w-3xl mx-auto">
                      <h1 className="text-xl font-bold text-ink-950 dark:text-paper-50 tracking-tight mb-4">
                        {selectedSnapshot.title || 'Untitled note'}
                      </h1>
                      {previewRaw ? (
                        <pre className="p-4 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 font-mono text-xs text-ink-900 dark:text-paper-100 whitespace-pre-wrap leading-relaxed">
                          {selectedSnapshot.content}
                        </pre>
                      ) : (
                        <div className="markdown-body">
                          {selectedSnapshot.content.trim() ? (
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm, remarkNoteImages]}
                              components={{
                                a: ({ href, children }) => (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent-600 dark:text-emerald-400 underline underline-offset-2"
                                  >
                                    {children}
                                  </a>
                                ),
                                img: ({ src, alt, title, style, ...rest }) => (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={typeof src === 'string' ? src : ''}
                                    alt={alt || 'Attachment'}
                                    title={typeof title === 'string' ? title : undefined}
                                    style={style}
                                    data-align={(rest as Record<string, unknown>)['data-align']}
                                  />
                                ),
                              }}
                            >
                              {selectedSnapshot.content}
                            </ReactMarkdown>
                          ) : (
                            <p className="text-xs text-ink-400 italic">Empty version content.</p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
