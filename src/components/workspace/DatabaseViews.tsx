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
const NOTE_TYPES: NoteType[] = ['Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip'];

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
    <div>
      <div>
        <div>
          <div>
            <h1>
              {layout === 'table' ? (
                <Table2 />
              ) : (
                <Columns3 />
              )}
              Workspace Database
            </h1>
            <p>
              View and edit structured properties across your notes as a table or Kanban board.
            </p>
          </div>

          <div>
            <CustomSelect
              value={typeFilter}
              onChange={setTypeFilter}
              options={[
                { value: 'ALL', label: 'All Types' },
                ...NOTE_TYPES.map((t) => ({ value: t, label: t })),
              ]}
            />
            <div>
              <button
                type="button"
                onClick={() => setLayout('table')}
                className={`px-2.5 py-1 r-tag inline-flex items-center gap-1 ${
                  layout === 'table'
                    ? 'bg-paper-0 dark:bg-ink-900 font-medium shadow-sm'
                    : 'text-ink-500'
                }`}
              >
                <Table2 />
                Table
              </button>
              <button
                type="button"
                onClick={() => setLayout('board')}
                className={`px-2.5 py-1 r-tag inline-flex items-center gap-1 ${
                  layout === 'board'
                    ? 'bg-paper-0 dark:bg-ink-900 font-medium shadow-sm'
                    : 'text-ink-500'
                }`}
              >
                <Columns3 />
                Board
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
            >
              <Plus />
              New Row
            </button>
          </div>
        </div>

        {layout === 'table' ? (
          <div>
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Notebook</th>
                  <th>Owner</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {activeNotes.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      No notes match this filter yet.
                    </td>
                  </tr>
                ) : (
                  activeNotes.map((note) => (
                    <tr
                      key={note.id}
                    >
                      <td>
                        <button
                          type="button"
                          onClick={() => onOpenNote(note.id)}
                        >
                          {note.title || 'Untitled'}
                        </button>
                      </td>
                      <td>
                        <CustomSelect
                          value={note.type}
                          onChange={(val) =>
                            onUpdateNote(note.id, { type: val as NoteType }, true)
                          }
                          options={NOTE_TYPES.map((t) => ({ value: t, label: t }))}
                        />
                      </td>
                      <td>
                        <CustomSelect
                          value={note.properties?.status || 'Inbox'}
                          onChange={(val) => setStatus(note, val)}
                          options={STATUSES.map((s) => ({ value: s, label: s }))}
                        />
                      </td>
                      <td>
                        <CustomSelect
                          value={note.folder || 'Unfiled'}
                          onChange={(val) => onUpdateNote(note.id, { folder: val }, true)}
                          options={[
                            { value: 'Unfiled', label: 'Unfiled' },
                            ...notebooks.map((nb) => ({ value: nb, label: nb })),
                          ]}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          value={note.properties?.owner || ''}
                          onChange={(e) => setOwner(note, e.target.value)}
                          placeholder="—"
                        />
                      </td>
                      <td>
                        {formatRelativeTime(note.updatedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div>
            {STATUSES.map((status) => {
              const colNotes = activeNotes.filter(
                (n) => (n.properties?.status || 'Inbox') === status
              );
              return (
                <div
                  key={status}
                >
                  <div>
                    <span>{status}</span>
                    <span>
                      {colNotes.length}
                    </span>
                  </div>

                  <div>
                    {colNotes.map((note) => (
                      <div
                        key={note.id}
                      >
                        <button
                          type="button"
                          onClick={() => onOpenNote(note.id)}
                        >
                          {note.title || 'Untitled'}
                        </button>
                        <div>
                          <span>
                            {note.type}
                          </span>
                          <span>{note.folder}</span>
                        </div>
                        <div>
                          <CustomSelect
                            value={status}
                            onChange={(val) => setStatus(note, val)}
                            options={STATUSES.map((s) => ({ value: s, label: s }))}
                          />
                          {note.properties?.owner && (
                            <span>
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
                  >
                    <Plus />
                    Add Card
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
