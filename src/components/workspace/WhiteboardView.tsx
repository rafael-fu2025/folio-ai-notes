'use client';

import { useMemo, useRef, useState } from 'react';
import { ExternalLink, GripVertical, LayoutGrid, Plus } from 'lucide-react';
import { Note } from '@/lib/types';

interface Props {
  notes: Note[];
  onOpenNote: (id: string) => void;
  onUpdateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  onCreateNote: (opts?: Partial<Pick<Note, 'title' | 'type' | 'properties'>>) => void;
}

const DEFAULT_BOARDS = ['Main Board', 'Projects', 'Ideas'];

export function WhiteboardView({ notes, onOpenNote, onUpdateNote, onCreateNote }: Props) {
  const [customBoards, setCustomBoards] = useState<string[]>([]);
  const boards = useMemo(() => {
    const set = new Set<string>([...DEFAULT_BOARDS, ...customBoards]);
    notes.forEach((n) => {
      if (!n.archived && n.properties?.board) set.add(n.properties.board);
    });
    return Array.from(set);
  }, [notes, customBoards]);
  const [activeBoard, setActiveBoard] = useState<string>('Main Board');
  const [newBoardName, setNewBoardName] = useState('');
  const [addingBoard, setAddingBoard] = useState(false);

  const dragRef = useRef<{
    noteId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [dragPos, setDragPos] = useState<Record<string, { x: number; y: number }>>({});

  const boardNotes = useMemo(() => {
    return notes.filter((n) => {
      if (n.archived) return false;
      const b = n.properties?.board || 'Main Board';
      return b === activeBoard;
    });
  }, [notes, activeBoard]);

  const getCoords = (note: Note, idx: number) => {
    if (dragPos[note.id]) return dragPos[note.id];
    const px = Number(note.properties?.boardX);
    const py = Number(note.properties?.boardY);
    if (Number.isFinite(px) && Number.isFinite(py) && (px > 0 || py > 0)) {
      return { x: px, y: py };
    }
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    return { x: 28 + col * 260, y: 28 + row * 184 };
  };

  const handlePointerDown = (e: React.PointerEvent, note: Note, idx: number) => {
    const pos = getCoords(note, idx);
    dragRef.current = {
      noteId: note.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    const nextX = Math.max(12, Math.round(dragRef.current.origX + dx));
    const nextY = Math.max(12, Math.round(dragRef.current.origY + dy));
    setDragPos((prev) => ({
      ...prev,
      [dragRef.current!.noteId]: { x: nextX, y: nextY },
    }));
  };

  const handlePointerUp = (note: Note) => {
    if (!dragRef.current || dragRef.current.noteId !== note.id) return;
    const finalPos = dragPos[note.id];
    dragRef.current = null;
    if (finalPos) {
      onUpdateNote(
        note.id,
        {
          properties: {
            ...(note.properties || {}),
            board: activeBoard,
            boardX: String(finalPos.x),
            boardY: String(finalPos.y),
          },
        },
        true
      );
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-paper-50 dark:bg-ink-950">
      <div className="px-5 py-3 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <LayoutGrid className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
          <span className="text-sm font-semibold">Visual Whiteboard</span>
          <div className="flex items-center gap-1 ml-2">
            {boards.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setActiveBoard(b)}
                className={`px-2.5 py-1 r-control text-xs font-medium transition-colors ${
                  activeBoard === b
                    ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                    : 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300 hover:bg-paper-200 dark:hover:bg-ink-700'
                }`}
              >
                {b}
              </button>
            ))}
            {addingBoard ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = newBoardName.trim();
                  if (clean && !boards.includes(clean)) {
                    setCustomBoards((prev) => [...prev, clean]);
                    setActiveBoard(clean);
                  }
                  setNewBoardName('');
                  setAddingBoard(false);
                }}
                className="inline-flex items-center gap-1"
              >
                <input
                  autoFocus
                  value={newBoardName}
                  onChange={(e) => setNewBoardName(e.target.value)}
                  placeholder="Board name..."
                  className="h-7 w-28 px-2 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setAddingBoard(true)}
                className="h-7 px-2 r-control text-xs text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>Board</span>
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() =>
            onCreateNote({
              title: 'Board Card',
              type: 'Note',
              properties: {
                board: activeBoard,
                boardX: String(40 + (boardNotes.length % 4) * 50),
                boardY: String(40 + (boardNotes.length % 3) * 50),
              },
            })
          }
          className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Card</span>
        </button>
      </div>

      <div
        className="flex-1 overflow-auto relative select-none"
        style={{
          backgroundImage:
            'radial-gradient(circle, rgba(120, 113, 108, 0.22) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <div className="relative min-w-[960px] min-h-[680px]">
          {boardNotes.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="r-panel bg-white/90 dark:bg-ink-900/90 border border-paper-200 dark:border-ink-800 px-5 py-4 text-center space-y-1 shadow-sm">
                <div className="text-xs font-semibold">No cards on {activeBoard} yet</div>
                <div className="text-[11px] text-ink-500">
                  Click &ldquo;Add Card&rdquo; above to create movable note cards on this board.
                </div>
              </div>
            </div>
          )}

          {boardNotes.map((note, idx) => {
            const pos = getCoords(note, idx);
            const snippet = (note.content || '')
              .replace(/[#*`>\[\]]/g, '')
              .trim()
              .slice(0, 110);
            return (
              <div
                key={note.id}
                style={{ left: pos.x, top: pos.y }}
                onPointerMove={handlePointerMove}
                onPointerUp={() => handlePointerUp(note)}
                className="absolute w-60 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-md hover:shadow-lg transition-shadow flex flex-col"
              >
                <div
                  onPointerDown={(e) => handlePointerDown(e, note, idx)}
                  className="px-3 py-2 border-b border-paper-200/70 dark:border-ink-800 flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing bg-paper-50/80 dark:bg-ink-950/60 rounded-t-[10px]"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <GripVertical className="w-3.5 h-3.5 text-ink-400 shrink-0" />
                    <span className="r-tag px-1.5 py-0.5 text-[10px] font-medium bg-paper-200/80 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
                      {note.type}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenNote(note.id);
                    }}
                    className="p-1 r-control text-ink-400 hover:text-accent-600 dark:hover:text-emerald-300"
                    title="Open note"
                    aria-label="Open note"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-ink-900 dark:text-paper-50 truncate">
                    {note.title || 'Untitled'}
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 line-clamp-3 leading-relaxed">
                    {snippet || 'Empty note — click the icon above to write.'}
                  </p>
                  {note.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {note.tags.slice(0, 3).map((t) => (
                        <span
                          key={t}
                          className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 text-ink-500"
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
