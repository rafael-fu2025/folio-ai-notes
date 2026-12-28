'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Columns3, MoreHorizontal, Plus, Search, Table2 } from 'lucide-react';
import { Note, NoteType } from '@/lib/types';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { formatRelativeTime } from '@/lib/parsers/noteParser';

interface DatabaseViewsProps {
  notes: Note[];
  notebooks: string[];
  onOpenNote: (id: string) => void;
  onUpdateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  onCreateNote: (opts?: Partial<Pick<Note, 'title' | 'type' | 'properties'>>) => Promise<Note | null>;
  /** Opens the shared note menu (right-click / 3-dot) at the given viewport position. */
  onNoteMenu?: (x: number, y: number, note: Note) => void;
}

const STATUSES = ['Inbox', 'In Progress', 'Review', 'Done'] as const;
const NOTE_TYPES: NoteType[] = ['Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project'];
const PAGE_SIZE = 50;

function statusOptionsFor(current: string) {
  const opts: Array<{ value: string; label: string }> = STATUSES.map((s) => ({ value: s, label: s }));
  if (current && !opts.some((o) => o.value === current)) {
    opts.push({ value: current, label: current });
  }
  return opts;
}

export function DatabaseViews({
  notes,
  notebooks,
  onOpenNote,
  onUpdateNote,
  onCreateNote,
  onNoteMenu,
}: DatabaseViewsProps) {
  const [layout, setLayout] = useState<'table' | 'board'>('table');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);

  const openRowMenu = (e: React.MouseEvent, note: Note) => {
    if (!onNoteMenu) return;
    e.preventDefault();
    onNoteMenu(e.clientX, e.clientY, note);
  };

  const openRowMenuFromButton = (e: React.MouseEvent<HTMLButtonElement>, note: Note) => {
    if (!onNoteMenu) return;
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    onNoteMenu(r.right - 8, r.bottom + 4, note);
  };

  const rowMenuButton = (note: Note) =>
    onNoteMenu ? (
      <button
        type="button"
        aria-label={`Actions for ${note.title || 'Untitled'}`}
        onClick={(e) => openRowMenuFromButton(e, note)}
        className="p-1 r-tag text-ink-400 hover:text-ink-700 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 shrink-0"
      >
        <MoreHorizontal className="w-3.5 h-3.5" />
      </button>
    ) : null;

  const activeNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => !n.archived && !n.isPrivate)
      .filter((n) => (typeFilter === 'ALL' ? true : n.type === typeFilter))
      .filter((n) => {
        if (!q) return true;
        const haystack = [
          n.title,
          n.folder,
          n.type,
          ...n.tags,
          ...Object.values(n.properties || {}),
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      });
  }, [notes, typeFilter, query]);

  // Extra statuses present in the active notes (custom statuses must not vanish).
  const boardStatuses = useMemo(() => {
    const extra: string[] = [];
    for (const n of activeNotes) {
      const s = (n.properties?.status || 'Inbox').trim() || 'Inbox';
      if (!(STATUSES as readonly string[]).includes(s) && !extra.includes(s)) {
        extra.push(s);
      }
    }
    return [...STATUSES, ...extra];
  }, [activeNotes]);

  const totalPages = Math.max(1, Math.ceil(activeNotes.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pagedNotes = useMemo(
    () => activeNotes.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE),
    [activeNotes, safePage]
  );

  useEffect(() => {
    setPage(0);
  }, [query, typeFilter, layout]);

  const setStatus = (note: Note, status: string) => {
    onUpdateNote(note.id, { properties: { ...note.properties, status } }, true);
  };

  const setOwner = (note: Note, owner: string) => {
    onUpdateNote(note.id, { properties: { ...note.properties, owner } }, false);
  };

  const flushOwner = (note: Note, owner: string) => {
    if ((note.properties?.owner || '') === owner) return;
    onUpdateNote(note.id, { properties: { ...note.properties, owner } }, true);
  };

  const newRowType: NoteType = typeFilter === 'ALL' ? 'Note' : (typeFilter as NoteType);

  const handleCreate = async (opts: { title: string; status: string }) => {
    if (creating) return;
    setCreating(true);
    try {
      await onCreateNote({
        title: opts.title,
        type: newRowType,
        properties: { status: opts.status },
      });
    } finally {
      setCreating(false);
    }
  };

  const hasFilters = query.trim().length > 0 || typeFilter !== 'ALL';
  const startIdx = activeNotes.length === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const endIdx = Math.min(activeNotes.length, (safePage + 1) * PAGE_SIZE);

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-paper-50 dark:bg-ink-950">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight flex items-center gap-2 text-ink-950 dark:text-paper-50">
              {layout === 'table' ? (
                <Table2 className="w-5 h-5 text-accent-600 dark:text-emerald-400" />
              ) : (
                <Columns3 className="w-5 h-5 text-accent-600 dark:text-emerald-400" />
              )}
              <span>Workspace Database</span>
            </h1>
            <p className="text-xs text-ink-500 mt-0.5">
              View and edit structured properties across your notes as a table or Kanban board.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search notes..."
                aria-label="Search database notes"
                className="h-8 pl-8 pr-2.5 w-44 r-control text-xs bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 focus:outline-none"
              />
            </div>
            <CustomSelect
              value={typeFilter}
              onChange={setTypeFilter}
              size="sm"
              ariaLabel="Filter by note type"
              options={[
                { value: 'ALL', label: 'All Types' },
                ...NOTE_TYPES.map((t) => ({ value: t, label: t })),
              ]}
            />
            <div className="inline-flex items-center bg-paper-100 dark:bg-ink-900 p-0.5 r-control border border-paper-200 dark:border-ink-800 text-xs">
              <button
                type="button"
                onClick={() => setLayout('table')}
                aria-pressed={layout === 'table'}
                className={`h-7 px-2.5 r-tag inline-flex items-center gap-1.5 transition-colors ${
                  layout === 'table'
                    ? 'bg-white dark:bg-ink-800 text-ink-950 dark:text-paper-50 font-medium shadow-sm'
                    : 'text-ink-500 hover:text-ink-800 dark:hover:text-paper-200'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>Table</span>
              </button>
              <button
                type="button"
                onClick={() => setLayout('board')}
                aria-pressed={layout === 'board'}
                className={`h-7 px-2.5 r-tag inline-flex items-center gap-1.5 transition-colors ${
                  layout === 'board'
                    ? 'bg-white dark:bg-ink-800 text-ink-950 dark:text-paper-50 font-medium shadow-sm'
                    : 'text-ink-500 hover:text-ink-800 dark:hover:text-paper-200'
                }`}
              >
                <Columns3 className="w-3.5 h-3.5" />
                <span>Board</span>
              </button>
            </div>
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleCreate({ title: 'New Item', status: 'Inbox' })}
              className="h-8 px-3 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Row</span>
            </button>
          </div>
        </div>

        {layout === 'table' ? (
          <div className="r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 overflow-x-auto shadow-sm">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/70 text-[10px] uppercase tracking-wider text-ink-500">
                  <th className="py-2.5 px-3.5 font-semibold">Title</th>
                  <th className="py-2.5 px-3 font-semibold w-32">Type</th>
                  <th className="py-2.5 px-3 font-semibold w-36">Status</th>
                  <th className="py-2.5 px-3 font-semibold w-40">Notebook</th>
                  <th className="py-2.5 px-3 font-semibold w-32">Owner</th>
                  <th className="py-2.5 px-3.5 font-semibold w-24 text-right">Updated</th>
                  {onNoteMenu && (
                    <th className="py-2.5 px-1.5 w-8">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800">
                {pagedNotes.length === 0 ? (
                  <tr>
                    <td colSpan={onNoteMenu ? 7 : 6} className="py-12 text-center text-ink-400">
                      <div className="space-y-2">
                        <div>
                          {hasFilters
                            ? 'No notes match your search or filter.'
                            : 'No active notes yet. Create your first row to get started.'}
                        </div>
                        {hasFilters && (
                          <button
                            type="button"
                            onClick={() => {
                              setQuery('');
                              setTypeFilter('ALL');
                            }}
                            className="text-[11px] text-accent-600 dark:text-emerald-300 hover:underline"
                          >
                            Clear search and filters
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  pagedNotes.map((note) => {
                    const currentStatus = note.properties?.status || 'Inbox';
                    return (
                      <tr
                        key={note.id}
                        onContextMenu={(e) => openRowMenu(e, note)}
                        className="group hover:bg-paper-50/80 dark:hover:bg-ink-800/40 transition-colors"
                      >
                        <td className="py-2.5 px-3.5">
                          <button
                            type="button"
                            onClick={() => onOpenNote(note.id)}
                            className="font-medium text-ink-900 dark:text-paper-100 hover:text-accent-600 dark:hover:text-emerald-300 text-left truncate max-w-[260px] block"
                          >
                            {note.title || 'Untitled'}
                          </button>
                        </td>
                        <td className="py-2 px-3">
                          <CustomSelect
                            value={note.type}
                            onChange={(val) =>
                              onUpdateNote(note.id, { type: val as NoteType }, true)
                            }
                            size="sm"
                            fullWidth
                            ariaLabel={`Type for ${note.title || 'Untitled'}`}
                            options={NOTE_TYPES.map((t) => ({ value: t, label: t }))}
                          />
                        </td>
                        <td className="py-2 px-3">
                          <CustomSelect
                            value={currentStatus}
                            onChange={(val) => setStatus(note, val)}
                            size="sm"
                            fullWidth
                            ariaLabel={`Status for ${note.title || 'Untitled'}`}
                            options={statusOptionsFor(currentStatus)}
                          />
                        </td>
                        <td className="py-2 px-3">
                          <CustomSelect
                            value={note.folder || 'Unfiled'}
                            onChange={(val) => onUpdateNote(note.id, { folder: val }, true)}
                            size="sm"
                            fullWidth
                            ariaLabel={`Notebook for ${note.title || 'Untitled'}`}
                            options={[
                              { value: 'Unfiled', label: 'Unfiled' },
                              ...notebooks.map((nb) => ({ value: nb, label: nb })),
                            ]}
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={note.properties?.owner || ''}
                            onChange={(e) => setOwner(note, e.target.value)}
                            onBlur={(e) => flushOwner(note, e.target.value)}
                            placeholder="Unassigned"
                            aria-label={`Owner for ${note.title || 'Untitled'}`}
                            className="w-full h-7 px-2 r-control text-[11px] bg-transparent border border-transparent hover:border-paper-300 dark:hover:border-ink-700 focus:border-accent-600 focus:bg-white dark:focus:bg-ink-950 focus:outline-none text-ink-700 dark:text-paper-200 placeholder:text-ink-400"
                          />
                        </td>
                        <td className="py-2.5 px-3.5 text-[11px] text-ink-500 text-right tabular-nums whitespace-nowrap">
                          {formatRelativeTime(note.updatedAt)}
                        </td>
                        {onNoteMenu && (
                          <td className="py-2 px-1.5 text-right">{rowMenuButton(note)}</td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto pb-2">
            <div
              className="grid gap-4"
              style={{
                gridTemplateColumns: `repeat(${Math.max(1, boardStatuses.length)}, minmax(240px, 1fr))`,
              }}
            >
              {boardStatuses.map((status) => {
                const colNotes = activeNotes.filter(
                  (n) => ((n.properties?.status || 'Inbox').trim() || 'Inbox') === status
                );
                return (
                  <div
                    key={status}
                    className="r-panel border border-paper-200 dark:border-ink-800 bg-paper-100/60 dark:bg-ink-900/60 p-3 flex flex-col gap-2.5 min-h-[340px]"
                  >
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-semibold text-ink-800 dark:text-paper-100">
                        {status}
                      </span>
                      <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-paper-300 tabular-nums">
                        {colNotes.length}
                      </span>
                    </div>

                    <div className="space-y-2 flex-1">
                      {colNotes.map((note) => {
                        const currentStatus = (note.properties?.status || 'Inbox').trim() || 'Inbox';
                        return (
                          <div
                            key={note.id}
                            onContextMenu={(e) => openRowMenu(e, note)}
                            className="group p-3 r-control border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 shadow-sm space-y-2 hover:border-paper-300 dark:hover:border-ink-700 transition-colors"
                          >
                            <div className="flex items-start justify-between gap-1">
                              <button
                                type="button"
                                onClick={() => onOpenNote(note.id)}
                                className="text-xs font-semibold text-ink-900 dark:text-paper-50 text-left hover:text-accent-600 dark:hover:text-emerald-300 block flex-1 min-w-0 truncate"
                              >
                                {note.title || 'Untitled'}
                              </button>
                              {rowMenuButton(note)}
                            </div>
                            <div className="flex items-center justify-between gap-1 text-[10px] text-ink-500">
                              <span className="r-tag px-1.5 py-0.5 bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                                {note.type}
                              </span>
                              <span className="truncate">{note.folder}</span>
                            </div>
                            <div className="pt-2 border-t border-paper-100 dark:border-ink-800 flex items-center justify-between gap-2">
                              <CustomSelect
                                value={currentStatus}
                                onChange={(val) => setStatus(note, val)}
                                size="sm"
                                ariaLabel={`Status for ${note.title || 'Untitled'}`}
                                options={boardStatuses.map((s) => ({ value: s, label: s }))}
                              />
                              {note.properties?.owner && (
                                <span className="text-[10px] text-ink-500 truncate">
                                  @{note.properties.owner}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void handleCreate({ title: `New ${status} Note`, status })}
                      className="w-full h-7 r-control text-[11px] text-ink-500 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-200/70 dark:hover:bg-ink-800 inline-flex items-center justify-center gap-1 transition-colors disabled:opacity-50"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Card</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeNotes.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-500">
            <span className="tabular-nums">
              Showing {startIdx}–{endIdx} of {activeNotes.length} notes
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                aria-label="Previous page"
                className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span className="px-1 tabular-nums">
                Page {safePage + 1} of {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages - 1}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                aria-label="Next page"
                className="h-7 px-2 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {layout === 'board' && activeNotes.length === 0 && (
          <div className="text-center text-xs text-ink-400">
            {hasFilters ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setTypeFilter('ALL');
                }}
                className="text-accent-600 dark:text-emerald-300 hover:underline"
              >
                Clear search and filters
              </button>
            ) : (
              'No active notes yet — add a card to any column to get started.'
            )}
          </div>
        )}
      </div>
    </div>
  );
}
