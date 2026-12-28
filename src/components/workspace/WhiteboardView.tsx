'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, GripVertical, LayoutGrid, Loader2, Plus, Trash2, X } from 'lucide-react';
import { Note, NoteType } from '@/lib/types';
import { noteCardPreview } from '@/lib/noteContent';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface Props {
  notes: Note[];
  onOpenNote: (id: string) => void;
  onUpdateNote: (id: string, patch: Partial<Note>, immediate?: boolean) => void;
  onCreateNote: (opts?: Partial<Pick<Note, 'title' | 'type' | 'properties'>>) => Promise<Note | null> | void;
}

const DEFAULT_BOARDS = ['Main Board', 'Projects', 'Ideas'];
const MAX_BOARD_NAME = 80;
const CARD_W = 240;
const CARD_H = 150;
const GRID_COL = 260;
const GRID_ROW = 184;
const CANVAS_MIN_W = 960;
const CANVAS_MIN_H = 680;
const PADDING = 28;

interface BoardItem {
  id?: string;
  name: string;
}

function parseCoord(value: string | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function WhiteboardView({ notes, onOpenNote, onUpdateNote, onCreateNote }: Props) {
  const [persistedBoards, setPersistedBoards] = useState<BoardItem[]>([]);
  const [boardsError, setBoardsError] = useState<string | null>(null);
  const [loadingBoards, setLoadingBoards] = useState(true);
  const [activeBoard, setActiveBoard] = useState<string>('Main Board');
  const [newBoardName, setNewBoardName] = useState('');
  const [addingBoard, setAddingBoard] = useState(false);
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [deletingBoard, setDeletingBoard] = useState(false);
  /** Board awaiting confirmation in the custom dialog (never a native confirm). */
  const [pendingDeleteBoard, setPendingDeleteBoard] = useState<string | null>(null);
  const [creatingCard, setCreatingCard] = useState(false);
  const [positionError, setPositionError] = useState<string | null>(null);

  const dragRef = useRef<{
    noteId: string;
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [dragPos, setDragPos] = useState<Record<string, { x: number; y: number }>>({});
  const [draggedId, setDraggedId] = useState<string | null>(null);

  const loadBoards = useCallback(async () => {
    setLoadingBoards(true);
    try {
      const res = await fetch('/api/whiteboard/boards', { cache: 'no-store' });
      if (!res.ok) {
        // Graceful fallback: keep default + local boards if the API is unavailable.
        setBoardsError(null);
        return;
      }
      const data = (await res.json()) as { boards?: Array<{ id: string; name: string; createdAt?: number }> };
      if (Array.isArray(data.boards)) {
        setPersistedBoards(
          data.boards
            .filter((b) => b && typeof b.name === 'string' && b.name.trim())
            .map((b) => ({ id: b.id, name: b.name.trim() }))
        );
      }
    } catch {
      // Graceful fallback when offline / API error.
    } finally {
      setLoadingBoards(false);
    }
  }, []);

  useEffect(() => {
    void loadBoards();
  }, [loadBoards]);

  const boards = useMemo(() => {
    const set = new Set<string>(DEFAULT_BOARDS);
    persistedBoards.forEach((b) => set.add(b.name));
    notes.forEach((n) => {
      if (!n.archived && !n.isPrivate && n.properties?.board) set.add(n.properties.board);
    });
    return Array.from(set);
  }, [notes, persistedBoards]);

  // Keep active board valid if it disappeared.
  useEffect(() => {
    if (!boards.includes(activeBoard)) {
      setActiveBoard(boards[0] || 'Main Board');
    }
  }, [boards, activeBoard]);

  // Notes on the active board (private and archived notes are excluded from the board).
  const boardNotes = useMemo(() => {
    return notes.filter((n) => {
      if (n.archived || n.isPrivate) return false;
      const b = n.properties?.board || 'Main Board';
      return b === activeBoard;
    });
  }, [notes, activeBoard]);

  const boardNotesByBoard = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const n of notes) {
      if (n.archived || n.isPrivate) continue;
      const b = n.properties?.board || 'Main Board';
      const arr = map.get(b) ?? [];
      arr.push(n);
      map.set(b, arr);
    }
    return map;
  }, [notes]);

  const getCoords = useCallback(
    (note: Note, idx: number) => {
      if (dragPos[note.id]) return dragPos[note.id];
      const px = parseCoord(note.properties?.boardX);
      const py = parseCoord(note.properties?.boardY);
      if (px !== null && py !== null) {
        return { x: px, y: py };
      }
      const cols = Math.max(1, Math.floor((CANVAS_MIN_W - PADDING * 2) / GRID_COL));
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      return { x: PADDING + col * GRID_COL, y: PADDING + row * GRID_ROW };
    },
    [dragPos]
  );

  const clearDrag = () => {
    dragRef.current = null;
    setDraggedId(null);
  };

  const handlePointerDown = (e: React.PointerEvent, note: Note, idx: number) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const pos = getCoords(note, idx);
    dragRef.current = {
      noteId: note.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    };
    setDraggedId(note.id);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore unsupported capture
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const nextX = Math.max(12, Math.round(drag.origX + dx));
    const nextY = Math.max(12, Math.round(drag.origY + dy));
    setDragPos((prev) => {
      const existing = prev[drag.noteId];
      if (existing && existing.x === nextX && existing.y === nextY) return prev;
      return { ...prev, [drag.noteId]: { x: nextX, y: nextY } };
    });
  };

  const handlePointerUp = (note: Note) => {
    const drag = dragRef.current;
    if (!drag || drag.noteId !== note.id) {
      clearDrag();
      return;
    }
    const finalPos = dragPos[note.id];
    // Clear the ref synchronously so a stale drag can never be committed later.
    dragRef.current = null;
    setDraggedId(null);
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

  const handlePointerCancel = () => {
    const drag = dragRef.current;
    const noteId = drag?.noteId;
    clearDrag();
    if (noteId) {
      // Revert any in-progress position so the card snaps back to its persisted spot.
      setDragPos((prev) => {
        if (!(noteId in prev)) return prev;
        const next = { ...prev };
        delete next[noteId];
        return next;
      });
    }
  };

  const handleKeyboardMove = (e: React.KeyboardEvent, note: Note, idx: number) => {
    const pos = getCoords(note, idx);
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -20;
    else if (e.key === 'ArrowRight') dx = 20;
    else if (e.key === 'ArrowUp') dy = -20;
    else if (e.key === 'ArrowDown') dy = 20;
    if (dx !== 0 || dy !== 0) {
      e.preventDefault();
      const nextX = Math.max(12, Math.round(pos.x + dx));
      const nextY = Math.max(12, Math.round(pos.y + dy));
      setDragPos((prev) => ({ ...prev, [note.id]: { x: nextX, y: nextY } }));
      onUpdateNote(
        note.id,
        {
          properties: {
            ...(note.properties || {}),
            board: activeBoard,
            boardX: String(nextX),
            boardY: String(nextY),
          },
        },
        true
      );
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpenNote(note.id);
    }
  };

  const findOpenSlot = useCallback(() => {
    const occupied = boardNotes.map((n, idx) => getCoords(n, idx));
    const cols = Math.max(1, Math.floor((CANVAS_MIN_W - PADDING * 2) / GRID_COL));
    const maxRows = Math.max(1, Math.ceil((CANVAS_MIN_H - PADDING * 2) / GRID_ROW)) + 10;
    for (let row = 0; row < maxRows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = PADDING + col * GRID_COL;
        const y = PADDING + row * GRID_ROW;
        const overlaps = occupied.some((p) => Math.abs(p.x - x) < 100 && Math.abs(p.y - y) < 100);
        if (!overlaps) return { x, y };
      }
    }
    return {
      x: PADDING + (boardNotes.length % cols) * GRID_COL,
      y: PADDING + Math.floor(boardNotes.length / cols) * GRID_ROW,
    };
  }, [boardNotes, getCoords]);

  const handleAddCard = async () => {
    if (creatingCard) return;
    setCreatingCard(true);
    setPositionError(null);
    try {
      const slot = findOpenSlot();
      const result = onCreateNote({
        title: 'Board Card',
        type: 'Note' as NoteType,
        properties: {
          board: activeBoard,
          boardX: String(slot.x),
          boardY: String(slot.y),
        },
      });
      if (result && typeof (result as Promise<Note | null>).then === 'function') {
        const created = await (result as Promise<Note | null>);
        if (!created) setPositionError('Could not create card. Please try again.');
      }
    } catch {
      setPositionError('Could not create card. Please try again.');
    } finally {
      setCreatingCard(false);
    }
  };

  const boardHasNotes = (name: string) => (boardNotesByBoard.get(name)?.length ?? 0) > 0;

  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingBoard) return;
    const clean = newBoardName.trim();
    if (!clean) {
      setBoardsError('Board name is required.');
      return;
    }
    if (clean.length > MAX_BOARD_NAME) {
      setBoardsError(`Board name must be ${MAX_BOARD_NAME} characters or fewer.`);
      return;
    }
    if (boards.includes(clean)) {
      setBoardsError('A board with that name already exists.');
      return;
    }
    setCreatingBoard(true);
    setBoardsError(null);
    try {
      const res = await fetch('/api/whiteboard/boards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean }),
      });
      if (res.ok) {
        const data = (await res.json()) as { board?: { id: string; name: string } };
        const savedName = data.board?.name?.trim() || clean;
        setPersistedBoards((prev) =>
          prev.some((b) => b.name === savedName)
            ? prev
            : [...prev, { id: data.board?.id, name: savedName }]
        );
        setActiveBoard(savedName);
        setNewBoardName('');
        setAddingBoard(false);
      } else {
        let msg = 'Could not save board.';
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) msg = data.error;
        } catch {
          // ignore parse failure
        }
        setBoardsError(msg);
      }
    } catch {
      setBoardsError('Network error while creating board.');
    } finally {
      setCreatingBoard(false);
    }
  };

  const handleDeleteBoard = async (name: string) => {
    if (deletingBoard) return;
    if (DEFAULT_BOARDS.includes(name)) return;
    setPendingDeleteBoard(null);
    setDeletingBoard(true);
    setBoardsError(null);
    try {
      // Reassign notes on this board to Main Board so they don't re-create it.
      const notesOnBoard = boardNotesByBoard.get(name) ?? [];
      if (notesOnBoard.length > 0) {
        for (const n of notesOnBoard) {
          onUpdateNote(
            n.id,
            {
              properties: {
                ...(n.properties || {}),
                board: 'Main Board',
              },
            },
            true
          );
        }
      }

      const res = await fetch(`/api/whiteboard/boards?name=${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
      if (!res.ok && res.status !== 404) {
        let msg = 'Could not delete board.';
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) msg = data.error;
        } catch {
          // ignore parse failure
        }
        setBoardsError(msg);
        return;
      }
      setPersistedBoards((prev) => prev.filter((b) => b.name !== name));
      if (activeBoard === name) setActiveBoard('Main Board');
    } catch {
      setBoardsError('Network error while deleting board.');
    } finally {
      setDeletingBoard(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-paper-50 dark:bg-ink-950">
      <div className="px-5 py-3 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <LayoutGrid className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
          <span className="text-sm font-semibold">Visual Whiteboard</span>
          <div
            role="tablist"
            aria-label="Whiteboard boards"
            className="flex items-center gap-1 ml-2 flex-wrap"
          >
            {boards.map((b) => {
              const isActive = activeBoard === b;
              const canDelete = !DEFAULT_BOARDS.includes(b);
              return (
                <div key={b} className="inline-flex items-center">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveBoard(b)}
                    className={`px-2.5 py-1 r-control text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                        : 'bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-200 hover:bg-paper-200 dark:hover:bg-ink-700'
                    } ${canDelete ? 'rounded-r-none' : ''}`}
                  >
                    {b}
                  </button>
                  {canDelete && (
                    <button
                      type="button"
                      disabled={deletingBoard}
                      onClick={() => setPendingDeleteBoard(b)}
                      aria-label={`Delete board ${b}`}
                      title={`Delete board ${b}`}
                      className={`px-1.5 py-1 r-control rounded-l-none border-l text-xs transition-colors disabled:opacity-50 ${
                        isActive
                          ? 'bg-ink-900 dark:bg-paper-100 text-paper-300 dark:text-ink-700 hover:text-red-400 border-paper-100/20 dark:border-ink-900/20'
                          : 'bg-paper-100 dark:bg-ink-800 text-ink-500 hover:text-red-600 dark:hover:text-red-400 border-paper-300 dark:border-ink-700'
                      }`}
                    >
                      {deletingBoard ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Trash2 className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>
              );
            })}
            {addingBoard ? (
              <form onSubmit={handleCreateBoard} className="inline-flex items-center gap-1">
                <input
                  autoFocus
                  value={newBoardName}
                  onChange={(e) => {
                    setNewBoardName(e.target.value);
                    if (boardsError) setBoardsError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setAddingBoard(false);
                      setNewBoardName('');
                      setBoardsError(null);
                    }
                  }}
                  onBlur={(e) => {
                    // Close only when the form loses focus entirely and nothing was typed.
                    if (!e.currentTarget.value.trim()) {
                      setAddingBoard(false);
                      setNewBoardName('');
                    }
                  }}
                  disabled={creatingBoard}
                  maxLength={MAX_BOARD_NAME}
                  placeholder="Board name..."
                  aria-label="New board name"
                  className="h-7 w-28 px-2 r-control text-xs bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={creatingBoard}
                  aria-label="Create board"
                  className="h-7 px-2 r-control text-xs bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 inline-flex items-center disabled:opacity-50"
                >
                  {creatingBoard ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Add'}
                </button>
                <button
                  type="button"
                  disabled={creatingBoard}
                  onClick={() => {
                    setAddingBoard(false);
                    setNewBoardName('');
                    setBoardsError(null);
                  }}
                  aria-label="Cancel adding board"
                  className="h-7 px-1.5 r-control text-xs text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center"
                >
                  <X className="w-3 h-3" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAddingBoard(true);
                  setBoardsError(null);
                }}
                className="h-7 px-2 r-control text-xs text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>Board</span>
              </button>
            )}
            {loadingBoards && (
              <Loader2 className="w-3 h-3 animate-spin text-ink-400" aria-label="Loading boards" />
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={creatingCard}
          onClick={() => void handleAddCard()}
          className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          {creatingCard ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
          <span>Add Card</span>
        </button>
      </div>

      {boardsError && (
        <div
          role="alert"
          className="px-5 py-2 border-b border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3 shrink-0"
        >
          <span>{boardsError}</span>
          <button
            type="button"
            onClick={() => setBoardsError(null)}
            className="text-[11px] underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
      {positionError && (
        <div
          role="alert"
          className="px-5 py-2 border-b border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3 shrink-0"
        >
          <span>{positionError}</span>
          <button
            type="button"
            onClick={() => setPositionError(null)}
            className="text-[11px] underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      <div
        className="flex-1 overflow-auto relative select-none"
        onPointerLeave={(e) => {
          // If the pointer leaves the canvas mid-drag, cancel cleanly instead of leaving stale state.
          if (dragRef.current && e.buttons === 0) handlePointerCancel();
        }}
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
            const snippet = noteCardPreview(
              {
                title: note.title,
                content: note.content,
                transcriptCount: note.transcript?.length ?? 0,
                hasAudio: note.hasAudio,
              },
              110
            );
            const isDragging = draggedId === note.id;
            return (
              <div
                key={note.id}
                style={{
                  left: pos.x,
                  top: pos.y,
                  zIndex: isDragging ? 50 : 1,
                }}
                onPointerMove={handlePointerMove}
                onPointerUp={() => handlePointerUp(note)}
                onPointerCancel={handlePointerCancel}
                className={`absolute w-60 r-panel bg-white dark:bg-ink-900 border shadow-md hover:shadow-lg transition-shadow flex flex-col ${
                  isDragging
                    ? 'border-accent-600 shadow-xl cursor-grabbing'
                    : 'border-paper-200 dark:border-ink-800'
                }`}
              >
                <div
                  tabIndex={0}
                  role="button"
                  aria-label={`${note.title || 'Untitled'} card. Use arrow keys to move, Enter to open.`}
                  onPointerDown={(e) => handlePointerDown(e, note, idx)}
                  onKeyDown={(e) => handleKeyboardMove(e, note, idx)}
                  className="px-3 py-2 border-b border-paper-200/70 dark:border-ink-800 flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing bg-paper-50/80 dark:bg-ink-950/60 rounded-t-[10px] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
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
                    onPointerDown={(e) => e.stopPropagation()}
                    className="p-1 r-control text-ink-400 hover:text-accent-600 dark:hover:text-emerald-300"
                    title="Open note"
                    aria-label={`Open note ${note.title || 'Untitled'}`}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-ink-900 dark:text-paper-50 truncate">
                    {note.title || 'Untitled'}
                  </div>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 line-clamp-3 leading-relaxed">
                    {snippet === 'Empty note' ? 'Empty note — click the icon above to write.' : snippet}
                  </p>
                  {note.tags && note.tags.length > 0 && (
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

      <ConfirmDialog
        open={Boolean(pendingDeleteBoard)}
        title={pendingDeleteBoard ? `Delete board "${pendingDeleteBoard}"?` : 'Delete board?'}
        description={
          pendingDeleteBoard
            ? (() => {
                const count = boardNotesByBoard.get(pendingDeleteBoard)?.length ?? 0;
                return count > 0
                  ? `"${pendingDeleteBoard}" has ${count} card${count === 1 ? '' : 's'}. ${count === 1 ? 'It' : 'They'} will be moved to "Main Board" and the board deleted — no notes are removed.`
                  : `The empty board "${pendingDeleteBoard}" will be removed. No notes are affected.`;
              })()
            : 'This board will be removed.'
        }
        confirmLabel="Delete Board"
        danger
        onConfirm={() => (pendingDeleteBoard ? handleDeleteBoard(pendingDeleteBoard) : Promise.resolve())}
        onCancel={() => setPendingDeleteBoard(null)}
      />
    </div>
  );
}
