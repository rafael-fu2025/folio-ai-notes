'use client';

import React, { useMemo, useState } from 'react';
import { Columns3, Plus, Table2 } from 'lucide-react';
import { Note, NoteType } from '@/lib/types';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { formatRelativeTime } from '@/lib/parsers/noteParser';

interface DatabaseViewsProps {
  notes: Note[];
  notebooks: string[];
  onOpenNote: (id: string) => void;
  onUpdateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  onCreateNote: (opts?: Partial<Pick<Note, 'title' | 'type' | 'properties'>>) => Promise<Note | null>;
}

const STATUSES = ['Inbox', 'In Progress', 'Review', 'Done'] as const;
const NOTE_TYPES: NoteType[] = ['Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project'];

export function DatabaseViews({
  notes,
  notebooks,
  onOpenNote,
  onUpdateNote,
  onCreateNote,
}: DatabaseViewsProps) {
  const [layout, setLayout] = useState<'table' | 'board'>('table');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');

  const activeNotes = useMemo(() => {
    return notes
      .filter((n) => !n.archived)
      .filter((n) => (typeFilter === 'ALL' ? true : n.type === typeFilter));
  }, [notes, typeFilter]);

  const setStatus = (note: Note, status: string) => {
    onUpdateNote(note.id, { properties: { ...note.properties, status } }, true);
  };

  const setOwner = (note: Note, owner: string) => {
    onUpdateNote(note.id, { properties: { ...note.properties, owner } }, false);
  };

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
              onClick={() =>
                void onCreateNote({
                  title: 'New Item',
                  type: typeFilter === 'ALL' ? 'Note' : (typeFilter as NoteType),
                  properties: { status: 'Inbox' },
                })
              }
              className="h-8 px-3 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity"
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
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200/70 dark:divide-ink-800">
                {activeNotes.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-ink-400">
                      No notes match this filter yet.
                    </td>
                  </tr>
                ) : (
                  activeNotes.map((note) => (
                    <tr
                      key={note.id}
                      className="hover:bg-paper-50/80 dark:hover:bg-ink-800/40 transition-colors"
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
                          options={NOTE_TYPES.map((t) => ({ value: t, label: t }))}
                        />
                      </td>
                      <td className="py-2 px-3">
                        <CustomSelect
                          value={note.properties?.status || 'Inbox'}
                          onChange={(val) => setStatus(note, val)}
                          size="sm"
                          fullWidth
                          options={STATUSES.map((s) => ({ value: s, label: s }))}
                        />
                      </td>
                      <td className="py-2 px-3">
                        <CustomSelect
                          value={note.folder || 'Unfiled'}
                          onChange={(val) => onUpdateNote(note.id, { folder: val }, true)}
                          size="sm"
                          fullWidth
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
                          placeholder="Unassigned"
                          className="w-full h-7 px-2 r-control text-[11px] bg-transparent border border-transparent hover:border-paper-300 dark:hover:border-ink-700 focus:border-accent-600 focus:bg-white dark:focus:bg-ink-950 focus:outline-none text-ink-700 dark:text-paper-200 placeholder:text-ink-400"
                        />
                      </td>
                      <td className="py-2.5 px-3.5 text-[11px] text-ink-500 text-right tabular-nums whitespace-nowrap">
                        {formatRelativeTime(note.updatedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {STATUSES.map((status) => {
              const colNotes = activeNotes.filter(
                (n) => (n.properties?.status || 'Inbox') === status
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
                    {colNotes.map((note) => (
                      <div
                        key={note.id}
                        className="p-3 r-control border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 shadow-sm space-y-2 hover:border-paper-300 dark:hover:border-ink-700 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenNote(note.id)}
                          className="text-xs font-semibold text-ink-900 dark:text-paper-50 text-left hover:text-accent-600 dark:hover:text-emerald-300 block w-full truncate"
                        >
                          {note.title || 'Untitled'}
                        </button>
                        <div className="flex items-center justify-between gap-1 text-[10px] text-ink-500">
                          <span className="r-tag px-1.5 py-0.5 bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                            {note.type}
                          </span>
                          <span className="truncate">{note.folder}</span>
                        </div>
                        <div className="pt-2 border-t border-paper-100 dark:border-ink-800 flex items-center justify-between gap-2">
                          <CustomSelect
                            value={status}
                            onChange={(val) => setStatus(note, val)}
                            size="sm"
                            options={STATUSES.map((s) => ({ value: s, label: s }))}
                          />
                          {note.properties?.owner && (
                            <span className="text-[10px] text-ink-500 truncate">
                              @{note.properties.owner}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      void onCreateNote({
                        title: `New ${status} Note`,
                        properties: { status },
                      })
                    }
                    className="w-full h-7 r-control text-[11px] text-ink-500 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-200/70 dark:hover:bg-ink-800 inline-flex items-center justify-center gap-1 transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Card</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
