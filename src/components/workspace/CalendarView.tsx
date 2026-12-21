'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  FilePlus2,
  Loader2,
  MapPin,
  Plus,
  Trash2,
  Upload,
  ExternalLink,
} from 'lucide-react';
import { CalendarEvent, Note } from '@/lib/types';

interface CalendarViewProps {
  notes: Note[];
  events: CalendarEvent[];
  onOpenNote: (noteId: string) => void;
  onOpenDailyDate: (dateIso: string) => Promise<void>;
  onStartMeetingNote: (ev: CalendarEvent) => Promise<void>;
  onAddEvent: (ev: {
    title: string;
    startTime: string;
    endTime?: string;
    location?: string;
  }) => Promise<CalendarEvent | null>;
  onImportIcs: (icsText: string) => Promise<{ ok: boolean; count: number; error?: string }>;
  onDeleteEvent: (id: string) => Promise<void>;
  onToast: (msg: string) => void;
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
  onOpenNote,
  onOpenDailyDate,
  onStartMeetingNote,
  onAddEvent,
  onImportIcs,
  onDeleteEvent,
  onToast,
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

  const handleDeleteEvent = async (ev: CalendarEvent) => {
    if (!window.confirm('Delete this event?')) return;
    try {
      await onDeleteEvent(ev.id);
    } catch {
      onToast('Could not delete event.');
    }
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
                    className="p-2.5 r-control border border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/60 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-medium">{ev.title}</div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteEvent(ev)}
                        className="text-ink-400 hover:text-red-600 dark:hover:text-red-400 p-0.5"
                        aria-label={`Delete event ${ev.title}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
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
    </div>
  );
}
