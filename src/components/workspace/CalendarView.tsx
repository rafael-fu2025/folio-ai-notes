'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FilePlus2,
  FolderInput,
  Loader2,
  MapPin,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Upload,
  ExternalLink,
  X,
} from 'lucide-react';
import { CalendarEvent, Note } from '@/lib/types';
import { Modal } from '@/components/ui/Modal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ContextMenu, ContextMenuItem, ContextMenuState } from '@/components/ui/ContextMenu';

function toTimeInputValue(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function localDateTimeToIso(dateIso: string, time: string): string | null {
  const d = new Date(`${dateIso}T${time || '09:00'}:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

interface CalendarViewProps {
  notes: Note[];
  events: CalendarEvent[];
  /** When set, switches the view to the event's day and opens its detail dialog. */
  focusedEventId?: string | null;
  onFocusedEventHandled?: () => void;
  onOpenNote: (noteId: string) => void;
  onOpenDailyDate: (dateIso: string) => Promise<void>;
  onStartMeetingNote: (ev: CalendarEvent) => Promise<void>;
  onAddEvent: (ev: {
    title: string;
    startTime: string;
    endTime?: string;
    location?: string;
  }) => Promise<CalendarEvent | null>;
  onUpdateEvent: (
    eventId: string,
    patch: {
      title?: string;
      startTime?: string;
      endTime?: string | null;
      location?: string | null;
      description?: string | null;
    }
  ) => Promise<{ ok: boolean; event?: CalendarEvent; error?: string }>;
  onImportIcs: (icsText: string) => Promise<{ ok: boolean; count: number; error?: string }>;
  onDeleteEvent: (id: string) => Promise<void>;
  onToast: (msg: string) => void;
  /**
   * "Move to" destinations for the note linked to an event (right-click menu).
   * Return null when the note cannot be moved.
   */
  linkedNoteMenu?: (noteId: string) => ContextMenuItem[] | null;
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function CalendarView({
  notes,
  events,
  focusedEventId = null,
  onFocusedEventHandled,
  onOpenNote,
  onOpenDailyDate,
  onStartMeetingNote,
  onAddEvent,
  onUpdateEvent,
  onImportIcs,
  onDeleteEvent,
  onToast,
  linkedNoteMenu,
}: CalendarViewProps) {
  // Tick every minute so the "today" highlight rolls over at midnight.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const today = useMemo(() => new Date(now), [now]);
  const todayIso = toIsoDate(today);

  const [cursor, setCursor] = useState(() => {
    const initial = new Date();
    return new Date(initial.getFullYear(), initial.getMonth(), 1);
  });
  const [selectedIso, setSelectedIso] = useState(() => toIsoDate(new Date()));
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTime, setNewTime] = useState('10:00');
  const [newLocation, setNewLocation] = useState('');
  const [savingEvent, setSavingEvent] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [startingId, setStartingId] = useState<string | null>(null);
  const icsInputRef = useRef<HTMLInputElement | null>(null);

  // Event detail / edit dialog
  const [detailEventId, setDetailEventId] = useState<string | null>(null);
  const [detailEditing, setDetailEditing] = useState(false);
  const [detailTitle, setDetailTitle] = useState('');
  const [detailDate, setDetailDate] = useState('');
  const [detailTime, setDetailTime] = useState('09:00');
  const [detailEndTime, setDetailEndTime] = useState('');
  const [detailLocation, setDetailLocation] = useState('');
  const [detailDescription, setDetailDescription] = useState('');
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailDeleteConfirm, setDetailDeleteConfirm] = useState(false);
  const detailEvent = detailEventId ? events.find((ev) => ev.id === detailEventId) ?? null : null;

  const openEventDetail = (ev: CalendarEvent) => {
    const start = new Date(ev.startTime);
    setDetailEventId(ev.id);
    setDetailEditing(false);
    setDetailError(null);
    setDetailDeleteConfirm(false);
    setDetailTitle(ev.title);
    setDetailDate(toIsoDate(start));
    setDetailTime(toTimeInputValue(ev.startTime));
    setDetailEndTime(ev.endTime ? toTimeInputValue(ev.endTime) : '');
    setDetailLocation(ev.location || '');
    setDetailDescription(ev.description || '');
  };

  // Agent-requested focus (e.g. "open the event you just created"): jump to its
  // day, open the detail dialog, and clear the focus request.
  useEffect(() => {
    if (!focusedEventId) return;
    const ev = events.find((e) => e.id === focusedEventId);
    if (ev) {
      const start = new Date(ev.startTime);
      setCursor(new Date(start.getFullYear(), start.getMonth(), 1));
      setSelectedIso(toIsoDate(start));
      openEventDetail(ev);
    }
    onFocusedEventHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedEventId, events]);

  // Keep the open dialog in sync with store refreshes (unless editing).
  useEffect(() => {
    if (detailEventId && !detailEvent) {
      setDetailEventId(null);
      setDetailEditing(false);
    }
  }, [detailEventId, detailEvent]);

  const closeEventDetail = () => {
    setDetailEventId(null);
    setDetailEditing(false);
    setDetailError(null);
    setDetailDeleteConfirm(false);
  };

  const handleSaveDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEvent || detailSaving) return;
    if (!detailTitle.trim()) {
      setDetailError('Title is required.');
      return;
    }
    const startIso = localDateTimeToIso(detailDate, detailTime);
    if (!startIso) {
      setDetailError('Please choose a valid start date and time.');
      return;
    }
    let endIso: string | null = null;
    if (detailEndTime) {
      endIso = localDateTimeToIso(detailDate, detailEndTime);
      if (!endIso) {
        setDetailError('Please choose a valid end time.');
        return;
      }
      if (new Date(endIso).getTime() < new Date(startIso).getTime()) {
        setDetailError('End time must be after start time.');
        return;
      }
    }
    setDetailSaving(true);
    setDetailError(null);
    try {
      const res = await onUpdateEvent(detailEvent.id, {
        title: detailTitle.trim(),
        startTime: startIso,
        endTime: endIso,
        location: detailLocation.trim() || null,
        description: detailDescription.trim() || null,
      });
      if (res.ok) {
        setDetailEditing(false);
        onToast('Event updated.');
      } else {
        setDetailError(res.error || 'Could not update event.');
      }
    } catch {
      setDetailError('Could not update event. Please try again.');
    } finally {
      setDetailSaving(false);
    }
  };

  const handleConfirmDeleteDetail = async () => {
    if (!detailEvent) return;
    const id = detailEvent.id;
    await onDeleteEvent(id);
    setDetailDeleteConfirm(false);
    closeEventDetail();
    onToast('Event deleted.');
  };

  const monthLabel = cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const days = useMemo(() => {
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ date: Date | null; iso: string | null }> = [];
    for (let i = 0; i < firstDay; i++) cells.push({ date: null, iso: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      cells.push({ date: dt, iso: toIsoDate(dt) });
    }
    return cells;
  }, [cursor]);

  const notesByDate = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const n of notes) {
      if (n.archived || n.isPrivate) continue;
      const iso = n.properties?.date || toIsoDate(new Date(n.createdAt));
      const arr = map.get(iso) ?? [];
      arr.push(n);
      map.set(iso, arr);
    }
    return map;
  }, [notes]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const iso = toIsoDate(new Date(ev.startTime));
      const arr = map.get(iso) ?? [];
      arr.push(ev);
      map.set(iso, arr);
    }
    return map;
  }, [events]);

  const selectedNotes = notesByDate.get(selectedIso) ?? [];
  const selectedEvents = eventsByDate.get(selectedIso) ?? [];

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || savingEvent) return;
    setFormError(null);
    // Build a local-time Date and send timezone-correct ISO to the server.
    const localStart = new Date(`${selectedIso}T${newTime || '09:00'}:00`);
    if (Number.isNaN(localStart.getTime())) {
      setFormError('Please choose a valid time.');
      return;
    }
    setSavingEvent(true);
    try {
      const created = await onAddEvent({
        title: newTitle.trim(),
        startTime: localStart.toISOString(),
        location: newLocation.trim() || undefined,
      });
      if (created) {
        setNewTitle('');
        setNewLocation('');
        setFormError(null);
        setAdding(false);
        onToast('Calendar event added.');
      } else {
        setFormError('Could not save this event. Your changes were kept — please try again.');
      }
    } catch {
      setFormError('Could not save this event. Your changes were kept — please try again.');
    } finally {
      setSavingEvent(false);
    }
  };

  const handleIcsUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportError(null);
    try {
      const text = await file.text();
      const res = await onImportIcs(text);
      if (res.ok) {
        onToast(`Imported ${res.count} calendar event${res.count === 1 ? '' : 's'}.`);
      } else {
        const message = res.error || 'Could not parse calendar file.';
        setImportError(message);
        onToast(message);
      }
    } catch {
      const message = 'Could not read or import that calendar file.';
      setImportError(message);
      onToast(message);
    } finally {
      setImporting(false);
      if (icsInputRef.current) icsInputRef.current.value = '';
    }
  };

  // Confirmation for deleting an event from the list / context menu goes
  // through the shared ConfirmDialog (never the browser's native confirm).
  const [pendingDeleteEvent, setPendingDeleteEvent] = useState<CalendarEvent | null>(null);

  const requestDeleteEvent = (ev: CalendarEvent) => setPendingDeleteEvent(ev);

  const confirmDeleteEvent = async () => {
    const ev = pendingDeleteEvent;
    if (!ev) return;
    setPendingDeleteEvent(null);
    try {
      await onDeleteEvent(ev.id);
    } catch {
      onToast('Could not delete event.');
    }
  };

  // Right-click / 3-dot menu for a scheduled event.
  const [eventMenu, setEventMenu] = useState<ContextMenuState | null>(null);

  const eventMenuItems = (ev: CalendarEvent): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: 'ev-details',
        label: 'Event Details',
        icon: <Pencil className="w-3.5 h-3.5" />,
        onClick: () => openEventDetail(ev),
      },
    ];
    const moveTargets = ev.linkedNoteId ? linkedNoteMenu?.(ev.linkedNoteId) ?? null : null;
    if (ev.linkedNoteId) {
      items.push({
        id: 'ev-open-note',
        label: 'Open Linked Note',
        icon: <ExternalLink className="w-3.5 h-3.5" />,
        onClick: () => onOpenNote(ev.linkedNoteId!),
      });
      if (moveTargets) {
        items.push({
          id: 'ev-move-note',
          label: 'Move Linked Note',
          icon: <FolderInput className="w-3.5 h-3.5" />,
          submenu: moveTargets,
        });
      }
    } else {
      items.push({
        id: 'ev-start-note',
        label: 'Start Meeting Note',
        icon: <FilePlus2 className="w-3.5 h-3.5" />,
        onClick: () => void onStartMeetingNote(ev),
      });
    }
    items.push({
      id: 'ev-delete',
      label: 'Delete Event',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      dividerBefore: true,
      onClick: () => requestDeleteEvent(ev),
    });
    return items;
  };

  const openEventMenu = (e: React.MouseEvent, ev: CalendarEvent) => {
    e.preventDefault();
    setEventMenu({ x: e.clientX, y: e.clientY, items: eventMenuItems(ev) });
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-paper-50 dark:bg-ink-950">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold flex items-center gap-2">
              <CalendarIcon className="w-5 h-5 text-accent-600 dark:text-emerald-300" />
              Calendar & Daily Notes
            </h1>
            <p className="text-xs text-ink-500 mt-0.5">
              Jump to any day&apos;s daily note, import a Google or Outlook `.ics` calendar, or start a meeting note in one click.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={icsInputRef}
              type="file"
              accept=".ics,text/calendar"
              onChange={handleIcsUpload}
              className="hidden"
            />
            <button
              type="button"
              disabled={importing}
              onClick={() => icsInputRef.current?.click()}
              className="h-8 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              Import .ics
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding((v) => !v);
                setFormError(null);
              }}
              className="h-8 px-3 r-control text-xs bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 hover:opacity-90"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Event
            </button>
          </div>
        </div>

        {importError && (
          <div
            role="alert"
            className="px-3 py-2 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
          >
            <span>{importError}</span>
            <button
              type="button"
              onClick={() => setImportError(null)}
              className="text-[11px] underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Month Grid */}
          <div className="lg:col-span-2 r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 p-4">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold">{monthLabel}</h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}
                  className="p-1.5 r-control hover:bg-paper-100 dark:hover:bg-ink-800"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const currentToday = new Date();
                    setCursor(new Date(currentToday.getFullYear(), currentToday.getMonth(), 1));
                    setSelectedIso(toIsoDate(currentToday));
                  }}
                  className="px-2 py-1 text-[11px] r-control hover:bg-paper-100 dark:hover:bg-ink-800"
                  aria-label="Go to today"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}
                  className="p-1.5 r-control hover:bg-paper-100 dark:hover:bg-ink-800"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-ink-500 uppercase mb-1.5">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d} className="py-1">{d}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {days.map((cell, idx) => {
                if (!cell.date || !cell.iso) {
                  return <div key={`empty-${idx}`} className="h-16" />;
                }
                const dayNotes = notesByDate.get(cell.iso) ?? [];
                const dayEvents = eventsByDate.get(cell.iso) ?? [];
                const isSelected = cell.iso === selectedIso;
                const isToday = cell.iso === todayIso;
                const label = `${cell.date.toLocaleDateString('en-US', {
                  weekday: 'long',
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}: ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}, ${dayNotes.length} note${dayNotes.length === 1 ? '' : 's'}. Double-click to open daily note.`;
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    onClick={() => setSelectedIso(cell.iso!)}
                    onDoubleClick={() => void onOpenDailyDate(cell.iso!)}
                    aria-pressed={isSelected}
                    aria-label={label}
                    title="Double-click to open or create this day's daily note"
                    className={`h-16 p-1.5 r-control border text-left flex flex-col justify-between transition-colors ${
                      isSelected
                        ? 'border-accent-600 bg-accent-50/80 dark:bg-accent-900/40'
                        : 'border-paper-200/70 dark:border-ink-800 hover:bg-paper-100/70 dark:hover:bg-ink-800/70'
                    }`}
                  >
                    <span
                      className={`text-[11px] font-medium inline-flex items-center justify-center w-5 h-5 rounded-full ${
                        isToday ? 'bg-accent-600 text-white' : ''
                      }`}
                    >
                      {cell.date.getDate()}
                    </span>
                    <div className="flex items-center gap-1 flex-wrap">
                      {dayEvents.length > 0 && (
                        <span className="r-tag px-1 py-0 text-[9px] bg-accent-600 text-white">
                          {dayEvents.length} ev
                        </span>
                      )}
                      {dayNotes.length > 0 && (
                        <span className="r-tag px-1 py-0 text-[9px] bg-paper-200 dark:bg-ink-700 text-ink-700 dark:text-paper-200">
                          {dayNotes.length}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-[10px] text-ink-400">
              Tip: double-click a day to open or create its daily note.
            </p>
          </div>

          {/* Selected Day Agenda */}
          <div className="r-panel border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 p-4 flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xs font-semibold">{selectedIso}</h2>
                <div className="text-[11px] text-ink-500">
                  {selectedEvents.length} event{selectedEvents.length === 1 ? '' : 's'} · {selectedNotes.length} note{selectedNotes.length === 1 ? '' : 's'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void onOpenDailyDate(selectedIso)}
                title="Open or create the daily note for the selected day"
                className="h-7 px-2.5 r-control text-[11px] bg-accent-50 dark:bg-accent-900/40 text-accent-600 dark:text-emerald-300 border border-accent-600/25 hover:bg-accent-600 hover:text-white transition-colors inline-flex items-center gap-1"
              >
                <FilePlus2 className="w-3 h-3" />
                Daily Note
              </button>
            </div>

            {adding && (
              <form
                onSubmit={handleCreateEvent}
                className="p-3 r-control border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 space-y-2"
              >
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => {
                    setNewTitle(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  placeholder="Meeting title"
                  aria-label="Event title"
                  disabled={savingEvent}
                  className="w-full h-8 px-2.5 r-control text-xs bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 focus:outline-none disabled:opacity-60"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="time"
                    value={newTime}
                    onChange={(e) => setNewTime(e.target.value)}
                    aria-label="Event time"
                    disabled={savingEvent}
                    className="h-8 px-2 r-control text-xs bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 disabled:opacity-60"
                  />
                  <input
                    type="text"
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    placeholder="Zoom / Room"
                    aria-label="Event location"
                    disabled={savingEvent}
                    className="h-8 px-2 r-control text-xs bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700 disabled:opacity-60"
                  />
                </div>
                {formError && (
                  <div role="alert" className="text-[11px] text-red-600 dark:text-red-400">
                    {formError}
                  </div>
                )}
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={savingEvent}
                    onClick={() => {
                      setAdding(false);
                      setFormError(null);
                    }}
                    className="h-7 px-2.5 r-control text-[11px] border border-paper-300 dark:border-ink-700 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingEvent}
                    className="h-7 px-2.5 r-control text-[11px] bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 inline-flex items-center gap-1 disabled:opacity-60"
                  >
                    {savingEvent && <Loader2 className="w-3 h-3 animate-spin" />}
                    Save
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-500">
                Scheduled Meetings &amp; Events
              </h3>
              {selectedEvents.length === 0 ? (
                <div className="text-xs text-ink-400 italic py-2">No events on this day.</div>
              ) : (
                selectedEvents.map((ev) => (
                  <div
                    key={ev.id}
                    onContextMenu={(e) => openEventMenu(e, ev)}
                    className="p-2.5 r-control border border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => openEventDetail(ev)}
                        className="text-xs font-medium text-left hover:underline truncate"
                        title="Open event details"
                      >
                        {ev.title}
                      </button>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          aria-label={`Actions for event ${ev.title}`}
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setEventMenu({ x: r.right - 8, y: r.bottom + 4, items: eventMenuItems(ev) });
                          }}
                          className="text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 p-0.5"
                        >
                          <MoreHorizontal className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEventDetail(ev)}
                          className="text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 p-0.5"
                          aria-label={`Open event ${ev.title}`}
                          title="Open event details"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => requestDeleteEvent(ev)}
                          className="text-ink-400 hover:text-red-600 dark:hover:text-red-400 p-0.5"
                          aria-label={`Delete event ${ev.title}`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-[10px] text-ink-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(ev.startTime).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {ev.location && (
                        <span className="inline-flex items-center gap-1 truncate">
                          <MapPin className="w-3 h-3" />
                          {ev.location}
                        </span>
                      )}
                    </div>
                    {ev.linkedNoteId ? (
                      <button
                        type="button"
                        onClick={() => onOpenNote(ev.linkedNoteId!)}
                        className="text-[11px] text-accent-600 dark:text-emerald-300 hover:underline inline-flex items-center gap-1 font-medium"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Open Meeting Note
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={startingId === ev.id}
                        onClick={async () => {
                          setStartingId(ev.id);
                          try {
                            await onStartMeetingNote(ev);
                          } catch {
                            onToast('Could not create meeting note.');
                          } finally {
                            setStartingId(null);
                          }
                        }}
                        className="h-6 px-2 r-control text-[10px] bg-accent-50 dark:bg-accent-900/40 text-accent-600 dark:text-emerald-300 border border-accent-600/25 hover:bg-accent-600 hover:text-white inline-flex items-center gap-1 transition-colors disabled:opacity-60"
                      >
                        {startingId === ev.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <FilePlus2 className="w-3 h-3" />
                        )}
                        Start Meeting Note
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-paper-200 dark:border-ink-800">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-500">
                Notes from this Day
              </h3>
              {selectedNotes.length === 0 ? (
                <div className="text-xs text-ink-400 italic py-1">No notes created on this date.</div>
              ) : (
                selectedNotes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onOpenNote(n.id)}
                    className="w-full text-left p-2 r-control border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 flex items-center justify-between gap-2"
                  >
                    <span className="text-xs font-medium truncate">{n.title || 'Untitled'}</span>
                    <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-200/80 dark:bg-ink-800 text-ink-600 dark:text-paper-300 shrink-0">
                      {n.type}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={Boolean(detailEvent)}
        onClose={closeEventDetail}
        title={
          <span className="inline-flex items-center gap-2">
            <CalendarIcon className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
            {detailEditing ? 'Edit Event' : 'Event Details'}
          </span>
        }
        className="max-w-md"
        busy={detailSaving}
      >
        {detailEvent && (
          <div className="p-4 space-y-3 text-xs">
            {detailEditing ? (
              <form onSubmit={handleSaveDetail} className="space-y-2.5">
                <div>
                  <label htmlFor="cal-detail-title" className="block font-semibold mb-1">
                    Title
                  </label>
                  <input
                    id="cal-detail-title"
                    type="text"
                    required
                    value={detailTitle}
                    onChange={(e) => {
                      setDetailTitle(e.target.value);
                      if (detailError) setDetailError(null);
                    }}
                    disabled={detailSaving}
                    className="w-full h-8 px-2.5 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="cal-detail-date" className="block font-semibold mb-1">
                      Date
                    </label>
                    <input
                      id="cal-detail-date"
                      type="date"
                      required
                      value={detailDate}
                      onChange={(e) => {
                        setDetailDate(e.target.value);
                        if (detailError) setDetailError(null);
                      }}
                      disabled={detailSaving}
                      className="w-full h-8 px-2 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label htmlFor="cal-detail-time" className="block font-semibold mb-1">
                      Start time
                    </label>
                    <input
                      id="cal-detail-time"
                      type="time"
                      required
                      value={detailTime}
                      onChange={(e) => {
                        setDetailTime(e.target.value);
                        if (detailError) setDetailError(null);
                      }}
                      disabled={detailSaving}
                      className="w-full h-8 px-2 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="cal-detail-end-time" className="block font-semibold mb-1">
                      End time <span className="font-normal text-ink-500">(optional)</span>
                    </label>
                    <input
                      id="cal-detail-end-time"
                      type="time"
                      value={detailEndTime}
                      onChange={(e) => {
                        setDetailEndTime(e.target.value);
                        if (detailError) setDetailError(null);
                      }}
                      disabled={detailSaving}
                      className="w-full h-8 px-2 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label htmlFor="cal-detail-location" className="block font-semibold mb-1">
                      Location
                    </label>
                    <input
                      id="cal-detail-location"
                      type="text"
                      value={detailLocation}
                      onChange={(e) => setDetailLocation(e.target.value)}
                      placeholder="Zoom / Room"
                      disabled={detailSaving}
                      className="w-full h-8 px-2 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="cal-detail-description" className="block font-semibold mb-1">
                    Description
                  </label>
                  <textarea
                    id="cal-detail-description"
                    rows={3}
                    value={detailDescription}
                    onChange={(e) => setDetailDescription(e.target.value)}
                    disabled={detailSaving}
                    className="w-full p-2 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none focus:border-accent-600 disabled:opacity-60"
                  />
                </div>
                {detailError && (
                  <div role="alert" className="text-[11px] text-red-600 dark:text-red-400">
                    {detailError}
                  </div>
                )}
                <div className="flex justify-end gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={detailSaving}
                    onClick={() => {
                      setDetailEditing(false);
                      setDetailError(null);
                      setDetailTitle(detailEvent.title);
                      const start = new Date(detailEvent.startTime);
                      setDetailDate(toIsoDate(start));
                      setDetailTime(toTimeInputValue(detailEvent.startTime));
                      setDetailEndTime(detailEvent.endTime ? toTimeInputValue(detailEvent.endTime) : '');
                      setDetailLocation(detailEvent.location || '');
                      setDetailDescription(detailEvent.description || '');
                    }}
                    className="h-7 px-2.5 r-control text-[11px] border border-paper-300 dark:border-ink-700 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={detailSaving}
                    className="h-7 px-2.5 r-control text-[11px] bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 inline-flex items-center gap-1 disabled:opacity-60"
                  >
                    {detailSaving ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Check className="w-3 h-3" />
                    )}
                    Save changes
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div>
                  <h3 className="text-sm font-semibold">{detailEvent.title}</h3>
                  <div className="mt-1 space-y-1 text-[11px] text-ink-600 dark:text-paper-200">
                    <div className="inline-flex items-center gap-1.5">
                      <Clock className="w-3 h-3 text-ink-400" />
                      <span>
                        {new Date(detailEvent.startTime).toLocaleDateString('en-US', {
                          weekday: 'long',
                          month: 'long',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                        {' · '}
                        {new Date(detailEvent.startTime).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {detailEvent.endTime
                          ? ` – ${new Date(detailEvent.endTime).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : ''}
                      </span>
                    </div>
                    {detailEvent.location && (
                      <div className="inline-flex items-center gap-1.5">
                        <MapPin className="w-3 h-3 text-ink-400" />
                        <span>{detailEvent.location}</span>
                      </div>
                    )}
                  </div>
                </div>
                {detailEvent.description && (
                  <p className="p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-[11px] whitespace-pre-wrap text-ink-700 dark:text-paper-200">
                    {detailEvent.description}
                  </p>
                )}
                {detailEvent.linkedNoteId && (
                  <button
                    type="button"
                    onClick={() => {
                      const noteId = detailEvent.linkedNoteId!;
                      closeEventDetail();
                      onOpenNote(noteId);
                    }}
                    className="text-[11px] text-accent-600 dark:text-emerald-300 hover:underline inline-flex items-center gap-1 font-medium"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Open Meeting Note
                  </button>
                )}
                <div className="flex flex-wrap items-center justify-end gap-1.5 pt-2 border-t border-paper-200 dark:border-ink-800">
                  <button
                    type="button"
                    onClick={() => setDetailDeleteConfirm(true)}
                    className="h-7 px-2.5 r-control text-[11px] border border-paper-300 dark:border-ink-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailEditing(true)}
                    className="h-7 px-2.5 r-control text-[11px] bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950 inline-flex items-center gap-1"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={detailDeleteConfirm}
        title="Delete this event?"
        description={
          detailEvent
            ? `"${detailEvent.title}" will be removed from your calendar.`
            : 'This event will be removed from your calendar.'
        }
        confirmLabel="Delete"
        danger
        onConfirm={handleConfirmDeleteDetail}
        onCancel={() => setDetailDeleteConfirm(false)}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteEvent)}
        title="Delete this event?"
        description={
          pendingDeleteEvent
            ? `"${pendingDeleteEvent.title}" will be removed from your calendar.`
            : 'This event will be removed from your calendar.'
        }
        confirmLabel="Delete"
        danger
        onConfirm={confirmDeleteEvent}
        onCancel={() => setPendingDeleteEvent(null)}
      />

      <ContextMenu menu={eventMenu} onClose={() => setEventMenu(null)} />
    </div>
  );
}
